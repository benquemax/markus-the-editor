/**
 * CommentThread Component
 *
 * Displays a single comment thread card inside the Canvas sidepanel with
 * an optional quoted text preview, all entries (author + text), a reply input,
 * a one-click "Ask Agent" action, and a "Resolve" button.
 */

import { Sparkles, Check } from 'lucide-react'
import { CommentThread as CommentThreadType } from '../../lib/comments'
import { CommentInput } from './CommentInput'

interface CommentThreadProps {
  thread: CommentThreadType
  highlightedText?: string
  isActive: boolean
  onClick: () => void
  onAddReply: (text: string, options?: { sendToAgent?: boolean }) => void
  onSendThreadToAgent: () => void
  onResolve: () => void
}

export function CommentThreadView({
  thread,
  highlightedText,
  isActive,
  onClick,
  onAddReply,
  onSendThreadToAgent,
  onResolve
}: CommentThreadProps) {
  return (
    <div
      className={`
        border rounded-xl p-3 text-xs cursor-pointer transition-all
        ${isActive
          ? 'border-amber-400/80 dark:border-amber-500/70 bg-popover shadow-md'
          : 'border-border bg-muted/40 hover:bg-muted/70'
        }
      `}
      onClick={onClick}
    >
      {/* Quoted highlighted text from the document */}
      {highlightedText && (
        <div className="mb-2 pl-2 border-l-2 border-amber-400/80 text-[11px] text-muted-foreground italic line-clamp-2">
          &ldquo;{highlightedText}&rdquo;
        </div>
      )}

      {/* Thread entries */}
      <div className="space-y-2">
        {thread.entries.map((entry, i) => (
          <div key={i}>
            <span className="font-semibold text-foreground">{entry.author}</span>
            <p className="text-muted-foreground mt-0.5 whitespace-pre-wrap leading-relaxed">{entry.text}</p>
          </div>
        ))}

        {thread.entries.length === 0 && (
          <p className="text-muted-foreground italic">New comment</p>
        )}
      </div>

      {/* Reply input + actions — shown when active */}
      {isActive && (
        <div className="mt-2.5 space-y-2" onClick={e => e.stopPropagation()}>
          <CommentInput
            onSubmit={(text, options) => onAddReply(text, options)}
            autoFocus={thread.entries.length === 0}
          />
          {thread.entries.length > 0 && (
            <div className="flex items-center justify-between pt-1.5 border-t border-border/70">
              <button
                type="button"
                onClick={onSendThreadToAgent}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                title="Ask Collaborator to address this comment thread"
              >
                <Sparkles className="w-3 h-3" />
                Ask Agent
              </button>
              <button
                type="button"
                onClick={onResolve}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
              >
                <Check className="w-3 h-3" />
                Resolve
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
