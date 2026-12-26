/**
 * DeepSeek Harness (DSH) ACP Stdio Client
 *
 * Spawns `dsh --profile acp` as a managed child process and communicates with it
 * using newline-delimited JSON-RPC 2.0 (NDJSON) over stdin/stdout, matching the
 * exact Agent Client Protocol (ACP) implementation in `@deepseek-ai/dsh-acp`.
 *
 * Pure Node.js with zero Electron dependencies so it runs identically inside
 * Electron's main process AND Vite's web dev-server middleware.
 */

import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import readline from 'readline'
import type { DshConfigOption, DshSourceMode } from './types'
import type { AcpMcpServerWire } from './mcpConfig'
import { resolveDshSpawn } from './dshRuntime'
import { isRemotePath, requireValidRemotePath, shellQuote } from '../ssh/remotePath'
import { buildSshArgs, wrapPosixCommand } from '../ssh/sshClient'

interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: number | string
  method: string
  params?: unknown
}

interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: number | string
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export interface AcpInitializeResult {
  protocolVersion: number
  agentInfo?: { name?: string; version?: string }
  agentCapabilities?: Record<string, unknown>
}

export interface AcpNewSessionResult {
  sessionId: string
  configOptions?: DshConfigOption[]
}

export interface AcpSessionUpdateParams {
  sessionId: string
  update: {
    sessionUpdate: string
    messageId?: string
    content?: { type: string; text?: string } | Array<{ type: string; content?: { type: string; text?: string } }>
    toolCallId?: string
    title?: string
    kind?: string
    status?: string
    rawInput?: unknown
    used?: number
    size?: number
    configOptions?: DshConfigOption[]
  }
}

export interface AcpPermissionRequestParams {
  sessionId: string
  toolCall: { toolCallId: string }
  options: Array<{ optionId: string; name: string; kind: string }>
}

export interface AcpPermissionResponse {
  outcome:
    | { outcome: 'selected'; optionId: string }
    | { outcome: 'cancelled' }
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
}

export interface AcpClientCallbacks {
  onSessionUpdate?: (params: AcpSessionUpdateParams) => void
  onPermissionRequest?: (params: AcpPermissionRequestParams) => Promise<AcpPermissionResponse>
  onExit?: (code: number | null, stderr: string) => void
}

/**
 * Extracts a single top-level YAML list entry (e.g. `- id: llm-pi-ai`) as raw
 * text so files containing Cordis `!!js` custom YAML tags parse cleanly without
 * needing unsafe JS evaluation.
 */
function extractTopLevelYamlRow(rawYaml: string, rowId: string): string | null {
  const lines = rawYaml.split('\n')
  const start = lines.findIndex(line => line.trimEnd() === `- id: ${rowId}`)
  if (start === -1) return null

  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^- /.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n') + '\n'
}

/**
 * If the user's `acp` profile has no custom providers configured yet, inherits
 * ONLY the `llm-pi-ai` provider block from their `web` or `headless` profile
 * into a temporary `--patch` overlay (never modifying `~/.dsh`).
 */
function buildInheritedProviderPatch(): string | null {
  try {
    const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const acpPatchPath = path.join(dshHome, 'profiles', 'acp', 'cordis.patch.yml')
    if (fs.existsSync(acpPatchPath)) {
      const acpRaw = fs.readFileSync(acpPatchPath, 'utf-8')
      // Only skip inheritance if acp already defines non-empty patch rows
      if (/^- /m.test(acpRaw)) {
        return null
      }
    }

    const sourceCandidates = [
      path.join(dshHome, 'profiles', 'web', 'cordis.managed.yml'),
      path.join(dshHome, 'profiles', 'headless', 'cordis.patch.yml')
    ]

    for (const srcPath of sourceCandidates) {
      if (!fs.existsSync(srcPath)) continue
      const raw = fs.readFileSync(srcPath, 'utf-8')
      const block = extractTopLevelYamlRow(raw, 'llm-pi-ai')
      if (!block) continue

      const tmpPatchPath = path.join(os.tmpdir(), 'markus-dsh-acp-providers.yml')
      fs.writeFileSync(tmpPatchPath, block, 'utf-8')
      return tmpPatchPath
    }
  } catch {
    // Non-fatal: proceed with default ACP profile config
  }
  return null
}

export class DshAcpClient {
  private command: string
  private dshSource: DshSourceMode
  private proc: ChildProcessWithoutNullStreams | null = null
  private rl: readline.Interface | null = null
  private nextId = 1
  private pending = new Map<number | string, PendingRpc>()
  private stderrBuffer = ''
  private callbacks: AcpClientCallbacks
  private initializedInfo: AcpInitializeResult | null = null
  private remoteAuthority: string | null = null

  constructor(command = 'dsh', callbacks: AcpClientCallbacks = {}, dshSource: DshSourceMode = 'auto') {
    this.command = command
    this.dshSource = dshSource
    this.callbacks = callbacks
  }

  get isRunning(): boolean {
    return this.proc !== null && !this.proc.killed && this.proc.exitCode === null
  }

  get activeRemoteAuthority(): string | null {
    return this.remoteAuthority
  }

  get agentInfo(): { name?: string; version?: string } | undefined {
    return this.initializedInfo?.agentInfo
  }

  /**
   * Spawns `dsh --profile acp` locally OR on a remote host over SSH stdio when
   * `cwd` is an `ssh://` URI, and performs the ACP `initialize` handshake.
   */
  async start(cwd?: string): Promise<AcpInitializeResult> {
    const remoteParts = isRemotePath(cwd) ? requireValidRemotePath(cwd!) : null
    const desiredAuthority = remoteParts?.authority ?? null

    if (this.isRunning && this.initializedInfo && this.remoteAuthority === desiredAuthority) {
      return this.initializedInfo
    }

    await this.stop()
    this.stderrBuffer = ''
    this.remoteAuthority = desiredAuthority

    let proc: ChildProcessWithoutNullStreams
    let spawnLabel: string

    if (remoteParts) {
      // Never leak a local absolute binary path or multi-word local command onto a remote host;
      // default to `dsh` unless the configured command is a simple binary name.
      const configured = (this.command || 'dsh').trim()
      const isSimpleBinary = /^[A-Za-z0-9._-]+$/.test(configured) && !configured.startsWith('-')
      const remoteDshCmd = isSimpleBinary ? configured : 'dsh'

      const remotePosixScript = [
        'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.nvm/current/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"',
        `cd -- ${shellQuote(remoteParts.remotePath)} || exit 1`,
        `exec -- ${shellQuote(remoteDshCmd)} --profile acp`
      ].join('\n')

      const sshArgs = [...buildSshArgs(remoteParts), wrapPosixCommand(remotePosixScript)]
      spawnLabel = `ssh ${remoteParts.authority} (${remoteDshCmd})`
      proc = spawn('ssh', sshArgs, {
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } else {
      const { bin, prefixArgs } = resolveDshSpawn(this.command, this.dshSource)
      const args = [...prefixArgs, '--profile', 'acp']
      if (!args.includes('--patch')) {
        const inheritedPatch = buildInheritedProviderPatch()
        if (inheritedPatch) {
          args.push('--patch', inheritedPatch)
        }
      }

      const safeCwd = cwd && fs.existsSync(cwd) ? cwd : process.cwd()

      const spawnEnv: NodeJS.ProcessEnv = { ...process.env }
      // Some local unauthenticated llama/vLLM provider profiles use a named
      // placeholder env var so dsh-llm-pi-ai exposes the route; supply a benign
      // placeholder only if unset so direct local endpoints appear automatically.
      if (!spawnEnv.DSH_DIRECT_LLAMA_PLACEHOLDER) {
        spawnEnv.DSH_DIRECT_LLAMA_PLACEHOLDER = 'local'
      }

      spawnLabel = bin
      proc = spawn(bin, args, {
        cwd: safeCwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: spawnEnv
      })
    }
    const currentProc = proc
    this.proc = currentProc

    // Prevent unhandled EPIPE errors if child exits while writing to stdin
    currentProc.stdin.on('error', () => {})

    currentProc.stderr.on('data', (chunk: Buffer) => {
      if (this.proc !== currentProc) return
      this.stderrBuffer += chunk.toString('utf-8')
      if (this.stderrBuffer.length > 8000) {
        this.stderrBuffer = this.stderrBuffer.slice(-8000)
      }
    })

    const spawnErrorPromise = new Promise<never>((_, reject) => {
      currentProc.once('error', (err) => {
        const enoent = (err as NodeJS.ErrnoException).code === 'ENOENT'
        reject(
          new Error(
            enoent
              ? remoteParts
                ? 'OpenSSH client (`ssh`) not found in PATH.'
                : `Could not find "${spawnLabel}". Install DeepSeek Harness (@deepseek-ai/dsh) or set the dsh command in Settings.`
              : `Failed to spawn "${spawnLabel}": ${err.message}`
          )
        )
      })
    })

    currentProc.on('exit', (code) => {
      if (this.proc !== currentProc) return
      const stderr = this.stderrBuffer.trim()
      this.cleanupPending(
        new Error(
          stderr
            ? `dsh exited (code ${code}): ${stderr.split('\n').slice(-3).join(' ')}`
            : `dsh process exited unexpectedly (code ${code})`
        )
      )
      this.proc = null
      this.initializedInfo = null
      this.callbacks.onExit?.(code, stderr)
    })

    this.rl = readline.createInterface({ input: currentProc.stdout, crlfDelay: Infinity })
    this.rl.on('line', (line) => {
      if (this.proc !== currentProc) return
      const trimmed = line.trim()
      if (!trimmed) return
      this.handleLine(trimmed)
    })

    let initTimer: NodeJS.Timeout | null = null
    const initTimeoutPromise = new Promise<never>((_, reject) => {
      initTimer = setTimeout(() => {
        void this.stop()
        reject(new Error(`Timed out waiting for ${spawnLabel} to initialize (20s)`))
      }, 20_000)
    })

    try {
      const initResult = (await Promise.race([
        this.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'markus-the-editor', version: '0.13.0' }
        }),
        spawnErrorPromise,
        initTimeoutPromise
      ])) as AcpInitializeResult

      this.initializedInfo = initResult
      return initResult
    } finally {
      if (initTimer) clearTimeout(initTimer)
    }
  }

  async newSession(cwd: string, mcpServers: AcpMcpServerWire[] = []): Promise<AcpNewSessionResult> {
    return (await this.request('session/new', {
      cwd,
      mcpServers
    })) as AcpNewSessionResult
  }

  async listSessions(cwd?: string): Promise<{ sessions: Array<{ sessionId: string; cwd: string }> }> {
    return (await this.request('session/list', cwd ? { cwd } : {})) as {
      sessions: Array<{ sessionId: string; cwd: string }>
    }
  }

  async resumeSession(sessionId: string, cwd: string): Promise<{ configOptions?: DshConfigOption[] }> {
    return (await this.request('session/resume', {
      sessionId,
      cwd,
      mcpServers: []
    })) as { configOptions?: DshConfigOption[] }
  }

  async closeSession(sessionId: string): Promise<void> {
    if (!this.isRunning) return
    await this.request('session/close', { sessionId })
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<{ configOptions: DshConfigOption[] }> {
    return (await this.request('session/set_config_option', {
      sessionId,
      configId,
      value
    })) as { configOptions: DshConfigOption[] }
  }

  async prompt(sessionId: string, text: string): Promise<{ stopReason: string }> {
    return (await this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }]
    })) as { stopReason: string }
  }

  cancel(sessionId: string): void {
    this.notify('session/cancel', { sessionId })
  }

  async stop(): Promise<void> {
    this.cleanupPending(new Error('DSH ACP client stopped'))
    if (this.rl) {
      this.rl.close()
      this.rl = null
    }
    if (this.proc) {
      const p = this.proc
      this.proc = null
      this.initializedInfo = null
      try {
        p.stdin.end()
      } catch {
        // Ignore closed stdin
      }
      setTimeout(() => {
        if (!p.killed) {
          try {
            p.kill('SIGTERM')
          } catch {
            // Ignore already-dead process
          }
        }
      }, 400)
    }
  }

  private sendRaw(payload: JsonRpcRequest | JsonRpcNotification | JsonRpcResponse): void {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('DSH ACP process is not running')
    }
    this.proc.stdin.write(JSON.stringify(payload) + '\n')
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params?: unknown): void {
    if (!this.isRunning) return
    try {
      this.sendRaw({ jsonrpc: '2.0', method, params })
    } catch {
      // Ignore notification failure during teardown
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      // Ignore non-JSON stdout noise if any plugin prints to stdout
      return
    }

    // 1. Response to one of our outgoing requests
    if ('id' in msg && !('method' in msg)) {
      const id = msg.id as number | string
      const entry = this.pending.get(id)
      if (!entry) return
      this.pending.delete(id)

      if (msg.error && typeof msg.error === 'object') {
        const rpcErr = msg.error as { code?: number; message?: string; data?: unknown }
        const detail = typeof rpcErr.data === 'string' ? ` (${rpcErr.data})` : ''
        entry.reject(new Error(`${rpcErr.message || 'ACP request failed'}${detail}`))
      } else {
        entry.resolve(msg.result)
      }
      return
    }

    // 2. Incoming request from agent to client (e.g. session/request_permission)
    if ('id' in msg && 'method' in msg) {
      const id = msg.id as number | string
      const method = String(msg.method)
      if (method === 'session/request_permission') {
        const params = msg.params as AcpPermissionRequestParams
        const handler = this.callbacks.onPermissionRequest
        const decisionPromise = handler
          ? handler(params)
          : Promise.resolve<AcpPermissionResponse>({ outcome: { outcome: 'cancelled' } })

        decisionPromise
          .then((result) => {
            this.sendRaw({ jsonrpc: '2.0', id, result })
          })
          .catch((err) => {
            this.sendRaw({
              jsonrpc: '2.0',
              id,
              error: { code: -32000, message: err instanceof Error ? err.message : String(err) }
            })
          })
      } else {
        this.sendRaw({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unsupported client method: ${method}` }
        })
      }
      return
    }

    // 3. Notification from agent (e.g. session/update)
    if ('method' in msg) {
      const method = String(msg.method)
      if (method === 'session/update') {
        this.callbacks.onSessionUpdate?.(msg.params as AcpSessionUpdateParams)
      }
    }
  }

  private cleanupPending(err: Error): void {
    for (const [, entry] of this.pending) {
      entry.reject(err)
    }
    this.pending.clear()
  }
}
