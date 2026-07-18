/**
 * Markus Frontend Types
 *
 * TypeScript interfaces for the Markus AI agent feature in the renderer process.
 */

export interface MarkusConversation {
  id: string
  title: string
  workspaceId: string
  messages: MarkusChatMessage[]
  createdAt: number
  updatedAt: number
}

export interface MarkusChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: number
  toolCalls?: MarkusToolCallRecord[]
  isPlan?: boolean
  status: 'pending' | 'streaming' | 'complete' | 'error'
  error?: string
}

export interface MarkusToolCallRecord {
  id: string
  name: string
  arguments: Record<string, unknown>
  status: 'pending' | 'approved' | 'rejected' | 'executing' | 'complete' | 'error'
  result?: unknown
  error?: string
  startedAt: number
  completedAt?: number
}
