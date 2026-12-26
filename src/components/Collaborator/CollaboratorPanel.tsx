/**
 * CollaboratorPanel Component (Markus powered by DeepSeek Harness ACP)
 *
 * Tailored collaborative editing panel backed by `dsh --profile acp`:
 * - Human-like comment collaboration (one-click "Work on Comments", direct
 *   dispatches from margin comments, and highlighted text selections)
 * - Model & reasoning effort selection exposed directly from DSH configOptions
 * - Live streaming thoughts, tool activity, and interactive permission prompts
 * - Always-on independent Verifier Subagent cards that flag AGENTS.md violations
 *   and cross-file workspace discrepancies, with one-click file jump & fix actions
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Sparkles, ShieldCheck, ShieldAlert, Send, Square, RefreshCw,
  ChevronDown, ChevronRight, Wrench, CheckCircle2, XCircle,
  Loader2, MessageSquareText, Quote, X, AlertTriangle, Plug, Server
} from 'lucide-react'
import { cn } from '../../lib/utils'
import {
  CollaboratorPhase,
  DEFAULT_DSH_SETTINGS,
  DocumentCommentInput,
  DshConfigOption,
  DshConfigOptionChoice,
  DshConfigOptionGroup,
  DshPermissionRequest,
  DshSettings,
  DshStatus,
  DshStreamEvent,
  VerificationReport
} from '../../lib/dshTypes'
import {
  CommentDispatchPayload,
  onCommentToCollaborator,
  onSelectionToCollaborator
} from '../../lib/collaboratorBridge'
import { MarkdownMessage } from './MarkdownMessage'
import { ThemedSelect, SelectOptionItem } from '../ThemedSelect'
import { findEnclosingFolder, parseRemoteUri, resolvePathAgainstWorkspace } from '../../lib/remotePath'

interface ToolCallItem {
  id: string
  role: 'collaborator' | 'verifier'
  title: string
  status: 'in_progress' | 'completed' | 'failed'
  rawInput?: unknown
  output?: string
}

type TurnStep =
  | {
      id: string
      kind: 'work' | 'fix' | 'final'
      label: string
      round?: number
      maxRounds?: number
      thought: string
      tools: ToolCallItem[]
      text: string
    }
  | {
      id: string
      kind: 'review'
      round?: number
      maxRounds?: number
      tools: ToolCallItem[]
      report?: VerificationReport
    }

interface TimelineEntry {
  id: string
  kind: 'user' | 'assistant' | 'error'
  text: string
  quote?: string
  commentCount?: number
  steps?: TurnStep[]
  advocatusEnabled?: boolean
  editedFiles?: string[]
  isStreaming?: boolean
  cwd?: string
}

const WRITE_TOOL_PATTERN = /(write|edit|replace|create|delete|remove|patch|save)/i

function isWriteTool(tool: ToolCallItem): boolean {
  return tool.role === 'collaborator' && WRITE_TOOL_PATTERN.test(tool.title)
}

interface CollaboratorPanelProps {
  workspaceFolders: string[]
  activeFilePath: string | null
  activeFileIsDirty?: boolean
  openComments: DocumentCommentInput[]
  onOpenFile: (filePath: string) => void
  onOpenSettings?: () => void
}

function isOptionGroup(opt: DshConfigOptionChoice | DshConfigOptionGroup): opt is DshConfigOptionGroup {
  return 'options' in opt && Array.isArray(opt.options)
}

function summarizeToolInput(rawInput: unknown): string {
  if (!rawInput) return ''
  if (typeof rawInput === 'string') return rawInput.slice(0, 80)
  if (typeof rawInput === 'object') {
    const obj = rawInput as Record<string, unknown>
    for (const key of ['path', 'file_path', 'filePath', 'pattern', 'query', 'command', 'name']) {
      if (typeof obj[key] === 'string' && obj[key]) {
        return String(obj[key]).slice(0, 80)
      }
    }
  }
  return ''
}

function formatToolTitle(role: 'collaborator' | 'verifier', title: string): { badge?: string; name: string } {
  const mcpMatch = title.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/)
  if (mcpMatch) {
    return {
      badge: role === 'verifier' ? `advocatus:${mcpMatch[1]}` : mcpMatch[1],
      name: mcpMatch[2]
    }
  }
  return role === 'verifier' ? { badge: 'advocatus', name: title } : { name: title }
}

export function CollaboratorPanel({
  workspaceFolders,
  activeFilePath,
  activeFileIsDirty = false,
  openComments,
  onOpenFile,
  onOpenSettings
}: CollaboratorPanelProps) {
  const [status, setStatus] = useState<DshStatus>({
    state: 'disconnected',
    command: DEFAULT_DSH_SETTINGS.command,
    configOptions: []
  })
  const [settings, setSettings] = useState<DshSettings>(DEFAULT_DSH_SETTINGS)
  const [phase, setPhase] = useState<CollaboratorPhase>('idle')
  const [phaseDetail, setPhaseDetail] = useState<string>('')
  const [entries, setEntries] = useState<TimelineEntry[]>([])
  const [input, setInput] = useState('')
  const [attachedSelection, setAttachedSelection] = useState<{ text: string; filePath?: string | null } | null>(null)
  const [pendingPermissions, setPendingPermissions] = useState<DshPermissionRequest[]>([])
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({})
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({})
  const [usage, setUsage] = useState<{ used: number; size: number } | null>(null)

  const scrollEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const activeAssistantIdRef = useRef<string | null>(null)

  // Prefer the workspace folder enclosing the active file (critical when mixing local & remote SSH folders)
  const primaryCwd =
    findEnclosingFolder(activeFilePath, workspaceFolders) ||
    workspaceFolders[0] ||
    ''
  const primaryCwdRef = useRef(primaryCwd)
  primaryCwdRef.current = primaryCwd
  const activeRemoteInfo = parseRemoteUri(primaryCwd)
  const displayRemoteHost =
    status.state === 'ready' || status.state === 'starting'
      ? status.remoteHost || null
      : status.remoteHost || activeRemoteInfo?.hostLabel || null

  // Scroll feed to bottom on new activity
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [entries, phase, pendingPermissions])

  // Load status & settings and subscribe to live DSH stream events
  useEffect(() => {
    let mounted = true

    window.electron.dsh.getStatus().then((s: DshStatus) => {
      if (mounted && s) setStatus(s)
    }).catch(() => {})

    window.electron.dsh.getSettings().then((s: DshSettings) => {
      if (mounted && s) setSettings(s)
    }).catch(() => {})

    const makeStepId = (prefix: string) =>
      `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    const ensureAssistantEntry = (): string => {
      if (activeAssistantIdRef.current) return activeAssistantIdRef.current
      const id = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      activeAssistantIdRef.current = id
      setEntries(prev => [
        ...prev,
        { id, kind: 'assistant', text: '', steps: [], isStreaming: true, cwd: primaryCwdRef.current }
      ])
      return id
    }

    const upsertTool = (tools: ToolCallItem[], nextTool: ToolCallItem): ToolCallItem[] => {
      const next = [...tools]
      const idx = next.findIndex(t => t.id === nextTool.id)
      if (idx >= 0) next[idx] = nextTool
      else next.push(nextTool)
      return next
    }

    const updateActiveSteps = (id: string, updater: (steps: TurnStep[]) => TurnStep[]) => {
      setEntries(prev => prev.map(e =>
        e.id === id ? { ...e, steps: updater(e.steps || []) } : e
      ))
    }

    const unsub = window.electron.dsh.onEvent((event: DshStreamEvent) => {
      if (!mounted) return

      switch (event.type) {
        case 'status':
          setStatus(event.status)
          window.electron.dsh.getSettings().then((s: DshSettings) => {
            if (mounted && s) setSettings(s)
          }).catch(() => {})
          break

        case 'phase': {
          setPhase(event.phase)
          setPhaseDetail(event.detail || '')
          if (event.phase === 'idle') break

          const id = ensureAssistantEntry()
          updateActiveSteps(id, (steps) => {
            const last = steps[steps.length - 1]
            if (event.phase === 'working') {
              if (last?.kind === 'work') return steps
              return [
                ...steps,
                { id: makeStepId('work'), kind: 'work', label: 'Draft changes', thought: '', tools: [], text: '' }
              ]
            }
            if (event.phase === 'verifying') {
              return [
                ...steps,
                { id: makeStepId('review'), kind: 'review', round: event.round, maxRounds: event.maxRounds, tools: [] }
              ]
            }
            if (event.phase === 'fixing') {
              const roundLabel = event.round ? `Addressing Round ${event.round} feedback` : 'Addressing feedback'
              return [
                ...steps,
                {
                  id: makeStepId('fix'),
                  kind: 'fix',
                  label: roundLabel,
                  round: event.round,
                  maxRounds: event.maxRounds,
                  thought: '',
                  tools: [],
                  text: ''
                }
              ]
            }
            if (event.phase === 'summarizing') {
              return [
                ...steps,
                { id: makeStepId('final'), kind: 'final', label: 'Final response', thought: '', tools: [], text: '' }
              ]
            }
            return steps
          })
          break
        }

        case 'config_options':
          setStatus(prev => ({ ...prev, configOptions: event.configOptions }))
          break

        case 'usage':
          setUsage({ used: event.used, size: event.size })
          break

        case 'thought': {
          if (event.role === 'verifier') break
          const id = ensureAssistantEntry()
          updateActiveSteps(id, (steps) => {
            const next = [...steps]
            const last = next[next.length - 1]
            if (!last || last.kind === 'review') {
              next.push({ id: makeStepId('work'), kind: 'work', label: 'Draft changes', thought: event.text, tools: [], text: '' })
              return next
            }
            next[next.length - 1] = { ...last, thought: last.thought + event.text }
            return next
          })
          break
        }

        case 'message': {
          if (event.role === 'verifier') break
          const id = ensureAssistantEntry()
          updateActiveSteps(id, (steps) => {
            const next = [...steps]
            const last = next[next.length - 1]
            if (!last || last.kind === 'review') {
              next.push({ id: makeStepId('work'), kind: 'work', label: 'Draft changes', thought: '', tools: [], text: event.text })
              return next
            }
            next[next.length - 1] = { ...last, text: last.text + event.text }
            return next
          })
          break
        }

        case 'tool_call': {
          const id = ensureAssistantEntry()
          const nextTool: ToolCallItem = {
            id: event.toolCallId,
            role: event.role,
            title: event.title,
            status: event.status,
            rawInput: event.rawInput,
            output: event.output
          }
          updateActiveSteps(id, (steps) => {
            const next = [...steps]
            if (event.role === 'verifier') {
              for (let i = next.length - 1; i >= 0; i--) {
                const step = next[i]
                if (step.kind === 'review') {
                  next[i] = { ...step, tools: upsertTool(step.tools, nextTool) }
                  return next
                }
              }
              next.push({ id: makeStepId('review'), kind: 'review', tools: [nextTool] })
              return next
            }

            const last = next[next.length - 1]
            if (!last || last.kind === 'review') {
              next.push({ id: makeStepId('work'), kind: 'work', label: 'Draft changes', thought: '', tools: [nextTool], text: '' })
              return next
            }
            next[next.length - 1] = { ...last, tools: upsertTool(last.tools, nextTool) }
            return next
          })
          break
        }

        case 'permission_request':
          setPendingPermissions(prev => [...prev, event.request])
          break

        case 'verification_result': {
          const id = ensureAssistantEntry()
          updateActiveSteps(id, (steps) => {
            const next = [...steps]
            const last = next[next.length - 1]
            if (last?.kind === 'review' && !last.report) {
              next[next.length - 1] = { ...last, report: event.report }
              return next
            }
            next.push({
              id: makeStepId('review'),
              kind: 'review',
              round: event.report.round,
              maxRounds: event.report.maxRounds,
              tools: [],
              report: event.report
            })
            return next
          })
          break
        }

        case 'turn_complete': {
          const id = activeAssistantIdRef.current
          if (id) {
            setEntries(prev => prev.map(e =>
              e.id === id
                ? { ...e, isStreaming: false, editedFiles: event.editedFiles }
                : e
            ))
          }
          activeAssistantIdRef.current = null
          setPhase('idle')
          setPhaseDetail('')
          break
        }

        case 'error': {
          activeAssistantIdRef.current = null
          setPhase('idle')
          setPhaseDetail('')
          setEntries(prev => [
            ...prev,
            { id: `err-${Date.now()}`, kind: 'error', text: event.message }
          ])
          break
        }
      }
    })

    return () => {
      mounted = false
      unsub()
    }
  }, [])

  const submitTurn = useCallback(async (opts: {
    prompt: string
    comments?: DocumentCommentInput[]
    highlightedSelection?: string | null
    displayLabel?: string
  }) => {
    if (phase !== 'idle') return
    const trimmed = opts.prompt.trim()
    if (!trimmed) return

    const userId = `user-${Date.now()}`
    const assistantId = `assistant-${Date.now() + 1}`
    activeAssistantIdRef.current = assistantId

    setEntries(prev => [
      ...prev,
      {
        id: userId,
        kind: 'user',
        text: opts.displayLabel || trimmed,
        quote: opts.highlightedSelection || undefined,
        commentCount: opts.comments?.length
      },
      {
        id: assistantId,
        kind: 'assistant',
        text: '',
        steps: [],
        advocatusEnabled: settings.autoVerify,
        isStreaming: true,
        cwd: primaryCwd
      }
    ])

    await window.electron.dsh.prompt({
      prompt: trimmed,
      cwd: primaryCwd,
      activeFilePath,
      activeFileIsDirty,
      workspaceFolders,
      comments: opts.comments,
      activeDocumentComments: !opts.comments && openComments.length > 0
        ? openComments.map(c => ({ ...c, filePath: activeFilePath }))
        : undefined,
      highlightedSelection: opts.highlightedSelection,
      verify: settings.autoVerify
    })
  }, [phase, primaryCwd, activeFilePath, activeFileIsDirty, workspaceFolders, openComments, settings.autoVerify])

  // Subscribe to comment dispatches ("Send to Agent" / "Ask Agent" / @agent mentions)
  useEffect(() => {
    return onCommentToCollaborator((payload: CommentDispatchPayload) => {
      const commentItem: DocumentCommentInput = {
        id: payload.commentId,
        highlightedText: payload.highlightedText,
        entries: payload.threadHistory && payload.threadHistory.length > 0
          ? payload.threadHistory
          : [{ author: payload.author, text: payload.commentText }],
        filePath: payload.filePath
      }
      void submitTurn({
        prompt: `Please address this comment from ${payload.author}: "${payload.commentText}"`,
        comments: [commentItem],
        highlightedSelection: payload.highlightedText,
        displayLabel: payload.commentText
      })
    })
  }, [submitTurn])

  // Subscribe to right-click "Send to Collaborator" selection attachments
  useEffect(() => {
    return onSelectionToCollaborator((payload) => {
      setAttachedSelection({ text: payload.highlightedText, filePath: payload.filePath })
      requestAnimationFrame(() => textareaRef.current?.focus())
    })
  }, [])

  const handleSendInput = () => {
    const trimmed = input.trim()
    if (!trimmed || phase !== 'idle') return
    const quote = attachedSelection?.text || null
    setInput('')
    setAttachedSelection(null)
    void submitTurn({
      prompt: trimmed,
      highlightedSelection: quote
    })
  }

  const handleWorkOnAllComments = () => {
    if (openComments.length === 0 || phase !== 'idle') return
    void submitTurn({
      prompt: `Please review and address all ${openComments.length} open margin comment${openComments.length === 1 ? '' : 's'} in the active document, updating any related workspace files if needed to stay consistent.`,
      comments: openComments.map(c => ({ ...c, filePath: activeFilePath })),
      displayLabel: `Address all ${openComments.length} open comment${openComments.length === 1 ? '' : 's'} in ${activeFilePath?.split('/').pop() || 'document'}`
    })
  }

  const handleConnect = async () => {
    const next = await window.electron.dsh.connect(primaryCwd)
    setStatus(next)
  }

  const handleNewSession = async () => {
    setEntries([])
    setUsage(null)
    activeAssistantIdRef.current = null
    const next = await window.electron.dsh.newSession(primaryCwd)
    setStatus(next)
  }

  const handleConfigChange = async (configId: string, value: string) => {
    const res = await window.electron.dsh.setConfigOption(configId, value)
    if (res.success && res.configOptions) {
      setStatus(prev => ({ ...prev, configOptions: res.configOptions! }))
    }
  }

  const handleToggleAutoVerify = async () => {
    const updated = await window.electron.dsh.setSettings({ autoVerify: !settings.autoVerify })
    setSettings(updated)
  }

  const handlePermission = async (requestId: string, optionId: 'allow-once' | 'reject-once' | 'cancel') => {
    setPendingPermissions(prev => prev.filter(p => p.requestId !== requestId))
    await window.electron.dsh.resolvePermission(requestId, optionId)
  }

  const isBusy = phase !== 'idle'
  const modelOption = status.configOptions.find(o => o.id === 'model')
  const reasoningOption = status.configOptions.find(o => o.id === 'reasoning_effort')

  const statusDotClass =
    status.state === 'ready' ? 'bg-emerald-500' :
    status.state === 'starting' ? 'bg-amber-500 animate-pulse' :
    status.state === 'error' || status.state === 'unavailable' ? 'bg-destructive' :
    'bg-muted-foreground/50'

  const renderSelectOption = (option: DshConfigOption) => {
    const mappedOptions: SelectOptionItem[] = option.options.map((item) =>
      isOptionGroup(item)
        ? {
            group: item.group,
            label: item.name,
            options: item.options.map(choice => ({ value: choice.value, label: choice.name }))
          }
        : { value: item.value, label: item.name }
    )

    return (
      <ThemedSelect
        key={option.id}
        value={option.currentValue}
        onValueChange={(val) => handleConfigChange(option.id, val)}
        options={mappedOptions}
        disabled={isBusy}
        title={option.name}
        ariaLabel={option.name}
        triggerClassName="max-w-[165px]"
      />
    )
  }

  return (
    <div className="h-full flex flex-col bg-muted/20 overflow-hidden">
      {/* Header */}
      <div className="px-3 py-2 border-b border-border/80 bg-muted/30 flex-shrink-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className={cn('w-2 h-2 rounded-full flex-shrink-0', statusDotClass)} title={`Status: ${status.state}`} />
            <span className="text-xs font-semibold tracking-tight text-foreground truncate">
              Markus
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-mono">
              DSH
            </span>
            {displayRemoteHost && (
              <span
                className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-blue-500/12 text-blue-600 dark:text-blue-300 font-mono truncate max-w-[120px]"
                title={`Remote DSH over SSH: ${displayRemoteHost}`}
              >
                <Server className="w-2.5 h-2.5 flex-shrink-0" />
                <span className="truncate">{displayRemoteHost}</span>
              </span>
            )}
            {status.activeMcpServers && status.activeMcpServers.length > 0 && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-mono hover:bg-emerald-500/20 transition-colors"
                title={`Active MCP servers: ${status.activeMcpServers.join(', ')} (click to configure)`}
              >
                <Server className="w-2.5 h-2.5" />
                <span>{status.activeMcpServers.length} MCP</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              type="button"
              onClick={handleNewSession}
              disabled={isBusy}
              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-40 transition-colors"
              title="New collaborator session"
              aria-label="New collaborator session"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Model, Reasoning Effort & Advocatus Diaboli checkbox */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {modelOption && renderSelectOption(modelOption)}
          {reasoningOption && renderSelectOption(reasoningOption)}
          <label
            className={cn(
              'inline-flex items-center gap-1.5 h-6 px-2 rounded-md border text-[11px] cursor-pointer select-none transition-colors',
              settings.autoVerify
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium'
                : 'border-border/80 bg-background text-muted-foreground hover:text-foreground hover:bg-accent/60'
            )}
            title="Advocatus Diaboli: run a clean-context hostile reviewer on changes until approved or no useful feedback remains"
          >
            <input
              type="checkbox"
              checked={settings.autoVerify}
              onChange={handleToggleAutoVerify}
              className="w-3 h-3 accent-emerald-600 cursor-pointer"
            />
            <span>Advocatus Diaboli</span>
          </label>
          {status.state !== 'ready' && (
            <button
              type="button"
              onClick={handleConnect}
              disabled={status.state === 'starting'}
              className="inline-flex items-center gap-1 px-2 h-6 text-[11px] font-medium rounded-md bg-primary/12 text-primary hover:bg-primary/20 disabled:opacity-50 transition-colors"
            >
              {status.state === 'starting' ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Plug className="w-3 h-3" />
              )}
              <span>{status.state === 'starting' ? 'Connecting...' : 'Connect DSH'}</span>
            </button>
          )}
          {usage && (
            <span className="text-[10px] text-muted-foreground ml-auto font-mono">
              {Math.round((usage.used / Math.max(1, usage.size)) * 100)}% ctx
            </span>
          )}
        </div>
      </div>

      {/* Connection error / setup guidance */}
      {status.error && (status.state === 'error' || status.state === 'unavailable') && (
        <div className="px-3 py-2 bg-destructive/10 border-b border-destructive/20 text-xs text-destructive flex items-start gap-2 flex-shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
          <div className="min-w-0 flex-1 leading-relaxed">{status.error}</div>
        </div>
      )}

      {/* Document Comments quick-collaboration strip */}
      {openComments.length > 0 && (
        <div className="px-3 py-2 border-b border-border/80 bg-amber-500/8 flex items-center justify-between gap-2 flex-shrink-0">
          <div className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300 min-w-0">
            <MessageSquareText className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="truncate font-medium">
              {openComments.length} open {openComments.length === 1 ? 'comment' : 'comments'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleWorkOnAllComments}
            disabled={isBusy}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-40 transition-colors flex-shrink-0"
          >
            <Sparkles className="w-3 h-3" />
            Work on Comments
          </button>
        </div>
      )}

      {/* Activity Feed */}
      <div className="flex-1 overflow-y-auto widget-scroll p-3 space-y-3">
        {entries.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8 text-muted-foreground">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center mb-3">
              <Sparkles className="w-5 h-5" />
            </div>
            <p className="text-xs font-semibold text-foreground">Collaborate with Markus</p>
            <p className="text-xs mt-1.5 leading-relaxed max-w-[240px]">
              Highlight text and right-click to leave a comment or send it here. Markus edits files live on disk and can run <span className="font-medium text-foreground">Advocatus Diaboli</span> to challenge changes in a clean context before replying.
            </p>
          </div>
        )}

        {entries.map(entry => {
          if (entry.kind === 'error') {
            return (
              <div
                key={entry.id}
                className="p-2.5 rounded-lg border border-destructive/30 bg-destructive/10 text-xs text-destructive"
              >
                {entry.text}
              </div>
            )
          }

          if (entry.kind === 'user') {
            return (
              <div key={entry.id} className="space-y-1">
                <div className="rounded-xl bg-primary/10 border border-primary/20 px-3 py-2 text-xs text-foreground">
                  {entry.quote && (
                    <div className="mb-1.5 pl-2 border-l-2 border-primary/50 text-[11px] text-muted-foreground italic line-clamp-3">
                      &ldquo;{entry.quote}&rdquo;
                    </div>
                  )}
                  <div className="whitespace-pre-wrap leading-relaxed">{entry.text}</div>
                  {entry.commentCount ? (
                    <div className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-primary font-medium">
                      <MessageSquareText className="w-3 h-3" />
                      {entry.commentCount} margin {entry.commentCount === 1 ? 'comment' : 'comments'} attached
                    </div>
                  ) : null}
                </div>
              </div>
            )
          }

          const steps = entry.steps || []
          const hasReviewPipeline = steps.some(s => s.kind === 'review' || s.kind === 'final')
          const lastReviewIdx = steps.reduce((acc, s, i) => (s.kind === 'review' && s.report ? i : acc), -1)
          const lastReport = lastReviewIdx >= 0
            ? (steps[lastReviewIdx] as Extract<TurnStep, { kind: 'review' }>).report
            : undefined
          const hasFinalMessage = hasReviewPipeline
            ? steps.some(s => s.kind === 'final' && s.text.trim().length > 0)
            : steps.some(s => s.kind === 'work' && s.text.trim().length > 0)
          const dimIntermediateClass = hasFinalMessage
            ? 'opacity-45 hover:opacity-95 focus-within:opacity-95 transition-opacity duration-300'
            : ''

          const renderToolList = (tools: ToolCallItem[]) => (
            <div className="space-y-1">
              {tools.map(tool => {
                const summary = summarizeToolInput(tool.rawInput)
                const formatted = formatToolTitle(tool.role, tool.title)
                return (
                  <div
                    key={tool.id}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-border/70 bg-background/70 text-[11px]"
                  >
                    {tool.status === 'in_progress' ? (
                      <Loader2 className="w-3 h-3 animate-spin text-primary flex-shrink-0" />
                    ) : tool.status === 'failed' ? (
                      <XCircle className="w-3 h-3 text-destructive flex-shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3 h-3 text-emerald-500 flex-shrink-0" />
                    )}
                    <Wrench className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                    {formatted.badge && (
                      <span className="text-[10px] px-1 py-0.5 rounded bg-primary/10 text-primary font-mono flex-shrink-0">
                        {formatted.badge}
                      </span>
                    )}
                    <span className="font-mono font-medium text-foreground flex-shrink-0">
                      {formatted.name}
                    </span>
                    {summary && (
                      <span className="text-muted-foreground truncate">{summary}</span>
                    )}
                  </div>
                )
              })}
            </div>
          )

          return (
            <div key={entry.id} className="space-y-2 text-xs">
              {steps.map((step, sIdx) => {
                const isLastStep = sIdx === steps.length - 1
                const isActiveStep = Boolean(entry.isStreaming && isLastStep)

                // Review step: Advocatus Diaboli inspection tools + verdict card in exact chronological order
                if (step.kind === 'review') {
                  const report = step.report
                  const showReviewTools = expandedSteps[step.id] ?? isActiveStep
                  return (
                    <div key={step.id} className={cn('space-y-1.5', dimIntermediateClass)}>
                      {step.tools.length > 0 && (
                        <div className="rounded-lg border border-border/60 bg-background/50 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setExpandedSteps(prev => ({ ...prev, [step.id]: !showReviewTools }))}
                            className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                          >
                            {showReviewTools ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                            <span>
                              Advocatus Diaboli{step.round ? ` · Round ${step.round}` : ''} inspected {step.tools.length} {step.tools.length === 1 ? 'check' : 'checks'}
                            </span>
                          </button>
                          {showReviewTools && (
                            <div className="px-2 pb-2 pt-1 border-t border-border/50">
                              {renderToolList(step.tools)}
                            </div>
                          )}
                        </div>
                      )}

                      {report && (
                        <div
                          className={cn(
                            'rounded-xl border px-3 py-2.5 space-y-2',
                            report.status === 'pass'
                              ? 'border-emerald-500/30 bg-emerald-500/8'
                              : report.status === 'dismissed'
                                ? 'border-blue-500/30 bg-blue-500/8'
                                : 'border-amber-500/40 bg-amber-500/8'
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-semibold text-[11px]">
                              {report.status === 'pass' ? (
                                <>
                                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                  <span className="text-emerald-700 dark:text-emerald-300">
                                    Advocatus Diaboli Approved (Round {report.round}/{report.maxRounds})
                                  </span>
                                </>
                              ) : report.status === 'dismissed' ? (
                                <>
                                  <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                                  <span className="text-blue-700 dark:text-blue-300">
                                    Advocatus Diaboli Concluded — No Useful Feedback Remaining (Round {report.round}/{report.maxRounds})
                                  </span>
                                </>
                              ) : (
                                <>
                                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                  <span className="text-amber-700 dark:text-amber-300">
                                    Advocatus Diaboli Flagged {report.issues.length} {report.issues.length === 1 ? 'Issue' : 'Issues'} (Round {report.round}/{report.maxRounds})
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          <MarkdownMessage
                            content={report.summary}
                            className="text-[11px] text-foreground/90"
                          />

                          {report.issues.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                              {report.issues.map((issue, iIdx) => (
                                <div
                                  key={iIdx}
                                  className="rounded-lg bg-background/80 border border-border/70 p-2 text-[11px] space-y-1"
                                >
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className={cn(
                                      'uppercase text-[9px] font-bold px-1.5 py-0.5 rounded',
                                      issue.severity === 'error'
                                        ? 'bg-destructive/15 text-destructive'
                                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    )}>
                                      {issue.severity}
                                    </span>
                                    {issue.category && (
                                      <span className="text-[10px] text-muted-foreground font-mono">
                                        {issue.category}
                                      </span>
                                    )}
                                    {issue.file && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenFile(resolvePathAgainstWorkspace(issue.file!, entry.cwd || primaryCwd))}
                                        className="text-[11px] font-mono text-primary hover:underline truncate"
                                        title={`Open ${issue.file}`}
                                      >
                                        {issue.file}
                                      </button>
                                    )}
                                  </div>
                                  <p className="text-foreground leading-relaxed">{issue.description}</p>
                                  {issue.suggestedFix && (
                                    <p className="text-muted-foreground">Fix: {issue.suggestedFix}</p>
                                  )}
                                </div>
                              ))}

                              {!entry.isStreaming && sIdx === lastReviewIdx && (
                                <button
                                  type="button"
                                  onClick={() => submitTurn({
                                    prompt: `Please fix the remaining issues flagged by Advocatus Diaboli:\n${report.issues.map((iss, n) => `${n + 1}. ${iss.file ? `[${iss.file}] ` : ''}${iss.description}${iss.suggestedFix ? ` (${iss.suggestedFix})` : ''}`).join('\n')}`,
                                    displayLabel: 'Fix remaining Advocatus Diaboli findings'
                                  })}
                                  disabled={isBusy}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-colors"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  Ask Markus to Fix
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                }

                // Intermediate draft/fix work step inside an Advocatus Diaboli loop:
                // Never renders as a premature final chat message — shows live tools while working,
                // collapses once the next phase starts, and dims once the final user message arrives.
                const hasWriteTools = step.tools.some(isWriteTool)
                const isDeferredDraftStep =
                  step.kind === 'fix' ||
                  (step.kind === 'work' && (hasReviewPipeline || (Boolean(entry.advocatusEnabled) && hasWriteTools)))

                if (isDeferredDraftStep) {
                  const isExpanded = expandedSteps[step.id] ?? isActiveStep
                  const toolSummary = step.tools.length > 0
                    ? ` · ${step.tools.length} ${step.tools.length === 1 ? 'tool' : 'tools'}`
                    : ''
                  return (
                    <div
                      key={step.id}
                      className={cn(
                        'rounded-lg border border-border/70 bg-background/50 overflow-hidden',
                        dimIntermediateClass
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedSteps(prev => ({ ...prev, [step.id]: !isExpanded }))}
                        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {isExpanded ? <ChevronDown className="w-3 h-3 flex-shrink-0" /> : <ChevronRight className="w-3 h-3 flex-shrink-0" />}
                        {isActiveStep ? (
                          <Loader2 className="w-3 h-3 animate-spin text-primary flex-shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 flex-shrink-0" />
                        )}
                        <span className="font-medium text-foreground/85 truncate">{step.label}</span>
                        {toolSummary && <span className="text-muted-foreground flex-shrink-0">{toolSummary}</span>}
                      </button>
                      {isExpanded && (
                        <div className="px-2.5 pb-2.5 pt-1.5 space-y-2 border-t border-border/60">
                          {step.thought && (
                            <div className="text-[11px] text-muted-foreground whitespace-pre-wrap max-h-36 overflow-auto border-l-2 border-border pl-2">
                              {step.thought}
                            </div>
                          )}
                          {step.tools.length > 0 && renderToolList(step.tools)}
                          {step.text && (
                            <div className="text-[11px] text-muted-foreground">
                              <MarkdownMessage content={step.text} className="text-[11px] text-muted-foreground" />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                }

                // Primary user-facing message step (either read-only/standard turn OR the final post-Advocatus summary)
                const thoughtKey = `${entry.id}-${step.id}`
                const showThought = !!expandedThoughts[thoughtKey]
                const isPostReviewFinal = step.kind === 'final'

                return (
                  <div key={step.id} className="space-y-2">
                    {step.thought && (
                      <div className={cn('rounded-lg border border-border/70 bg-background/60 overflow-hidden', dimIntermediateClass)}>
                        <button
                          type="button"
                          onClick={() => setExpandedThoughts(prev => ({ ...prev, [thoughtKey]: !prev[thoughtKey] }))}
                          className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                        >
                          {showThought ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                          <span>Reasoning</span>
                        </button>
                        {showThought && (
                          <div className="px-2.5 pb-2 text-[11px] text-muted-foreground whitespace-pre-wrap border-t border-border/60 pt-1.5 max-h-48 overflow-auto">
                            {step.thought}
                          </div>
                        )}
                      </div>
                    )}

                    {step.tools.length > 0 && (
                      <div className={dimIntermediateClass}>
                        {renderToolList(step.tools)}
                      </div>
                    )}

                    {step.text && (
                      <div
                        className={cn(
                          'rounded-xl border overflow-hidden transition-shadow',
                          isPostReviewFinal
                            ? 'border-primary/50 bg-card shadow-md ring-1 ring-primary/20'
                            : 'border-primary/35 bg-card shadow-sm'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-primary/15 bg-primary/8">
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                            <Sparkles className="w-3 h-3 text-primary flex-shrink-0" />
                            <span>Markus</span>
                          </div>
                          {isPostReviewFinal && lastReport && (
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full',
                                lastReport.status === 'pass'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : lastReport.status === 'dismissed'
                                    ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              )}
                            >
                              {lastReport.status === 'pass' ? (
                                <>
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  <span>Verified</span>
                                </>
                              ) : lastReport.status === 'dismissed' ? (
                                <>
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                  <span>Reviewed</span>
                                </>
                              ) : (
                                <>
                                  <ShieldAlert className="w-2.5 h-2.5" />
                                  <span>{lastReport.issues.length} open</span>
                                </>
                              )}
                            </span>
                          )}
                        </div>
                        <div className="px-3.5 py-2.5">
                          <MarkdownMessage content={step.text} />
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}

        {/* Interactive Permission Approval Cards */}
        {pendingPermissions.map(req => (
          <div
            key={req.requestId}
            className="rounded-xl border border-primary/40 bg-primary/8 p-3 space-y-2 text-xs"
          >
            <div className="font-semibold text-foreground flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-primary" />
              <span>Approve tool: {req.toolName || 'action'}</span>
            </div>
            {req.toolInput !== undefined && (
              <pre className="text-[10px] font-mono bg-background/80 border border-border rounded-md p-2 overflow-x-auto max-h-28">
                {typeof req.toolInput === 'string' ? req.toolInput : JSON.stringify(req.toolInput, null, 2)}
              </pre>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handlePermission(req.requestId, 'allow-once')}
                className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90"
              >
                Allow Once
              </button>
              <button
                type="button"
                onClick={() => handlePermission(req.requestId, 'reject-once')}
                className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-border bg-background hover:bg-accent"
              >
                Reject
              </button>
            </div>
          </div>
        ))}

        {/* Live phase indicator */}
        {isBusy && (
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-muted/60 text-xs text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-primary flex-shrink-0" />
            <span className="truncate">{phaseDetail || 'Working...'}</span>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Footer Composer */}
      <div className="p-2.5 border-t border-border/80 bg-background/70 flex-shrink-0 space-y-2">
        {/* Attached highlighted selection quote */}
        {attachedSelection && (
          <div className="flex items-start gap-2 px-2.5 py-1.5 rounded-lg border border-primary/30 bg-primary/8 text-[11px]">
            <Quote className="w-3.5 h-3.5 text-primary flex-shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 text-foreground line-clamp-2 italic">
              {attachedSelection.text}
            </div>
            <button
              type="button"
              onClick={() => setAttachedSelection(null)}
              className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground"
              aria-label="Remove attached selection"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <div className="relative">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSendInput()
              }
            }}
            placeholder={
              attachedSelection
                ? 'Tell Markus what to do with the selected text...'
                : 'Ask Markus to edit, cross-check, or refine...'
            }
            rows={2}
            className="w-full text-xs px-3 py-2 pr-10 rounded-xl border border-border bg-background text-foreground resize-none focus:outline-none focus:ring-2 focus:ring-ring/40"
          />
          {isBusy ? (
            <button
              type="button"
              onClick={() => window.electron.dsh.cancel()}
              className="absolute right-2 bottom-2 p-1.5 rounded-lg bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors"
              title="Stop current turn"
              aria-label="Stop"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSendInput}
              disabled={!input.trim()}
              className="absolute right-2 bottom-2 p-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-colors"
              title="Send (Enter)"
              aria-label="Send"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Bottom quick info */}
        <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:bg-accent hover:text-foreground transition-colors"
            title="Configure Advocatus Diaboli review aspects and MCP servers in Settings"
          >
            <ShieldCheck className={cn('w-3 h-3', settings.autoVerify ? 'text-emerald-500' : 'text-muted-foreground')} />
            <span>
              {settings.autoVerify
                ? `Advocatus Diaboli (${(settings.extraEffortAspects ?? []).filter(a => a.enabled).length} checks)`
                : 'Configure Advocatus Diaboli'}
            </span>
          </button>
          <span className="text-[10px]">Enter to send · Shift+Enter newline</span>
        </div>
      </div>
    </div>
  )
}
