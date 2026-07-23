/**
 * Markus Agent Client
 *
 * Speaks to an opencode-voice server (SvelteKit app wrapping opencode,
 * default http://localhost:4680) instead of the old embedded markus-server.
 *
 * The UI-facing event vocabulary (MessageEvent) is unchanged from the old
 * protocol, so chat components don't know which backend feeds them:
 * - opencode SSE `message.part.delta` (text)    -> 'chunk'
 * - opencode SSE `message.part.updated` (tool)  -> 'tool_started' / 'tool_complete'
 * - POST /message HTTP response resolving        -> 'complete'
 */

import type { MarkusChatMessage, MarkusToolCallRecord } from './types'

// ============================================================================
// opencode shapes (kept loose on purpose; opencode adds fields freely)
// ============================================================================

export interface SessionInfo {
  id: string
  title?: string
  time?: { created?: number; updated?: number }
  [k: string]: unknown
}

export interface RepoInfo {
  id: string
  path: string
  label?: string
  [k: string]: unknown
}

export interface OpencodePart {
  id: string
  type: string
  text?: string
  messageID?: string
  sessionID?: string
  tool?: string
  state?: {
    status?: string
    input?: Record<string, unknown>
    output?: unknown
    error?: string
  }
  [k: string]: unknown
}

export interface OpencodeMessage {
  info: {
    id: string
    role: 'user' | 'assistant' | 'system'
    sessionID: string
    time?: { created: number; completed?: number }
    [k: string]: unknown
  }
  parts: OpencodePart[]
}

interface OpencodeEvent {
  type: string
  properties: Record<string, unknown>
}

// ============================================================================
// UI event vocabulary (unchanged from the old markus-server protocol)
// ============================================================================

export interface ToolCallInfo {
  id: string
  name: string
  arguments: Record<string, unknown>
  blocking?: boolean
}

export interface ToolCallResult {
  success: boolean
  data?: unknown
  error?: string
}

export interface MessageOptions {
  /** Maps to opencode's built-in 'plan' agent (read-only) vs 'build'. */
  planningMode: boolean
}

export type ConnectionEvent =
  | { type: 'connected' }
  | { type: 'disconnected'; reason?: string }
  | { type: 'error'; error: string }

export type MessageEvent =
  | { type: 'chunk'; content: string }
  | { type: 'tool_started'; toolCall: ToolCallInfo }
  | { type: 'tool_complete'; toolCallId: string; result: ToolCallResult }
  | { type: 'complete'; waitingForInput: boolean }
  | { type: 'error'; message: string }

export type EventHandler<T> = (event: T) => void

// ============================================================================
// Server URL
// ============================================================================

export function defaultServerUrl(): string {
  // ponytail: localStorage override instead of a settings UI; run
  // localStorage.setItem('markus.serverUrl', 'http://host:4680') in devtools
  // if the opencode-voice server isn't on localhost:4680.
  try {
    const override = window.localStorage.getItem('markus.serverUrl')
    if (override) return override.replace(/\/$/, '')
  } catch {
    // localStorage unavailable (SSR/tests) — use default
  }
  return 'http://localhost:4680'
}

// ============================================================================
// MarkusConnection — one session's live event stream
// ============================================================================

export class MarkusConnection {
  private es: EventSource | null = null
  private connectionHandlers = new Set<EventHandler<ConnectionEvent>>()
  private messageHandlers = new Set<EventHandler<MessageEvent>>()
  /** Message IDs seen for this session — text deltas are only forwarded for these. */
  private sessionMessageIds = new Set<string>()

  constructor(
    private serverUrl: string,
    private repoId: string,
    private sessionId: string
  ) {}

  /**
   * Opens the SSE event stream. EventSource auto-reconnects on drops, so
   * unlike the old WebSocket there is no manual reconnect logic.
   */
  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const es = new EventSource(`${this.serverUrl}/api/repos/${this.repoId}/events`)
      this.es = es
      let settled = false

      es.onopen = () => {
        this.emitConnection({ type: 'connected' })
        if (!settled) {
          settled = true
          resolve()
        }
      }

      es.onerror = () => {
        this.emitConnection({ type: 'disconnected', reason: 'SSE connection lost' })
        if (!settled) {
          settled = true
          reject(new Error('SSE connection failed'))
        }
      }

      es.onmessage = (event) => {
        try {
          this.translate(JSON.parse(event.data) as OpencodeEvent)
        } catch {
          // Malformed SSE payload — ignore
        }
      }
    })
  }

  disconnect(): void {
    this.es?.close()
    this.es = null
  }

  /**
   * Sends a chat message. Fire-and-forget like the old WS send; opencode's
   * HTTP response resolves when the turn finishes, which is our 'complete'.
   * Streaming text/tool events arrive via SSE meanwhile.
   */
  sendMessage(content: string, options: MessageOptions): void {
    const url = `${this.serverUrl}/api/repos/${this.repoId}/sessions/${this.sessionId}/message`
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: content,
        agent: options.planningMode ? 'plan' : 'build'
      })
    })
      .then(async (res) => {
        if (!res.ok) {
          const detail = await res.text().catch(() => '')
          this.emitMessage({
            type: 'error',
            message: `Send failed (${res.status}): ${detail.slice(0, 200)}`
          })
          return
        }
        this.emitMessage({ type: 'complete', waitingForInput: false })
      })
      .catch((err) => {
        this.emitMessage({
          type: 'error',
          message: err instanceof Error ? err.message : 'Send failed'
        })
      })
  }

  /** Aborts the in-flight turn. */
  cancel(): void {
    const url = `${this.serverUrl}/api/repos/${this.repoId}/sessions/${this.sessionId}/abort`
    void fetch(url, { method: 'POST' }).catch(() => {
      // Best-effort — the turn may already be over
    })
  }

  onConnection(handler: EventHandler<ConnectionEvent>): () => void {
    this.connectionHandlers.add(handler)
    return () => this.connectionHandlers.delete(handler)
  }

  onMessage(handler: EventHandler<MessageEvent>): () => void {
    this.messageHandlers.add(handler)
    return () => this.messageHandlers.delete(handler)
  }

  isConnected(): boolean {
    return this.es?.readyState === EventSource.OPEN
  }

  // Translate opencode's event bus into the UI vocabulary.
  private translate(event: OpencodeEvent): void {
    const props = event.properties ?? {}

    switch (event.type) {
      case 'message.updated': {
        const info = props['info'] as OpencodeMessage['info'] | undefined
        if (info?.sessionID === this.sessionId && info.id) {
          this.sessionMessageIds.add(info.id)
        }
        break
      }

      case 'message.part.updated': {
        const part = props['part'] as OpencodePart | undefined
        if (!part || part.sessionID !== this.sessionId) break
        // Parts can arrive before their message.updated — track the message
        // here too so early text deltas aren't dropped.
        if (part.messageID) this.sessionMessageIds.add(part.messageID)

        if (part.type === 'tool' && part.state) {
          const state = part.state
          if (state.status === 'running') {
            this.emitMessage({
              type: 'tool_started',
              toolCall: { id: part.id, name: part.tool ?? 'tool', arguments: state.input ?? {} }
            })
          } else if (state.status === 'completed') {
            this.emitMessage({
              type: 'tool_complete',
              toolCallId: part.id,
              result: { success: true, data: state.output }
            })
          } else if (state.status === 'error') {
            this.emitMessage({
              type: 'tool_complete',
              toolCallId: part.id,
              result: { success: false, error: state.error }
            })
          }
        }
        break
      }

      case 'message.part.delta': {
        if (props['field'] !== 'text') break
        const messageID = props['messageID']
        const delta = props['delta']
        if (
          typeof messageID === 'string' &&
          typeof delta === 'string' &&
          this.sessionMessageIds.has(messageID)
        ) {
          this.emitMessage({ type: 'chunk', content: delta })
        }
        break
      }

      case 'session.error': {
        if (props['sessionID'] !== this.sessionId) break
        const err = props['error']
        const message =
          err && typeof err === 'object' && 'data' in err
            ? String((err as { data?: { message?: string } }).data?.message ?? 'Session error')
            : 'Session error'
        this.emitMessage({ type: 'error', message })
        break
      }
    }
  }

  private emitConnection(event: ConnectionEvent): void {
    for (const handler of this.connectionHandlers) handler(event)
  }

  private emitMessage(event: MessageEvent): void {
    for (const handler of this.messageHandlers) handler(event)
  }
}

// ============================================================================
// MarkusClient — HTTP operations against the opencode-voice server
// ============================================================================

export class MarkusClient {
  constructor(private serverUrl: string = defaultServerUrl()) {
    this.serverUrl = serverUrl.replace(/\/$/, '')
  }

  /**
   * Checks if the server is reachable. Probes /api/repos, not /api/health —
   * the latter is a diagnostics endpoint that pings the STT/TTS/LLM
   * upstreams with 5s timeouts, far too slow for a readiness check.
   */
  async health(): Promise<void> {
    const response = await fetch(`${this.serverUrl}/api/repos`)
    if (!response.ok) throw new Error('Server is not healthy')
  }

  /**
   * Returns the repo id for a workspace path, registering it if the server
   * doesn't know it yet.
   */
  async ensureRepo(path: string): Promise<string> {
    const repos = await this.getJson<RepoInfo[]>('/api/repos')
    const existing = repos.find((r) => r.path === path)
    if (existing) return existing.id
    const created = await this.postJson<RepoInfo>('/api/repos', { path })
    return created.id
  }

  async listSessions(repoId: string): Promise<SessionInfo[]> {
    return this.getJson<SessionInfo[]>(`/api/repos/${repoId}/sessions`)
  }

  async createSession(repoId: string): Promise<SessionInfo> {
    return this.postJson<SessionInfo>(`/api/repos/${repoId}/sessions`, {})
  }

  async getSessionWithMessages(
    repoId: string,
    sessionId: string
  ): Promise<{ session: SessionInfo; messages: OpencodeMessage[] }> {
    return this.getJson(`/api/repos/${repoId}/sessions/${sessionId}`)
  }

  async deleteSession(repoId: string, sessionId: string): Promise<void> {
    const response = await fetch(`${this.serverUrl}/api/repos/${repoId}/sessions/${sessionId}`, {
      method: 'DELETE'
    })
    if (!response.ok && response.status !== 404) {
      throw new Error(await errorText(response, 'Failed to delete session'))
    }
  }

  /** Creates a live connection for a session. Call connect() on it. */
  connect(repoId: string, sessionId: string): MarkusConnection {
    return new MarkusConnection(this.serverUrl, repoId, sessionId)
  }

  private async getJson<T>(path: string): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`)
    if (!response.ok) throw new Error(await errorText(response, `GET ${path} failed`))
    return response.json()
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.serverUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    if (!response.ok) throw new Error(await errorText(response, `POST ${path} failed`))
    return response.json()
  }
}

async function errorText(response: Response, fallback: string): Promise<string> {
  const detail = await response.text().catch(() => '')
  return detail ? `${fallback} (${response.status}): ${detail.slice(0, 200)}` : `${fallback} (${response.status})`
}

/** Maps opencode's message history to the renderer's chat message shape. */
export function toMarkusMessages(messages: OpencodeMessage[]): MarkusChatMessage[] {
  return messages
    .map((m) => {
      const content = m.parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text ?? '')
        .join('\n\n')
        .trim()
      const toolCalls: MarkusToolCallRecord[] = m.parts
        .filter((p) => p.type === 'tool')
        .map((p) => ({
          id: p.id,
          name: p.tool ?? 'tool',
          arguments: p.state?.input ?? {},
          status: p.state?.status === 'error' ? ('error' as const) : ('complete' as const),
          result: p.state?.output,
          error: p.state?.error,
          startedAt: m.info.time?.created ?? 0
        }))
      const message: MarkusChatMessage = {
        id: m.info.id,
        role: m.info.role,
        content,
        timestamp: m.info.time?.created ?? 0,
        status: 'complete'
      }
      if (toolCalls.length > 0) message.toolCalls = toolCalls
      return message
    })
    .filter((m) => m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0)
}

/** Creates a Markus client instance. */
export function createMarkusClient(serverUrl?: string): MarkusClient {
  return new MarkusClient(serverUrl)
}
