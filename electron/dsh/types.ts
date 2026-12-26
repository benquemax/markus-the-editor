/**
 * DeepSeek Harness (DSH) ACP Collaborator Types
 *
 * Shared type definitions used by the Node ACP client (`electron/dsh/`),
 * Electron IPC / preload bridge, Vite web-dev middleware, and React UI.
 */

export type DshConnectionState = 'disconnected' | 'starting' | 'ready' | 'error' | 'unavailable'

export type DshSourceMode = 'auto' | 'system' | 'bundled'

export interface DshRuntimeInfo {
  systemAvailable: boolean
  systemPath: string | null
  systemVersion: string | null
  bundledAvailable: boolean
  bundledPath: string | null
  bundledVersion: string | null
  bundledKind: 'packaged' | 'managed' | null
  nodeVersion: string
  nodeCompatible: boolean
}

export interface ExtraEffortAspect {
  id: string
  label: string
  description: string
  /** Concrete instruction injected into the hostile PR reviewer's checklist */
  instruction: string
  enabled: boolean
  /** True for built-in aspects (can be toggled, but custom ones can also be deleted) */
  builtIn?: boolean
}

export const DEFAULT_EXTRA_EFFORT_ASPECTS: ExtraEffortAspect[] = [
  {
    id: 'cross-file-consistency',
    label: 'Cross-file consistency',
    description: 'Flag contradictions, broken links, or outdated facts in related workspace files caused by the diff',
    instruction: 'Check whether the changes introduce anything inconsistent, broken, or silly relative to directly related workspace files (references, facts, names, dates, terminology, outlines, links). Only inspect files relevant to the diff — do NOT audit unrelated files.',
    enabled: true,
    builtIn: true
  },
  {
    id: 'agents-and-style',
    label: 'AGENTS.md & style guides',
    description: 'Enforce rules from AGENTS.md and any referenced writing or coding style guides on the changed content',
    instruction: 'Check whether `AGENTS.md` or any style/writing guide referenced by it applies to the changed files, and flag any rule, tone, terminology, or formatting violations in the diff.',
    enabled: true,
    builtIn: true
  },
  {
    id: 'completeness-and-quality',
    label: 'Completeness & PR quality',
    description: 'Catch half-finished edits, regressions, edge cases, broken Markdown/YAML/tables, or sloppy omissions',
    instruction: 'Review the changes like a strict, skeptical PR reviewer: verify the edit completely fulfills the request with no half-done sections, broken YAML frontmatter, malformed tables/markup, stray placeholders, unintended deletions, or obvious mistakes.',
    enabled: true,
    builtIn: true
  },
  {
    id: 'comment-resolution',
    label: 'Comment resolution',
    description: 'Verify every targeted margin comment was genuinely resolved accurately on disk',
    instruction: 'If the user asked to address margin comments, confirm every targeted comment was genuinely resolved on disk (not ignored or superficially patched) and no broken comment markers remain.',
    enabled: true,
    builtIn: true
  }
]

export interface McpKeyValue {
  name: string
  value: string
}

export interface McpServerConfig {
  id: string
  name: string
  enabled: boolean
  transport: 'stdio' | 'http'
  /** Executable name or absolute path for stdio servers (auto-resolved via PATH & ~/.local/bin) */
  command?: string
  /** CLI arguments passed to stdio servers */
  args?: string[]
  /** Extra environment variables for stdio servers */
  env?: McpKeyValue[]
  /** Endpoint URL for Streamable HTTP MCP servers */
  url?: string
  /** Extra HTTP request headers for Streamable HTTP MCP servers */
  headers?: McpKeyValue[]
}

export interface DshStatus {
  state: DshConnectionState
  command: string
  agentName?: string
  agentVersion?: string
  sessionId?: string | null
  cwd?: string | null
  /** Set when connected to a remote DSH instance over SSH (e.g. `lab@ferocitee`) */
  remoteHost?: string | null
  error?: string | null
  configOptions: DshConfigOption[]
  /** Names of MCP servers mounted on the current active ACP session */
  activeMcpServers?: string[]
}

export interface DshConfigOptionChoice {
  value: string
  name: string
  description?: string
}

export interface DshConfigOptionGroup {
  group: string
  name: string
  options: DshConfigOptionChoice[]
}

export interface DshConfigOption {
  id: string
  name: string
  category?: string
  type: 'select'
  currentValue: string
  options: Array<DshConfigOptionChoice | DshConfigOptionGroup>
}

export interface DshSettings {
  /** Which DSH installation to launch: auto (system then bundled), system only, or bundled/managed only */
  dshSource: DshSourceMode
  /** CLI command used when launching system DeepSeek Harness (default: 'dsh') */
  command: string
  /** Extra effort: run a hostile clean-context PR reviewer on changes until approved or no useful feedback remains */
  autoVerify: boolean
  /** Maximum review-and-fix rounds for Extra effort */
  maxVerifyRounds: number
  /** Configurable checklist of aspects enforced by the Extra effort hostile reviewer */
  extraEffortAspects: ExtraEffortAspect[]
  /** Automatically approve workspace file edits without manual permission prompts */
  autoApproveEdits: boolean
  /** User-configured MCP servers mounted into Markus Collaborator ACP sessions */
  mcpServers: McpServerConfig[]
}

export const DEFAULT_DSH_SETTINGS: DshSettings = {
  dshSource: 'auto',
  command: 'dsh',
  autoVerify: false,
  maxVerifyRounds: 4,
  extraEffortAspects: DEFAULT_EXTRA_EFFORT_ASPECTS,
  autoApproveEdits: true,
  mcpServers: []
}

export interface DocumentCommentInput {
  id: string
  highlightedText: string
  entries: Array<{ author: string; text: string }>
  filePath?: string | null
}

export interface CollaboratorTurnRequest {
  prompt: string
  cwd: string
  activeFilePath?: string | null
  activeFileIsDirty?: boolean
  workspaceFolders?: string[]
  /** Comments explicitly targeted by "Send to Agent", "Ask Agent", or "Work on Comments" */
  comments?: DocumentCommentInput[]
  /** Live open margin comments currently present in the active editor buffer (including unsaved comments) */
  activeDocumentComments?: DocumentCommentInput[]
  highlightedSelection?: string | null
  /** Override Extra effort for this turn (defaults to settings.autoVerify) */
  verify?: boolean
}

export interface VerificationIssue {
  file?: string
  severity: 'error' | 'warning'
  category?: 'discrepancy' | 'style' | 'comment' | 'formatting' | 'other'
  description: string
  suggestedFix?: string
}

export interface VerificationReport {
  round: number
  maxRounds: number
  status: 'pass' | 'issues' | 'dismissed' | 'error'
  summary: string
  issues: VerificationIssue[]
  rawText: string
}

export interface DshPermissionRequest {
  requestId: string
  sessionId: string
  toolCallId: string
  toolName?: string
  toolInput?: unknown
  options: Array<{ optionId: string; name: string; kind: string }>
}

export type CollaboratorPhase = 'idle' | 'working' | 'verifying' | 'fixing' | 'summarizing'

export type DshStreamEvent =
  | { type: 'status'; status: DshStatus }
  | { type: 'phase'; phase: CollaboratorPhase; round?: number; maxRounds?: number; detail?: string }
  | { type: 'thought'; role: 'collaborator' | 'verifier'; text: string; messageId?: string }
  | { type: 'message'; role: 'collaborator' | 'verifier'; text: string; messageId?: string }
  | {
      type: 'tool_call'
      role: 'collaborator' | 'verifier'
      toolCallId: string
      title: string
      status: 'in_progress' | 'completed' | 'failed'
      rawInput?: unknown
      output?: string
    }
  | { type: 'usage'; used: number; size: number }
  | { type: 'config_options'; configOptions: DshConfigOption[] }
  | { type: 'permission_request'; request: DshPermissionRequest }
  | { type: 'verification_result'; report: VerificationReport }
  | { type: 'turn_complete'; stopReason: string; editedFiles: string[]; verification?: VerificationReport }
  | { type: 'error'; message: string }
