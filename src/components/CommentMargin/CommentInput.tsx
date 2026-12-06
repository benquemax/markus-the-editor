/**
 * CommentInput Component
 *
 * Text input for adding a new comment or replying to a thread.
 * Offers two clear actions matching human-like collaboration:
 * - Save as Comment (Enter or "Comment" button)
 * - Send to Agent (Ctrl+Enter or "Send to Agent" button) — records the comment
 *   on the document and immediately dispatches it to the DSH Collaborator.
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import { Sparkles } from 'lucide-react'
import { MentionAutocomplete } from './MentionAutocomplete'

interface CommentInputProps {
  onSubmit: (text: string, options?: { sendToAgent?: boolean }) => void
  placeholder?: string
  autoFocus?: boolean
}

export function CommentInput({ onSubmit, placeholder, autoFocus = false }: CommentInputProps) {
  const [text, setText] = useState('')
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionAnchor, setMentionAnchor] = useState<{ top: number; left: number } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (autoFocus && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [autoFocus])

  const updateMentionState = useCallback(() => {
    const textarea = textareaRef.current
    if (!textarea) return

    const cursorPos = textarea.selectionStart
    const textBefore = text.slice(0, cursorPos)
    const atMatch = textBefore.match(/(^|[\s])@([^\s]*)$/)

    if (atMatch) {
      setMentionQuery(atMatch[2])
      if (containerRef.current) {
        const containerRect = containerRef.current.getBoundingClientRect()
        const textareaRect = textarea.getBoundingClientRect()
        setMentionAnchor({
          top: textareaRect.top - containerRect.top,
          left: 8
        })
      }
    } else {
      setMentionQuery(null)
      setMentionAnchor(null)
    }
  }, [text])

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setText(e.target.value)
  }, [])

  useEffect(() => {
    updateMentionState()
  }, [text, updateMentionState])

  const submit = useCallback((sendToAgent: boolean) => {
    const trimmed = text.trim()
    if (!trimmed) return
    onSubmit(trimmed, { sendToAgent })
    setText('')
    setMentionQuery(null)
    setMentionAnchor(null)
  }, [text, onSubmit])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionQuery !== null) return

    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      submit(true)
      return
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit(false)
    }
  }

  const handleMentionSelect = useCallback((name: string) => {
    const textarea = textareaRef.current
    if (!textarea) return

    const cursorPos = textarea.selectionStart
    const textBefore = text.slice(0, cursorPos)
    const textAfter = text.slice(cursorPos)
    const atIndex = textBefore.lastIndexOf('@')
    const newText = textBefore.slice(0, atIndex) + '@' + name + ' ' + textAfter

    setText(newText)
    setMentionQuery(null)
    setMentionAnchor(null)

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const newCursorPos = atIndex + name.length + 2
        textareaRef.current.focus()
        textareaRef.current.setSelectionRange(newCursorPos, newCursorPos)
      }
    })
  }, [text])

  const handleMentionClose = useCallback(() => {
    setMentionQuery(null)
    setMentionAnchor(null)
  }, [])

  const hasText = text.trim().length > 0

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      {mentionQuery !== null && (
        <MentionAutocomplete
          query={mentionQuery}
          anchorRect={mentionAnchor}
          onSelect={handleMentionSelect}
          onClose={handleMentionClose}
        />
      )}
      <textarea
        ref={textareaRef}
        value={text}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onClick={updateMentionState}
        placeholder={placeholder ?? 'Add a comment... (Enter to post, Ctrl+Enter for agent)'}
        className="w-full text-xs p-2 border border-border rounded-lg bg-background text-foreground resize-none focus:outline-none focus:ring-2 focus:ring-ring/40"
        rows={2}
      />
      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          disabled={!hasText}
          onClick={() => submit(false)}
          className="px-2 py-1 text-[11px] font-medium rounded-md border border-border bg-background text-foreground hover:bg-accent disabled:opacity-40 transition-colors"
          title="Save as margin comment (Enter)"
        >
          Comment
        </button>
        <button
          type="button"
          disabled={!hasText}
          onClick={() => submit(true)}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-colors"
          title="Post comment and send immediately to Collaborator (Ctrl+Enter)"
        >
          <Sparkles className="w-3 h-3" />
          Send to Agent
        </button>
      </div>
    </div>
  )
}
