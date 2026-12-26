/**
 * DeepSeek Harness (DSH) Collaborator Service
 *
 * Orchestrates:
 * - A persistent primary DSH ACP collaborator session scoped to the active workspace
 * - An independent, fresh-context Verifier Subagent session after edits to check
 *   AGENTS.md / style guides, cross-file discrepancies, and comment resolution
 * - Automatic fix-and-reverify loops (bounded by `maxVerifyRounds`) for reliable
 *   editing even with local models
 * - Tool permission routing (manual approval prompts or optional workspace auto-approve)
 *
 * Emits a clean `DshStreamEvent` stream consumed identically by Electron IPC and
 * Vite's web-dev SSE middleware.
 */

import { execFileSync } from 'child_process'
import path from 'path'
import {
  DshAcpClient,
  AcpPermissionRequestParams,
  AcpPermissionResponse,
  AcpSessionUpdateParams
} from './acpClient'
import {
  buildCollaboratorPrompt,
  buildFinalSummaryPrompt,
  buildFixPrompt,
  buildVerifierPrompt,
  parseCollaboratorDismissal,
  parseVerificationReport
} from './verifier'
import {
  CollaboratorPhase,
  CollaboratorTurnRequest,
  DEFAULT_DSH_SETTINGS,
  DEFAULT_EXTRA_EFFORT_ASPECTS,
  DshConfigOption,
  DshConfigOptionChoice,
  DshConfigOptionGroup,
  DshPermissionRequest,
  DshRuntimeInfo,
  DshSettings,
  DshStatus,
  DshStreamEvent,
  McpServerConfig,
  VerificationReport
} from './types'
import { discoverDshProfileMcpServers, toAcpMcpServers } from './mcpConfig'
import { getDshRuntimeInfo, installManagedDsh } from './dshRuntime'
import { isRemotePath, parseRemotePath, requireValidRemotePath } from '../ssh/remotePath'
import { getRemoteScopedGitDiff } from '../ssh/sshGit'

const MAX_DIFF_CHARS = 12_000

function normalizeWorkspaceCwd(cwd?: string | null): string {
  if (cwd && isRemotePath(cwd)) {
    const parsed = requireValidRemotePath(cwd)
    return `ssh://${parsed.authority}${parsed.remotePath}`
  }
  return path.resolve(cwd || process.cwd())
}

function toSessionFsPath(p: string | null | undefined): string | null | undefined {
  if (!p) return p
  const parsed = isRemotePath(p) ? parseRemotePath(p) : null
  return parsed ? parsed.remotePath : p
}

/**
 * Captures a scoped git diff for only the edited files so the hostile PR
 * reviewer sees exact changes without auditing unrelated workspace files.
 */
function captureScopedGitDiff(cwd: string, editedFiles: string[]): string | null {
  try {
    const args = editedFiles.length > 0
      ? ['diff', 'HEAD', '--', ...editedFiles]
      : ['diff', 'HEAD']
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000
    }).trim()
    if (!out) return null
    return out.length > MAX_DIFF_CHARS
      ? `${out.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated to ${MAX_DIFF_CHARS} chars)`
      : out
  } catch {
    return null
  }
}

const WRITE_TOOL_NAME_PATTERN = /(write|edit|replace|create|delete|remove|patch|save|bash|shell|exec)/i
const READ_ONLY_TOOL_PATTERN = /(read|view|list|ls|glob|find|grep|search|stat|skill)/i

function flattenConfigChoices(
  items: Array<DshConfigOptionChoice | DshConfigOptionGroup>
): DshConfigOptionChoice[] {
  const flat: DshConfigOptionChoice[] = []
  for (const item of items) {
    if ('options' in item && Array.isArray(item.options)) {
      flat.push(...item.options)
    } else {
      flat.push(item as DshConfigOptionChoice)
    }
  }
  return flat
}

/**
 * When a fresh ACP session initializes on DSH's built-in `deepseek-official`
 * fallback or a slower backup endpoint (`ferocitee` / `*-backup`) while a local
 * primary `llm-proxy` or `stabilitee` route is available in `configOptions`,
 * returns that preferred primary model value so Markus defaults to the faster
 * local endpoint automatically.
 *
 * Handles both slash-delimited (`llm-proxy/qwen4-vanilla`) and ACP JSON-tuple
 * (`["qwen4-stabilitee","qwen4-35b-a3b"]`) option value encodings.
 */
export function pickPreferredDefaultModel(configOptions: DshConfigOption[] = []): string | null {
  const modelOpt = configOptions.find(o => o.id === 'model')
  if (!modelOpt) return null

  const current = modelOpt.currentValue || ''
  const shouldOverrideDefault = !current || /(deepseek-official|ferocitee|backup)/i.test(current)
  if (!shouldOverrideDefault) return null

  const choices = flattenConfigChoices(modelOpt.options)
  const preferred =
    choices.find(c => /llm-proxy/i.test(c.value) && /qwen4/i.test(c.value)) ||
    choices.find(c => /llm-proxy/i.test(c.value)) ||
    choices.find(c => /stabilitee/i.test(c.value) && /qwen4/i.test(c.value)) ||
    choices.find(c => /stabilitee/i.test(c.value) || /stabilitee/i.test(c.name))

  if (preferred && preferred.value !== current) {
    return preferred.value
  }
  return null
}

function extractTextFromContent(content: AcpSessionUpdateParams['update']['content']): string {
  if (!content) return ''
  if (Array.isArray(content)) {
    return content
      .map(block => block?.content?.text || '')
      .filter(Boolean)
      .join('\n')
  }
  return content.text || ''
}

function extractFilePathsFromInput(rawInput: unknown): string[] {
  if (!rawInput || typeof rawInput !== 'object') return []
  const obj = rawInput as Record<string, unknown>
  const keys = ['path', 'file_path', 'filePath', 'target_path', 'targetPath', 'file']
  const found: string[] = []
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim()) {
      found.push(val.trim())
    }
  }
  return found
}

export class CollaboratorService {
  private client: DshAcpClient | null = null
  private settings: DshSettings = { ...DEFAULT_DSH_SETTINGS }
  private status: DshStatus = {
    state: 'disconnected',
    command: DEFAULT_DSH_SETTINGS.command,
    sessionId: null,
    cwd: null,
    error: null,
    configOptions: [],
    activeMcpServers: []
  }

  private primarySessionId: string | null = null
  private verifierSessionId: string | null = null
  private activeCwd: string | null = null
  private phase: CollaboratorPhase = 'idle'
  private cancelled = false

  // Track recent tool metadata so permission prompts show human-friendly tool names/inputs
  private toolMetaById = new Map<string, { title: string; rawInput?: unknown }>()
  private editedFilesThisTurn = new Set<string>()
  private pendingPermissions = new Map<string, (response: AcpPermissionResponse) => void>()

  // Accumulates streaming assistant text during active turns (used to feed summaries to the verifier)
  private currentPrimaryText = ''
  private currentVerifierText = ''

  private listeners = new Set<(event: DshStreamEvent) => void>()

  subscribe(listener: (event: DshStreamEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(event: DshStreamEvent): void {
    this.listeners.forEach(fn => fn(event))
  }

  private updateStatus(patch: Partial<DshStatus>): DshStatus {
    this.status = { ...this.status, ...patch }
    this.emit({ type: 'status', status: this.status })
    return this.status
  }

  private setPhase(phase: CollaboratorPhase, round?: number, maxRounds?: number, detail?: string): void {
    this.phase = phase
    this.emit({ type: 'phase', phase, round, maxRounds, detail })
  }

  getStatus(): DshStatus {
    return this.status
  }

  getSettings(): DshSettings {
    return {
      ...this.settings,
      dshSource: this.settings.dshSource ?? 'auto',
      extraEffortAspects: (this.settings.extraEffortAspects?.length
        ? this.settings.extraEffortAspects
        : DEFAULT_EXTRA_EFFORT_ASPECTS
      ).map(a => ({ ...a })),
      mcpServers: (this.settings.mcpServers ?? []).map(s => ({ ...s }))
    }
  }

  getRuntimeInfo(): DshRuntimeInfo {
    return getDshRuntimeInfo(this.settings.command)
  }

  async installBundledDsh(): Promise<{ success: boolean; info: DshRuntimeInfo; error?: string }> {
    return installManagedDsh()
  }

  discoverMcpServers(): McpServerConfig[] {
    return discoverDshProfileMcpServers()
  }

  updateSettings(patch: Partial<DshSettings>): DshSettings {
    const prevCommand = this.settings.command
    const prevSource = this.settings.dshSource
    const prevMcpJson = JSON.stringify(this.settings.mcpServers ?? [])
    this.settings = {
      ...this.settings,
      ...patch,
      dshSource: patch.dshSource ?? this.settings.dshSource ?? 'auto',
      extraEffortAspects: patch.extraEffortAspects ?? this.settings.extraEffortAspects ?? DEFAULT_EXTRA_EFFORT_ASPECTS,
      mcpServers: patch.mcpServers ?? this.settings.mcpServers ?? []
    }
    const nextMcpJson = JSON.stringify(this.settings.mcpServers)

    const binaryChanged =
      (patch.command && patch.command !== prevCommand) ||
      (patch.dshSource && patch.dshSource !== prevSource)

    if (binaryChanged && this.client?.isRunning) {
      // Restart lazily on next connect/turn when CLI command or runtime source changes
      void this.disconnect()
    } else if (nextMcpJson !== prevMcpJson && this.client?.isRunning && this.primarySessionId) {
      // Re-create the primary session so newly enabled/disabled MCP servers mount immediately
      const cwd = this.activeCwd || process.cwd()
      void this.newSession(cwd)
    }

    this.updateStatus({ command: this.settings.command })
    return this.getSettings()
  }

  /**
   * Ensures `dsh --profile acp` is running and has an active primary session for `cwd`.
   */
  async connect(cwd: string): Promise<DshStatus> {
    const resolvedCwd = normalizeWorkspaceCwd(cwd)
    const remoteParts = isRemotePath(resolvedCwd) ? parseRemotePath(resolvedCwd) : null
    const desiredAuthority = remoteParts?.authority ?? null
    const sessionFsCwd = remoteParts ? remoteParts.remotePath : resolvedCwd

    if (
      this.client?.isRunning &&
      this.primarySessionId &&
      this.activeCwd === resolvedCwd &&
      this.client.activeRemoteAuthority === desiredAuthority
    ) {
      return this.status
    }

    this.updateStatus({
      state: 'starting',
      error: null,
      command: this.settings.command,
      remoteHost: desiredAuthority
    })

    try {
      const needsRestart =
        !this.client ||
        !this.client.isRunning ||
        this.client.activeRemoteAuthority !== desiredAuthority

      if (needsRestart) {
        const previousClient = this.client
        this.primarySessionId = null
        this.verifierSessionId = null
        const nextClient = new DshAcpClient(this.settings.command, {
          onSessionUpdate: (params) => {
            if (this.client !== nextClient) return
            this.handleSessionUpdate(params)
          },
          onPermissionRequest: (params) => {
            if (this.client !== nextClient) {
              return Promise.resolve({ outcome: { outcome: 'cancelled' } })
            }
            return this.handlePermissionRequest(params)
          },
          onExit: (_code, stderr) => {
            if (this.client !== nextClient) return
            this.primarySessionId = null
            this.verifierSessionId = null
            this.rejectAllPermissions()
            this.updateStatus({
              state: 'disconnected',
              sessionId: null,
              error: stderr ? stderr.split('\n').slice(-2).join(' ') : null
            })
          }
        }, this.settings.dshSource)
        this.client = nextClient
        if (previousClient?.isRunning) {
          await previousClient.stop().catch(() => {})
        }
        const init = await nextClient.start(resolvedCwd)
        this.updateStatus({
          agentName: init.agentInfo?.name || 'deepseek-harness-acp',
          agentVersion: init.agentInfo?.version,
          remoteHost: desiredAuthority
        })
      }

      // Close previous primary session if workspace changed
      if (this.primarySessionId && this.activeCwd !== resolvedCwd) {
        await this.client!.closeSession(this.primarySessionId).catch(() => {})
        this.primarySessionId = null
      }

      if (!this.primarySessionId) {
        // On remote SSH hosts, only forward HTTP MCP servers (local stdio binary paths don't exist remotely)
        const eligibleMcp = remoteParts
          ? this.settings.mcpServers.filter(s => s.transport === 'http')
          : this.settings.mcpServers
        const acpMcpServers = toAcpMcpServers(eligibleMcp)
        const created = await this.client!.newSession(sessionFsCwd, acpMcpServers)
        this.primarySessionId = created.sessionId
        this.activeCwd = resolvedCwd
        let configOptions = created.configOptions ?? []

        // Prefer faster primary endpoints (llm-proxy / stabilitee) if DSH
        // initialized the fresh session on a backup route like ferocitee
        const preferredModel = pickPreferredDefaultModel(configOptions)
        if (preferredModel) {
          try {
            const updated = await this.client!.setConfigOption(created.sessionId, 'model', preferredModel)
            configOptions = updated.configOptions
          } catch {
            // Keep DSH's initial default if switching fails
          }
        }

        this.updateStatus({
          state: 'ready',
          sessionId: created.sessionId,
          cwd: resolvedCwd,
          remoteHost: desiredAuthority,
          error: null,
          configOptions,
          activeMcpServers: acpMcpServers.map(s => s.name)
        })
      }

      return this.status
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const unavailable = msg.includes('Could not find') || msg.includes('ENOENT')
      return this.updateStatus({
        state: unavailable ? 'unavailable' : 'error',
        error: msg,
        sessionId: null
      })
    }
  }

  /**
   * Starts a fresh primary session for the given workspace.
   */
  async newSession(cwd: string): Promise<DshStatus> {
    const resolvedCwd = normalizeWorkspaceCwd(cwd || this.activeCwd || process.cwd())
    if (this.client?.isRunning && this.primarySessionId) {
      await this.client.closeSession(this.primarySessionId).catch(() => {})
      this.primarySessionId = null
    }
    return this.connect(resolvedCwd)
  }

  /**
   * Updates a session configuration option (e.g. `model` or `reasoning_effort`).
   */
  async setConfigOption(configId: string, value: string): Promise<DshConfigOption[]> {
    if (!this.client?.isRunning || !this.primarySessionId) {
      throw new Error('Collaborator is not connected')
    }
    const res = await this.client.setConfigOption(this.primarySessionId, configId, value)
    this.updateStatus({ configOptions: res.configOptions })
    this.emit({ type: 'config_options', configOptions: res.configOptions })
    return res.configOptions
  }

  /**
   * Resolves a pending permission prompt from the UI.
   */
  resolvePermission(requestId: string, optionId: 'allow-once' | 'reject-once' | 'cancel'): void {
    const resolver = this.pendingPermissions.get(requestId)
    if (!resolver) return
    this.pendingPermissions.delete(requestId)
    if (optionId === 'cancel') {
      resolver({ outcome: { outcome: 'cancelled' } })
    } else {
      resolver({ outcome: { outcome: 'selected', optionId } })
    }
  }

  /**
   * Cancels any in-flight collaborator or verifier subagent turn.
   */
  cancel(): void {
    this.cancelled = true
    this.rejectAllPermissions()
    if (this.client?.isRunning) {
      if (this.verifierSessionId) {
        this.client.cancel(this.verifierSessionId)
      }
      if (this.primarySessionId) {
        this.client.cancel(this.primarySessionId)
      }
    }
    this.setPhase('idle')
  }

  /**
   * Runs a full collaborative turn:
   * 1. Sends the request (with active file, selection, and comments) to the primary DSH session
   * 2. If `autoVerify` is enabled (and not cancelled), launches an independent Verifier Subagent
   *    session to cross-check AGENTS.md, style guides, workspace consistency, and comments
   * 3. If discrepancies are flagged, automatically asks the primary Collaborator to fix them
   *    and re-verifies up to `maxVerifyRounds` times
   */
  async runTurn(req: CollaboratorTurnRequest): Promise<void> {
    if (this.phase !== 'idle') {
      throw new Error('Collaborator is already busy on a turn')
    }

    this.cancelled = false
    this.editedFilesThisTurn.clear()
    this.currentPrimaryText = ''

    const status = await this.connect(req.cwd)
    if (status.state !== 'ready' || !this.client || !this.primarySessionId) {
      this.emit({ type: 'error', message: status.error || 'Could not start DeepSeek Harness' })
      return
    }

    const shouldVerify = req.verify ?? this.settings.autoVerify
    const maxRounds = Math.max(1, Math.min(5, this.settings.maxVerifyRounds))
    let lastStopReason = 'end_turn'
    let lastReport: VerificationReport | undefined

    try {
      // Pass 1: Primary Collaborator executes the request
      this.setPhase(
        'working',
        1,
        maxRounds,
        shouldVerify
          ? 'Markus drafting changes (Advocatus Diaboli active)...'
          : 'Markus is working on your request...'
      )
      const effectiveCwd = this.activeCwd || req.cwd
      const sessionReq: CollaboratorTurnRequest = {
        ...req,
        cwd: toSessionFsPath(effectiveCwd) || effectiveCwd,
        activeFilePath: toSessionFsPath(req.activeFilePath),
        workspaceFolders: req.workspaceFolders?.map(f => toSessionFsPath(f) || f),
        comments: req.comments?.map(c => ({ ...c, filePath: toSessionFsPath(c.filePath) })),
        activeDocumentComments: req.activeDocumentComments?.map(c => ({ ...c, filePath: toSessionFsPath(c.filePath) })),
        verify: shouldVerify
      }
      const collaboratorPrompt = buildCollaboratorPrompt(sessionReq)
      const primaryResult = await this.client.prompt(this.primarySessionId, collaboratorPrompt)
      lastStopReason = primaryResult.stopReason

      if (this.cancelled || lastStopReason === 'cancelled') {
        this.emit({
          type: 'turn_complete',
          stopReason: 'cancelled',
          editedFiles: Array.from(this.editedFilesThisTurn)
        })
        return
      }

      // Advocatus Diaboli: run the hostile clean-context reviewer ONLY when changes were actually made
      const touchedFiles = Array.from(this.editedFilesThisTurn)
      let fixRounds = 0
      if (shouldVerify && touchedFiles.length > 0) {
        for (let round = 1; round <= maxRounds; round++) {
          if (this.cancelled) break

          const currentEditedFiles = Array.from(this.editedFilesThisTurn)
          const scopedDiff = isRemotePath(effectiveCwd)
            ? await getRemoteScopedGitDiff(effectiveCwd, currentEditedFiles, MAX_DIFF_CHARS)
            : captureScopedGitDiff(effectiveCwd, currentEditedFiles)

          this.setPhase(
            'verifying',
            round,
            maxRounds,
            `Advocatus Diaboli inspecting changes (round ${round}/${maxRounds})...`
          )

          const report = await this.runVerifierSubagent({
            cwd: effectiveCwd,
            originalRequest: req.prompt,
            activeFilePath: sessionReq.activeFilePath,
            editedFiles: currentEditedFiles,
            gitDiff: scopedDiff,
            comments: sessionReq.comments,
            collaboratorSummary: this.currentPrimaryText,
            round,
            maxRounds
          })

          lastReport = report
          this.emit({ type: 'verification_result', report })

          if (this.cancelled || report.status === 'pass' || round >= maxRounds) {
            break
          }

          // Feed Advocatus Diaboli objections back to Markus: fix valid ones OR conclude no useful feedback remains
          fixRounds += 1
          this.setPhase(
            'fixing',
            round,
            maxRounds,
            `Markus addressing ${report.issues.length} Advocatus Diaboli point${report.issues.length === 1 ? '' : 's'} (round ${round}/${maxRounds})...`
          )
          this.currentPrimaryText = ''
          const fixResult = await this.client.prompt(this.primarySessionId, buildFixPrompt(report))
          lastStopReason = fixResult.stopReason

          if (this.cancelled || lastStopReason === 'cancelled') {
            break
          }

          const dismissal = parseCollaboratorDismissal(this.currentPrimaryText)
          if (dismissal.dismissed) {
            const dismissedReport: VerificationReport = {
              round,
              maxRounds,
              status: 'dismissed',
              summary: dismissal.reason || 'Markus concluded no useful actionable feedback remains.',
              issues: [],
              rawText: this.currentPrimaryText
            }
            lastReport = dismissedReport
            this.emit({ type: 'verification_result', report: dismissedReport })
            break
          }
        }

        // Only after all edits and Advocatus Diaboli rounds finish, let Markus compose the final user-facing message
        if (!this.cancelled && lastStopReason !== 'cancelled') {
          this.setPhase('summarizing', undefined, undefined, 'Markus drafting final response...')
          this.currentPrimaryText = ''
          const summaryResult = await this.client.prompt(
            this.primarySessionId,
            buildFinalSummaryPrompt({
              editedFiles: Array.from(this.editedFilesThisTurn),
              lastReport,
              fixRounds
            })
          )
          lastStopReason = summaryResult.stopReason
        }
      }

      this.emit({
        type: 'turn_complete',
        stopReason: lastStopReason,
        editedFiles: Array.from(this.editedFilesThisTurn),
        verification: lastReport
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.emit({ type: 'error', message })
    } finally {
      this.setPhase('idle')
    }
  }

  /**
   * Runs the independent Verifier Subagent on demand (without a preceding edit turn)
   * to audit the active file and workspace against AGENTS.md and check for discrepancies.
   */
  async verifyWorkspaceNow(params: {
    cwd: string
    activeFilePath?: string | null
    comments?: CollaboratorTurnRequest['comments']
  }): Promise<void> {
    if (this.phase !== 'idle') {
      throw new Error('Collaborator is already busy')
    }

    this.cancelled = false
    const status = await this.connect(params.cwd)
    if (status.state !== 'ready' || !this.client) {
      this.emit({ type: 'error', message: status.error || 'Could not start DeepSeek Harness' })
      return
    }

    try {
      this.setPhase('verifying', 1, 1, 'Verifier subagent auditing workspace & AGENTS.md...')
      const report = await this.runVerifierSubagent({
        cwd: this.activeCwd || params.cwd,
        originalRequest: 'Audit the active document and workspace for cross-file discrepancies, AGENTS.md / style guide violations, and unresolved comments.',
        activeFilePath: params.activeFilePath,
        editedFiles: params.activeFilePath ? [params.activeFilePath] : [],
        comments: params.comments,
        collaboratorSummary: 'Manual workspace consistency & style verification requested by user.',
        round: 1,
        maxRounds: 1
      })
      this.emit({ type: 'verification_result', report })
      this.emit({ type: 'turn_complete', stopReason: 'end_turn', editedFiles: [], verification: report })
    } catch (err) {
      this.emit({ type: 'error', message: err instanceof Error ? err.message : String(err) })
    } finally {
      this.setPhase('idle')
    }
  }

  /**
   * Spawns a fresh, isolated DSH ACP session for unbiased verification,
   * syncs the current model selection to it, runs the verification prompt,
   * and closes the session cleanly afterward.
   */
  private async runVerifierSubagent(params: {
    cwd: string
    originalRequest: string
    activeFilePath?: string | null
    editedFiles: string[]
    gitDiff?: string | null
    comments?: CollaboratorTurnRequest['comments']
    collaboratorSummary: string
    round: number
    maxRounds: number
  }): Promise<VerificationReport> {
    if (!this.client?.isRunning) {
      return {
        round: params.round,
        maxRounds: params.maxRounds,
        status: 'error',
        summary: 'Reviewer could not run because DSH is disconnected.',
        issues: [],
        rawText: ''
      }
    }

    this.currentVerifierText = ''
    let sessionId: string | null = null

    try {
      // Fresh, isolated ACP session with clean context & no MCP side effects
      const verifierFsCwd = toSessionFsPath(params.cwd) || params.cwd
      const created = await this.client.newSession(verifierFsCwd, [])
      sessionId = created.sessionId
      this.verifierSessionId = sessionId

      // Match the user's selected model on the reviewer session if configured
      const selectedModel = this.status.configOptions.find(o => o.id === 'model')?.currentValue
      if (selectedModel) {
        await this.client.setConfigOption(sessionId, 'model', selectedModel).catch(() => {})
      }

      const verifierPrompt = buildVerifierPrompt({
        ...params,
        activeFilePath: toSessionFsPath(params.activeFilePath),
        editedFiles: params.editedFiles.map(f => toSessionFsPath(f) || f),
        comments: params.comments?.map(c => ({ ...c, filePath: toSessionFsPath(c.filePath) })),
        aspects: this.settings.extraEffortAspects
      })
      await this.client.prompt(sessionId, verifierPrompt)

      return parseVerificationReport(this.currentVerifierText, params.round, params.maxRounds)
    } catch (err) {
      return {
        round: params.round,
        maxRounds: params.maxRounds,
        status: 'error',
        summary: err instanceof Error ? err.message : String(err),
        issues: [],
        rawText: this.currentVerifierText
      }
    } finally {
      this.verifierSessionId = null
      if (sessionId && this.client?.isRunning) {
        await this.client.closeSession(sessionId).catch(() => {})
      }
    }
  }

  private handleSessionUpdate(params: AcpSessionUpdateParams): void {
    const role: 'collaborator' | 'verifier' =
      params.sessionId === this.verifierSessionId ? 'verifier' : 'collaborator'
    const update = params.update

    switch (update.sessionUpdate) {
      case 'agent_thought_chunk': {
        const text = extractTextFromContent(update.content)
        if (text) {
          this.emit({ type: 'thought', role, text, messageId: update.messageId })
        }
        break
      }

      case 'agent_message_chunk': {
        const text = extractTextFromContent(update.content)
        if (text) {
          if (role === 'verifier') {
            this.currentVerifierText += text
          } else {
            this.currentPrimaryText += text
          }
          this.emit({ type: 'message', role, text, messageId: update.messageId })
        }
        break
      }

      case 'tool_call': {
        const toolCallId = update.toolCallId || `tool-${Date.now()}`
        const title = update.title || 'tool'
        this.toolMetaById.set(toolCallId, { title, rawInput: update.rawInput })

        if (role === 'collaborator' && WRITE_TOOL_NAME_PATTERN.test(title)) {
          for (const fp of extractFilePathsFromInput(update.rawInput)) {
            this.editedFilesThisTurn.add(fp)
          }
        }

        this.emit({
          type: 'tool_call',
          role,
          toolCallId,
          title,
          status: 'in_progress',
          rawInput: update.rawInput
        })
        break
      }

      case 'tool_call_update': {
        const toolCallId = update.toolCallId || ''
        const meta = this.toolMetaById.get(toolCallId)
        const output = extractTextFromContent(update.content)
        this.emit({
          type: 'tool_call',
          role,
          toolCallId,
          title: meta?.title || 'tool',
          status: update.status === 'failed' ? 'failed' : 'completed',
          rawInput: meta?.rawInput,
          output
        })
        break
      }

      case 'usage_update': {
        if (typeof update.used === 'number' && typeof update.size === 'number') {
          this.emit({ type: 'usage', used: update.used, size: update.size })
        }
        break
      }

      case 'config_option_update': {
        if (role === 'collaborator' && Array.isArray(update.configOptions)) {
          this.updateStatus({ configOptions: update.configOptions })
          this.emit({ type: 'config_options', configOptions: update.configOptions })
        }
        break
      }
    }
  }

  private async handlePermissionRequest(
    params: AcpPermissionRequestParams
  ): Promise<AcpPermissionResponse> {
    const isVerifier = params.sessionId === this.verifierSessionId
    const meta = this.toolMetaById.get(params.toolCall.toolCallId)
    const toolName = meta?.title || 'tool'

    // Verifier subagent and final-summary phase are strictly read-only: allow read/search tools, reject writes
    if (isVerifier || this.phase === 'summarizing') {
      if (READ_ONLY_TOOL_PATTERN.test(toolName) && !WRITE_TOOL_NAME_PATTERN.test(toolName)) {
        return { outcome: { outcome: 'selected', optionId: 'allow-once' } }
      }
      return { outcome: { outcome: 'selected', optionId: 'reject-once' } }
    }

    // Auto-approve when enabled in Collaborator settings
    if (this.settings.autoApproveEdits) {
      return { outcome: { outcome: 'selected', optionId: 'allow-once' } }
    }

    // Otherwise surface an interactive approval card in the Collaborator UI
    const requestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const request: DshPermissionRequest = {
      requestId,
      sessionId: params.sessionId,
      toolCallId: params.toolCall.toolCallId,
      toolName,
      toolInput: meta?.rawInput,
      options: params.options
    }

    return new Promise<AcpPermissionResponse>((resolve) => {
      this.pendingPermissions.set(requestId, resolve)
      this.emit({ type: 'permission_request', request })
    })
  }

  private rejectAllPermissions(): void {
    for (const [, resolve] of this.pendingPermissions) {
      resolve({ outcome: { outcome: 'cancelled' } })
    }
    this.pendingPermissions.clear()
  }

  async disconnect(): Promise<void> {
    this.cancel()
    if (this.client) {
      await this.client.stop()
      this.client = null
    }
    this.primarySessionId = null
    this.verifierSessionId = null
    this.updateStatus({ state: 'disconnected', sessionId: null })
  }
}
