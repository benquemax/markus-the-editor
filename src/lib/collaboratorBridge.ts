/**
 * Collaborator Event Bridge
 *
 * Connects editor comments and text selections with the DeepSeek Harness
 * Collaborator panel. Supports:
 * - Dispatching a comment thread directly to the collaborator for immediate action
 * - Attaching a highlighted text selection from the right-click context menu
 *   (so the user can either add a quick instruction or send it straight away)
 */

export interface CommentDispatchPayload {
  commentId: string
  highlightedText: string
  commentText: string
  author: string
  filePath?: string | null
  /** Full thread history if replying to an existing thread */
  threadHistory?: Array<{ author: string; text: string }>
}

export interface SelectionAttachPayload {
  highlightedText: string
  filePath?: string | null
}

type CommentListener = (payload: CommentDispatchPayload) => void
type SelectionListener = (payload: SelectionAttachPayload) => void

const commentListeners = new Set<CommentListener>()
const selectionListeners = new Set<SelectionListener>()

/** Dispatches a comment directly to the Collaborator panel to act on immediately. */
export function sendCommentToCollaborator(payload: CommentDispatchPayload): void {
  commentListeners.forEach(fn => fn(payload))
}

/** Subscribes to comment-to-collaborator dispatches. */
export function onCommentToCollaborator(listener: CommentListener): () => void {
  commentListeners.add(listener)
  return () => { commentListeners.delete(listener) }
}

/** Sends a highlighted editor selection to the Collaborator panel composer. */
export function sendSelectionToCollaborator(payload: SelectionAttachPayload): void {
  selectionListeners.forEach(fn => fn(payload))
}

/** Subscribes to selection-to-collaborator attachments. */
export function onSelectionToCollaborator(listener: SelectionListener): () => void {
  selectionListeners.add(listener)
  return () => { selectionListeners.delete(listener) }
}
