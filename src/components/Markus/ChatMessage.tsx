/**
 * ChatMessage Component
 *
 * Displays a single chat message with markdown rendering,
 * tool call displays, and status indicators.
 */

import { useState, useCallback, type ReactNode } from 'react'
import { User, Bot, Copy, Check, ChevronDown, ChevronUp, Terminal, FileText, FileEdit, Search, FolderOpen, Zap } from 'lucide-react'
import type { MarkusChatMessage, MarkusToolCallRecord } from '../../lib/markus/types'
import { cn } from '../../lib/utils'
import MarkdownIt from 'markdown-it'

// Initialize markdown parser
const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
  breaks: true
})

/**
 * Returns a human-readable summary of the most relevant argument for a tool
 * call (opencode tool names and input fields).
 */
function getToolSummary(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'bash': return String(args.command || '').slice(0, 60)
    case 'read': return String(args.filePath || '').slice(0, 60)
    case 'write': return String(args.filePath || '').slice(0, 60)
    case 'edit': return String(args.filePath || '').slice(0, 60)
    case 'glob': return String(args.pattern || '').slice(0, 60)
    case 'grep': return String(args.pattern || '').slice(0, 60)
    case 'list': return String(args.path || '.').slice(0, 60)
    case 'task': return String(args.description || '').slice(0, 60)
    default: return ''
  }
}

const TOOL_ICONS: Record<string, ReactNode> = {
  bash: <Terminal className="w-3 h-3" />,
  read: <FileText className="w-3 h-3" />,
  write: <FileEdit className="w-3 h-3" />,
  edit: <FileEdit className="w-3 h-3" />,
  glob: <Search className="w-3 h-3" />,
  grep: <Search className="w-3 h-3" />,
  list: <FolderOpen className="w-3 h-3" />,
  task: <Zap className="w-3 h-3" />,
}

/**
 * Collapsible list of tool calls used during a response.
 * Collapsed by default to keep the chat clean; expandable for debugging.
 */
function ToolsList({ toolCalls }: { toolCalls: MarkusToolCallRecord[] }) {
  const [isExpanded, setIsExpanded] = useState(false)
  if (toolCalls.length === 0) return null

  return (
    <div className="rounded border border-border/30 bg-muted/20 overflow-hidden text-xs">
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="w-full flex items-center gap-2 px-2 py-1.5 hover:bg-muted/40 transition-colors text-muted-foreground"
      >
        {isExpanded ? <ChevronUp className="w-3 h-3 flex-shrink-0" /> : <ChevronDown className="w-3 h-3 flex-shrink-0" />}
        <span>{toolCalls.length} tool{toolCalls.length !== 1 ? 's' : ''} used</span>
      </button>
      {isExpanded && (
        <div className="border-t border-border/30 divide-y divide-border/20">
          {toolCalls.map((tc) => {
            const summary = getToolSummary(tc.name, (tc.arguments as Record<string, unknown>) || {})
            const icon = TOOL_ICONS[tc.name] || <Zap className="w-3 h-3" />
            return (
              <div key={tc.id} className="flex items-start gap-2 px-2 py-1.5 text-muted-foreground">
                <span className="flex-shrink-0 mt-0.5 text-muted-foreground/70">{icon}</span>
                <span className="font-medium flex-shrink-0">{tc.name}</span>
                {summary && <span className="truncate text-muted-foreground/70 font-mono">{summary}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

interface ChatMessageProps {
  message: MarkusChatMessage
}

export function ChatMessage({ message }: ChatMessageProps) {
  const [copied, setCopied] = useState(false)
  const isUser = message.role === 'user'
  const isError = message.status === 'error'

  // Strip "[User Response] " prefix — used internally by the thought loop
  // but shouldn't be shown in the UI
  const displayContent = message.content?.replace(/^\[User Response\]\s*/, '') || ''

  /**
   * Copies the message content to clipboard.
   */
  const handleCopy = useCallback(async () => {
    if (!message.content) return
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Silently fail
    }
  }, [message.content])

  return (
    <div
      className={cn(
        'flex gap-3 group',
        isUser && 'flex-row-reverse'
      )}
    >
      {/* Avatar */}
      <div
        className={cn(
          'flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center',
          isUser ? 'bg-primary text-primary-foreground' : 'bg-muted'
        )}
      >
        {isUser ? (
          <User className="w-4 h-4" />
        ) : (
          <Bot className="w-4 h-4" />
        )}
      </div>

      {/* Message content */}
      <div
        className={cn(
          'flex-1 max-w-[85%] space-y-2',
          isUser && 'text-right'
        )}
      >
        {/* Main content bubble */}
        {displayContent.trim() && (
          <div
            className={cn(
              'inline-block p-3 rounded-lg text-sm',
              isUser
                ? 'bg-muted text-foreground'
                : 'bg-card text-card-foreground border border-border/50',
              isError && 'bg-destructive/10 border border-destructive/30'
            )}
          >
            <div
              className="prose prose-sm max-w-none dark:prose-invert"
              dangerouslySetInnerHTML={{
                __html: md.render(displayContent)
              }}
            />
          </div>
        )}

        {/* Tool calls */}
        {message.toolCalls && message.toolCalls.length > 0 && (
          <ToolsList toolCalls={message.toolCalls} />
        )}

        {/* Error message */}
        {isError && message.error && (
          <div className="text-xs text-destructive mt-1">
            {message.error}
          </div>
        )}

        {/* Timestamp and copy button */}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{new Date(message.timestamp).toLocaleTimeString()}</span>
          {message.content && (
            <button
              onClick={handleCopy}
              className={cn(
                'p-0.5 rounded hover:bg-accent transition-colors',
                'opacity-0 group-hover:opacity-100'
              )}
              title={copied ? 'Copied!' : 'Copy message'}
            >
              {copied ? (
                <Check className="w-3 h-3 text-green-500" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
