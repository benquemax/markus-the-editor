/**
 * CommentMargin Component
 *
 * Displays all comment threads for the active Markdown document inside the
 * unified resizable Canvas sidepanel. Threads are ordered by their position
 * in the document, display a snippet of their highlighted passage, and scroll
 * the document to the highlighted passage when selected.
 */

import { useMemo, useCallback } from 'react'
import { EditorView } from 'prosemirror-view'
import { TextSelection } from 'prosemirror-state'
import { MessageSquare } from 'lucide-react'
import { schema } from '../../editor/schema'
import { CommentThread } from '../../lib/comments'
import { CommentThreadView } from './CommentThread'
import { CommentPluginState, commentPluginKey, CommentPluginMeta, removeCommentMark } from '../../editor/plugins/commentPlugin'
import { sendCommentToCollaborator } from '../../lib/collaboratorBridge'

interface CommentMarginProps {
  view: EditorView | null
  commentState: CommentPluginState
  author: string
  filePath?: string | null
}

interface OrderedThread {
  thread: CommentThread
  pos: number
  highlightedText: string
}

export function CommentMargin({ view, commentState, author, filePath }: CommentMarginProps) {
  // Collect threads ordered by their position in the ProseMirror document
  const orderedThreads = useMemo<OrderedThread[]>(() => {
    if (!view || commentState.threads.size === 0) return []

    const byId = new Map<string, { pos: number; text: string }>()
    view.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return
      for (const mark of node.marks) {
        if (mark.type !== schema.marks.comment) continue
        const commentId = mark.attrs.commentId as string
        if (!commentState.threads.has(commentId)) continue
        const existing = byId.get(commentId)
        if (existing) {
          existing.text += node.text
        } else {
          byId.set(commentId, { pos, text: node.text })
        }
      }
    })

    const results: OrderedThread[] = []
    for (const [id, info] of byId.entries()) {
      const thread = commentState.threads.get(id)
      if (thread) {
        results.push({ thread, pos: info.pos, highlightedText: info.text })
      }
    }

    results.sort((a, b) => a.pos - b.pos)
    return results
  }, [view, commentState.threads])

  const handleActivate = useCallback((commentId: string, pos: number) => {
    if (!view) return
    const currentId = commentState.activeCommentId
    const newId = currentId === commentId ? null : commentId

    let tr = view.state.tr.setMeta(commentPluginKey, {
      activeCommentId: newId
    } satisfies CommentPluginMeta)

    // Scroll the referenced text into view when opening a thread card
    if (newId !== null) {
      try {
        const clamped = Math.max(0, Math.min(pos, view.state.doc.content.size))
        tr = tr.setSelection(TextSelection.near(view.state.doc.resolve(clamped))).scrollIntoView()
      } catch {
        // Ignore if pos cannot be resolved cleanly
      }
    }

    view.dispatch(tr)
  }, [view, commentState.activeCommentId])

  const extractHighlightedText = useCallback((commentId: string): string => {
    const found = orderedThreads.find(item => item.thread.id === commentId)
    return found?.highlightedText ?? ''
  }, [orderedThreads])

  const handleAddReply = useCallback((commentId: string, text: string, options?: { sendToAgent?: boolean }) => {
    if (!view) return
    const existingThread = commentState.threads.get(commentId)
    view.dispatch(
      view.state.tr.setMeta(commentPluginKey, {
        addEntry: { commentId, author, text }
      } satisfies CommentPluginMeta)
    )

    const mentionedAgent = /@(agent|dsh)\b/i.test(text)
    if (options?.sendToAgent || mentionedAgent) {
      const highlightedText = extractHighlightedText(commentId)
      sendCommentToCollaborator({
        commentId,
        highlightedText,
        commentText: text,
        author,
        filePath,
        threadHistory: [...(existingThread?.entries ?? []), { author, text }]
      })
    }
  }, [view, author, filePath, commentState.threads, extractHighlightedText])

  const handleSendThreadToAgent = useCallback((thread: CommentThread) => {
    if (thread.entries.length === 0) return
    const highlightedText = extractHighlightedText(thread.id)
    const latest = thread.entries[thread.entries.length - 1]
    sendCommentToCollaborator({
      commentId: thread.id,
      highlightedText,
      commentText: latest.text,
      author: latest.author,
      filePath,
      threadHistory: thread.entries
    })
  }, [extractHighlightedText, filePath])

  const handleResolve = useCallback((commentId: string) => {
    if (!view) return
    removeCommentMark(view, commentId)
  }, [view])

  if (orderedThreads.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center px-5 py-8 text-muted-foreground">
        <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-3">
          <MessageSquare className="w-4 h-4" />
        </div>
        <p className="text-xs font-medium text-foreground">No comments yet</p>
        <p className="text-xs mt-1 leading-relaxed max-w-[210px]">
          Select text in the document and right-click or press <kbd className="font-mono text-[10px] px-1 py-0.5 rounded bg-muted border border-border">Ctrl+Alt+M</kbd> to start a thread.
        </p>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto thin-scrollbar p-3 space-y-2.5">
      {orderedThreads.map(({ thread, pos, highlightedText }) => (
        <CommentThreadView
          key={thread.id}
          thread={thread}
          highlightedText={highlightedText}
          isActive={commentState.activeCommentId === thread.id}
          onClick={() => handleActivate(thread.id, pos)}
          onAddReply={(text, opts) => handleAddReply(thread.id, text, opts)}
          onSendThreadToAgent={() => handleSendThreadToAgent(thread)}
          onResolve={() => handleResolve(thread.id)}
        />
      ))}
    </div>
  )
}
