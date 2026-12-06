/**
 * EditorToolbar Component
 *
 * Slim, unobtrusive formatting bar displayed above the ProseMirror markdown canvas.
 * Reflects active marks and block types at the current cursor selection and provides
 * quick access to headings, inline formatting, lists, blocks, undo/redo, and the
 * unified right-aligned document switches (`Source`, `Comments`, `Metadata`).
 *
 * The document switches display icon + text labels when horizontal space allows,
 * and automatically collapse to icon-only buttons when the editor pane narrows.
 */

import { useRef } from 'react'
import { EditorView } from 'prosemirror-view'
import { toggleMark, setBlockType, wrapIn } from 'prosemirror-commands'
import { wrapInList } from 'prosemirror-schema-list'
import { undo, redo } from 'prosemirror-history'
import {
  Bold, Italic, Code, Heading1, Heading2, Heading3,
  List, ListOrdered, Quote, FileCode2, Minus,
  Undo2, Redo2, MessageSquarePlus, MessageSquare, Tag, Code2
} from 'lucide-react'
import { schema } from '../editor/schema'
import { cn } from '../lib/utils'
import { CanvasPanelMode } from '../lib/canvasPanel'
import { useCompactToolbar } from '../lib/useCompactToolbar'
import { ToolbarSwitchButton } from './DocumentToolbarSwitch'

interface EditorToolbarProps {
  view: EditorView | null
  /** Monotonically incremented on editor state changes to keep active states fresh */
  selectionTick: number
  hasMetadata: boolean
  showMetadata: boolean
  onToggleMetadata: () => void
  commentCount: number
  sidePanelMode: CanvasPanelMode
  onToggleSource: () => void
  onToggleComments: () => void
  onAddComment: () => void
}

function isMarkActive(view: EditorView | null, markName: string): boolean {
  if (!view) return false
  const markType = schema.marks[markName]
  if (!markType) return false
  const { from, $from, to, empty } = view.state.selection
  if (empty) {
    return Boolean(markType.isInSet(view.state.storedMarks || $from.marks()))
  }
  return view.state.doc.rangeHasMark(from, to, markType)
}

function isHeadingActive(view: EditorView | null, level: number): boolean {
  if (!view) return false
  const { $from } = view.state.selection
  return $from.parent.type === schema.nodes.heading && $from.parent.attrs.level === level
}

function isBlockActive(view: EditorView | null, nodeName: string): boolean {
  if (!view) return false
  const nodeType = schema.nodes[nodeName]
  if (!nodeType) return false
  const { $from } = view.state.selection
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type === nodeType) return true
  }
  return false
}

// Collapse Source / Comments / Metadata labels to icon-only below this toolbar width
const COMPACT_SWITCH_THRESHOLD_PX = 720

export function EditorToolbar({
  view,
  selectionTick,
  hasMetadata,
  showMetadata,
  onToggleMetadata,
  commentCount,
  sidePanelMode,
  onToggleSource,
  onToggleComments,
  onAddComment
}: EditorToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement>(null)
  const isCompact = useCompactToolbar(toolbarRef, COMPACT_SWITCH_THRESHOLD_PX)

  const run = (fn: (v: EditorView) => void) => {
    if (!view) return
    view.focus()
    fn(view)
  }

  const toggleHeading = (level: number) => {
    run(v => {
      if (isHeadingActive(v, level)) {
        setBlockType(schema.nodes.paragraph)(v.state, v.dispatch)
      } else {
        setBlockType(schema.nodes.heading, { level })(v.state, v.dispatch)
      }
    })
  }

  const insertHorizontalRule = () => {
    run(v => {
      const hr = schema.nodes.horizontal_rule.create()
      v.dispatch(v.state.tr.replaceSelectionWith(hr).scrollIntoView())
    })
  }

  const btnClass = (active = false) =>
    cn(
      'flex items-center justify-center w-7 h-7 rounded-md transition-colors flex-shrink-0',
      active
        ? 'bg-accent text-foreground'
        : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
    )

  return (
    <div
      ref={toolbarRef}
      data-selection-tick={selectionTick}
      data-compact-switches={isCompact ? 'true' : 'false'}
      className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/70 bg-background/80 backdrop-blur-sm flex-shrink-0"
    >
      {/* Left formatting controls */}
      <div className="flex items-center gap-0.5 min-w-0 overflow-x-auto thin-scrollbar">
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => undo(v.state, v.dispatch)) }}
          className={btnClass()}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => redo(v.state, v.dispatch)) }}
          className={btnClass()}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-border/80 mx-1.5 flex-shrink-0" />

        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); toggleHeading(1) }}
          className={btnClass(isHeadingActive(view, 1))}
          title="Heading 1"
          aria-label="Heading 1"
        >
          <Heading1 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); toggleHeading(2) }}
          className={btnClass(isHeadingActive(view, 2))}
          title="Heading 2"
          aria-label="Heading 2"
        >
          <Heading2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); toggleHeading(3) }}
          className={btnClass(isHeadingActive(view, 3))}
          title="Heading 3"
          aria-label="Heading 3"
        >
          <Heading3 className="w-4 h-4" />
        </button>

        <div className="w-px h-4 bg-border/80 mx-1.5 flex-shrink-0" />

        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => toggleMark(schema.marks.strong)(v.state, v.dispatch)) }}
          className={btnClass(isMarkActive(view, 'strong'))}
          title="Bold (Ctrl+B)"
          aria-label="Bold"
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => toggleMark(schema.marks.em)(v.state, v.dispatch)) }}
          className={btnClass(isMarkActive(view, 'em'))}
          title="Italic (Ctrl+I)"
          aria-label="Italic"
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => toggleMark(schema.marks.code)(v.state, v.dispatch)) }}
          className={btnClass(isMarkActive(view, 'code'))}
          title="Inline Code"
          aria-label="Inline Code"
        >
          <Code className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-border/80 mx-1.5 flex-shrink-0" />

        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => wrapInList(schema.nodes.bullet_list)(v.state, v.dispatch)) }}
          className={btnClass(isBlockActive(view, 'bullet_list'))}
          title="Bullet List"
          aria-label="Bullet List"
        >
          <List className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => wrapInList(schema.nodes.ordered_list)(v.state, v.dispatch)) }}
          className={btnClass(isBlockActive(view, 'ordered_list'))}
          title="Numbered List"
          aria-label="Numbered List"
        >
          <ListOrdered className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => wrapIn(schema.nodes.blockquote)(v.state, v.dispatch)) }}
          className={btnClass(isBlockActive(view, 'blockquote'))}
          title="Blockquote"
          aria-label="Blockquote"
        >
          <Quote className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); run(v => setBlockType(schema.nodes.code_block)(v.state, v.dispatch)) }}
          className={btnClass(isBlockActive(view, 'code_block'))}
          title="Code Block"
          aria-label="Code Block"
        >
          <FileCode2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); insertHorizontalRule() }}
          className={btnClass()}
          title="Horizontal Divider"
          aria-label="Horizontal Divider"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Right document utilities: Add Comment + Source, Comments, Metadata switches */}
      <div className="flex items-center gap-1 flex-shrink-0">
        <button
          type="button"
          onMouseDown={e => { e.preventDefault(); onAddComment() }}
          className={btnClass()}
          title="Add Comment on Selection (Ctrl+Alt+M)"
          aria-label="Add Comment"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-border/80 mx-0.5 flex-shrink-0" />

        <ToolbarSwitchButton
          icon={<Code2 className="w-3.5 h-3.5" />}
          label="Source"
          active={sidePanelMode === 'source'}
          compact={isCompact}
          onClick={onToggleSource}
          title={sidePanelMode === 'source' ? 'Close Markdown Source (Ctrl+\\)' : 'Show Markdown Source (Ctrl+\\)'}
          dataTestId="toolbar-switch-source"
        />

        <ToolbarSwitchButton
          icon={<MessageSquare className="w-3.5 h-3.5" />}
          label="Comments"
          active={sidePanelMode === 'comments'}
          compact={isCompact}
          onClick={onToggleComments}
          badge={commentCount}
          tone="amber"
          title={sidePanelMode === 'comments' ? 'Close Comments' : 'Show Comments'}
          dataTestId="toolbar-switch-comments"
        />

        <ToolbarSwitchButton
          icon={<Tag className="w-3.5 h-3.5" />}
          label="Metadata"
          active={showMetadata}
          compact={isCompact}
          onClick={onToggleMetadata}
          indicatorDot={hasMetadata}
          title={showMetadata ? 'Hide Frontmatter Metadata' : 'Show Frontmatter Metadata'}
          dataTestId="toolbar-switch-metadata"
        />
      </div>
    </div>
  )
}
