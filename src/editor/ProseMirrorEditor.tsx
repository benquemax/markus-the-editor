/**
 * ProseMirrorEditor Component
 *
 * React wrapper around ProseMirror that provides a WYSIWYG markdown editor.
 * Handles plugin setup, content serialization, diff highlights, slash menu,
 * comment margin, and context menu integration.
 */

import { useEffect, useRef, useCallback, useState, forwardRef, useImperativeHandle } from 'react'
import { EditorState, TextSelection, Transaction } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { history } from 'prosemirror-history'
import { dropCursor } from 'prosemirror-dropcursor'
import { gapCursor } from 'prosemirror-gapcursor'
import { schema } from './schema'
import { markdownParser, serializeMarkdownWithComments } from './markdown'
import { buildInputRules } from './plugins/inputRules'
import { buildKeymap } from './plugins/keymap'
import { createSlashMenuPlugin, SlashMenuState, slashMenuPluginKey } from './plugins/slashMenu'
import { createPlaceholderPlugin } from './plugins/placeholder'
import { createDiffHighlightPlugin, setDiffHunks, DiffHunk } from './plugins/diffHighlight'
import { createCommentPlugin, CommentPluginState, commentPluginKey, CommentPluginMeta, addCommentCommand } from './plugins/commentPlugin'
import { createImageDropPlugin } from './plugins/imageDropPlugin'
import { SlashMenu } from '../components/SlashMenu'
import { CommentMargin } from '../components/CommentMargin/CommentMargin'
import { ContextMenu, ContextMenuItem } from '../components/ContextMenu/ContextMenu'
import { Lightbox } from '../components/Lightbox/Lightbox'
import { createMermaidNodeView, MermaidNodeView } from './nodeviews/MermaidNodeView'
import { reinitializeMermaidForTheme } from './nodeviews/mermaidRenderer'
import { createImageBlockNodeView } from './nodeviews/ImageBlockView'
import { extractComments, CommentThread } from '../lib/comments'
import { extractImageBlocks, findImageByPlaceholder, ParsedImageBlock } from '../lib/imageBlock'
import { extractFrontmatter, injectFrontmatter, FrontmatterData, FrontmatterField } from '../lib/frontmatter'
import { MetadataPanel } from '../components/MetadataPanel/MetadataPanel'
import { EditorToolbar } from '../components/EditorToolbar'
import { CanvasSplitLayout } from '../components/CanvasSplitLayout'
import { CanvasPanelMode, toggleCanvasPanelMode } from '../lib/canvasPanel'
import { CodeEditor } from '../components/FileViewer/CodeEditor'
import { createProgressPlugin, progressPluginKey, ProgressPluginMeta } from './plugins/progress/progressPlugin'
import { sendSelectionToCollaborator } from '../lib/collaboratorBridge'
import { cn } from '../lib/utils'
import { Code2, MessageSquare } from 'lucide-react'

export interface OpenDocumentComment {
  id: string
  highlightedText: string
  entries: Array<{ author: string; text: string }>
}

export interface ProseMirrorEditorHandle {
  getContent: () => string
  setContent: (content: string, options?: { preserveScroll?: boolean }) => void
  addComment: () => void
  toggleComments: () => void
  toggleSource: () => void
  toggleMetadata: () => void
  getOpenComments: () => OpenDocumentComment[]
}

interface ProseMirrorEditorProps {
  initialContent?: string
  filePath?: string | null
  onChange?: (content: string, wordCount: number, charCount: number) => void
  onSave?: () => void
  /** Author name for new comments */
  commentAuthor?: string
  /** When true, activates Show Edits mode (block-level git diff view) */
  showEdits?: boolean
  /** Persisted width percentage of the right-side Canvas sidepanel */
  canvasPanelPercent?: number
  onCanvasPanelPercentChange?: (percent: number) => void
}

/**
 * Replaces placeholder paragraph nodes with image_block nodes in a doc.
 * Walks the doc looking for paragraphs whose text matches an image placeholder,
 * then swaps the paragraph for the corresponding image_block node.
 */
function replaceImagePlaceholders(
  doc: ReturnType<typeof markdownParser.parse>,
  images: ParsedImageBlock[]
): ReturnType<typeof markdownParser.parse> {
  if (!doc || images.length === 0) return doc

  let tr = EditorState.create({ doc, schema }).tr
  let offset = 0

  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph') return
    if (node.childCount !== 1 || !node.firstChild?.isText) return

    const text = node.firstChild.text || ''
    const img = findImageByPlaceholder(images, text.trim())
    if (!img) return

    const imageNode = schema.nodes.image_block.create({
      src: img.src,
      alt: img.alt,
      title: img.title,
      width: img.width,
      align: img.align
    })

    const from = pos + offset
    const to = from + node.nodeSize
    tr = tr.replaceWith(from, to, imageNode)
    // Adjust offset: image_block is 1 token, paragraph was node.nodeSize tokens
    offset += imageNode.nodeSize - node.nodeSize
  })

  return tr.doc
}

/**
 * Parses markdown with comment markers and image blocks, returning a
 * ProseMirror doc with comment marks applied at exact boundaries (using
 * Private-Use-Area sentinels so Markdown syntax like headings, lists, and
 * links never shifts comment ranges), image_block nodes inserted, and the
 * extracted thread data.
 */
function parseWithComments(content: string) {
  // Step 0: Strip frontmatter before any markdown parsing so `---`
  // delimiters don't get interpreted as horizontal rules
  const { cleaned: fmCleaned, frontmatter } = extractFrontmatter(content)

  // Step 1: Extract comments from markdown and wrap each range with PUA sentinels
  const { cleaned: commentCleaned, comments } = extractComments(fmCleaned)
  let sentinelized = commentCleaned
  if (comments.length > 0) {
    let built = ''
    let cursor = 0
    for (let i = 0; i < comments.length; i++) {
      const c = comments[i]
      built += commentCleaned.slice(cursor, c.startOffset)
      built += `\uE000MC${i}S\uE001`
      built += commentCleaned.slice(c.startOffset, c.endOffset)
      built += `\uE000MC${i}E\uE001`
      cursor = c.endOffset
    }
    built += commentCleaned.slice(cursor)
    sentinelized = built
  }

  // Step 2: Extract <img> block tags before markdown-it parsing
  const { cleaned: imgCleaned, images } = extractImageBlocks(sentinelized)

  // Step 3: Parse the markdown (PUA sentinels survive inside text nodes)
  let doc = markdownParser.parse(imgCleaned)

  // Step 4: Replace image placeholders with image_block nodes
  doc = replaceImagePlaceholders(doc, images)

  if (!doc || comments.length === 0) {
    return { doc, threads: new Map<string, CommentThread>(), frontmatter }
  }

  // Step 5: Locate each sentinel pair in the ProseMirror doc, remove the
  // sentinels, and apply the comment mark to the exact enclosed range
  const threads = new Map<string, CommentThread>()
  let state = EditorState.create({ doc, schema })

  const findTokenRange = (currentDoc: typeof doc, token: string): { from: number; to: number } | null => {
    let found: { from: number; to: number } | null = null
    currentDoc.descendants((node, pos) => {
      if (found || !node.isText || !node.text) return
      const idx = node.text.indexOf(token)
      if (idx !== -1) {
        found = { from: pos + idx, to: pos + idx + token.length }
      }
    })
    return found
  }

  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i]
    const startToken = `\uE000MC${i}S\uE001`
    const endToken = `\uE000MC${i}E\uE001`

    const startRange = findTokenRange(state.doc, startToken)
    const endRange = findTokenRange(state.doc, endToken)
    if (!startRange || !endRange) continue

    let tr = state.tr
    // Delete end sentinel first so start sentinel positions stay valid
    tr = tr.delete(endRange.from, endRange.to)
    tr = tr.delete(startRange.from, startRange.to)

    const markFrom = startRange.from
    const markTo = endRange.from - (startRange.to - startRange.from)
    if (markTo > markFrom) {
      threads.set(comment.thread.id, comment.thread)
      const mark = schema.marks.comment.create({ commentId: comment.thread.id })
      tr = tr.addMark(markFrom, markTo, mark)
    }
    state = state.apply(tr)
  }

  return { doc: state.doc, threads, frontmatter }
}

/**
 * Serializes a ProseMirror doc to markdown, emitting inline comment markers
 * directly from comment marks and prepending frontmatter if present.
 */
function serializeWithComments(
  view: EditorView,
  threads: Map<string, CommentThread>,
  frontmatter: FrontmatterData | null = null
): string {
  const withComments = serializeMarkdownWithComments(view.state.doc, threads)
  return injectFrontmatter(withComments, frontmatter)
}

export const ProseMirrorEditor = forwardRef<ProseMirrorEditorHandle, ProseMirrorEditorProps>(
  (
    {
      initialContent = '',
      filePath,
      onChange,
      onSave,
      commentAuthor = 'Anonymous',
      showEdits,
      canvasPanelPercent = 45,
      onCanvasPanelPercentChange
    },
    ref
  ) => {
    const editorRef = useRef<HTMLDivElement>(null)
    const scrollContainerRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | null>(null)
    // Use refs to always have access to the latest onSave and onChange callbacks
    // inside ProseMirror's mount-once dispatchTransaction (avoids stale tabId closures)
    const onSaveRef = useRef(onSave)
    onSaveRef.current = onSave
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange

    // Ref to always have latest comment threads for serialization
    const commentThreadsRef = useRef<Map<string, CommentThread>>(new Map())

    // Ref for filePath so plugins can access the latest value
    const filePathRef = useRef(filePath)
    filePathRef.current = filePath

    // Ref for showEdits so setContent can re-apply Show Edits state
    // after EditorState.create() resets all plugin states
    const showEditsRef = useRef(showEdits)
    showEditsRef.current = showEdits

    const [slashMenuState, setSlashMenuState] = useState<SlashMenuState>({
      active: false,
      query: '',
      items: [],
      selectedIndex: 0,
      position: null
    })

    const [commentState, setCommentState] = useState<CommentPluginState>({
      threads: new Map(),
      activeCommentId: null,
      showComments: false,
      contextMenu: null
    })

    // Unified right-side Canvas sidepanel mode: 'source' | 'comments' | null
    const [sidePanelMode, setSidePanelMode] = useState<CanvasPanelMode>(null)
    const [localPanelPercent, setLocalPanelPercent] = useState(canvasPanelPercent)
    const effectivePanelPercent = onCanvasPanelPercentChange ? canvasPanelPercent : localPanelPercent
    const handlePanelPercentChange = onCanvasPanelPercentChange ?? setLocalPanelPercent

    // Raw Markdown mirror for the Source Canvas sidepanel
    const [sourceMarkdown, setSourceMarkdown] = useState(initialContent)
    const sourceMarkdownRef = useRef(initialContent)
    const sourceSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const prevActiveCommentIdRef = useRef<string | null>(null)

    // Lightbox state — set by the image-lightbox CustomEvent from ImageBlockView
    const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
    const [lightboxAlt, setLightboxAlt] = useState('')

    // Frontmatter state — extracted before markdown parsing, re-injected on serialize
    const [frontmatter, setFrontmatter] = useState<FrontmatterData | null>(null)
    const [showMetadata, setShowMetadata] = useState(false)
    const frontmatterRef = useRef<FrontmatterData | null>(null)
    // Incremented on ProseMirror transactions so EditorToolbar updates active formatting states
    const [selectionTick, setSelectionTick] = useState(0)

    // Keep threads ref in sync with plugin state and auto-open Comments canvas
    // when a new comment is created or a comment highlight is clicked
    const handleCommentStateChange = useCallback((state: CommentPluginState) => {
      setCommentState(state)
      commentThreadsRef.current = state.threads
      if (state.activeCommentId && state.activeCommentId !== prevActiveCommentIdRef.current) {
        setSidePanelMode('comments')
      }
      prevActiveCommentIdRef.current = state.activeCommentId
    }, [])

    const applyContentToView = useCallback((
      content: string,
      options?: { preserveScroll?: boolean; skipSourceUpdate?: boolean }
    ) => {
      if (!viewRef.current) return

      const prevScrollTop = options?.preserveScroll ? scrollContainerRef.current?.scrollTop ?? 0 : 0
      const prevSelectionAnchor = options?.preserveScroll ? viewRef.current.state.selection.anchor : null

      const { doc, threads, frontmatter: fm } = parseWithComments(content)
      if (!doc) return

      // Update frontmatter state for the MetadataPanel
      frontmatterRef.current = fm
      setFrontmatter(fm)

      if (!options?.skipSourceUpdate) {
        sourceMarkdownRef.current = content
        setSourceMarkdown(content)
      }

      let newState = EditorState.create({
        doc,
        plugins: viewRef.current.state.plugins
      })

      // Preserve cursor position cleanly during real-time external updates
      if (prevSelectionAnchor !== null) {
        const clampedPos = Math.max(0, Math.min(prevSelectionAnchor, doc.content.size))
        try {
          newState = newState.apply(
            newState.tr.setSelection(TextSelection.near(newState.doc.resolve(clampedPos)))
          )
        } catch {
          // Fall back to default selection if resolved position is not a valid text slot
        }
      }

      viewRef.current.updateState(newState)

      if (options?.preserveScroll && scrollContainerRef.current) {
        requestAnimationFrame(() => {
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollTop = prevScrollTop
          }
        })
      }

      // EditorState.create() resets all plugin states to initial values.
      // Re-apply showWidgets so side-by-side view survives content reloads
      // (e.g. tab switches or live disk updates).
      if (showEditsRef.current) {
        viewRef.current.dispatch(
          viewRef.current.state.tr.setMeta(progressPluginKey, {
            showWidgets: true
          } satisfies ProgressPluginMeta)
        )
      }

      // Load thread data into the comment plugin (highlights stay visible in doc)
      if (threads.size > 0) {
        commentThreadsRef.current = threads
        viewRef.current.dispatch(
          viewRef.current.state.tr.setMeta(commentPluginKey, {
            threads,
            showComments: true
          } satisfies CommentPluginMeta)
        )
      } else {
        commentThreadsRef.current = new Map()
      }

      // Notify diff / progress listeners to refresh git gutter indicators on live disk updates
      if (options?.preserveScroll && !options?.skipSourceUpdate) {
        window.dispatchEvent(new Event('file:externalUpdated'))
      }
    }, [])

    const setContent = useCallback((content: string, options?: { preserveScroll?: boolean }) => {
      if (sourceSyncTimerRef.current) {
        clearTimeout(sourceSyncTimerRef.current)
        sourceSyncTimerRef.current = null
      }
      applyContentToView(content, options)
    }, [applyContentToView])

    const getContent = useCallback(() => {
      // If the user edited raw source and saved before the debounce flushed,
      // apply and return the latest raw source immediately.
      if (sourceSyncTimerRef.current) {
        clearTimeout(sourceSyncTimerRef.current)
        sourceSyncTimerRef.current = null
        applyContentToView(sourceMarkdownRef.current, { preserveScroll: true, skipSourceUpdate: true })
        return sourceMarkdownRef.current
      }
      if (!viewRef.current) return sourceMarkdownRef.current
      return serializeWithComments(viewRef.current, commentThreadsRef.current, frontmatterRef.current)
    }, [applyContentToView])

    const handleAddComment = useCallback(() => {
      if (!viewRef.current) return
      const added = addCommentCommand(viewRef.current.state, viewRef.current.dispatch.bind(viewRef.current))
      if (added) {
        setSidePanelMode('comments')
      }
    }, [])

    const handleToggleComments = useCallback(() => {
      setSidePanelMode(prev => toggleCanvasPanelMode(prev, 'comments'))
    }, [])

    const handleToggleSource = useCallback(() => {
      setSidePanelMode(prev => {
        const next = toggleCanvasPanelMode(prev, 'source')
        if (next === 'source' && viewRef.current) {
          const serialized = serializeWithComments(viewRef.current, commentThreadsRef.current, frontmatterRef.current)
          sourceMarkdownRef.current = serialized
          setSourceMarkdown(serialized)
        }
        return next
      })
    }, [])

    const countWords = useCallback((text: string): number => {
      return text
        .trim()
        .split(/\s+/)
        .filter(word => word.length > 0).length
    }, [])

    const handleSourceCodeChange = useCallback((newMarkdown: string) => {
      sourceMarkdownRef.current = newMarkdown
      setSourceMarkdown(newMarkdown)

      if (onChange) {
        const stripped = newMarkdown.replace(/^---\n[\s\S]*?\n---\n?/, '').trim()
        onChange(newMarkdown, countWords(stripped), stripped.length)
      }

      if (sourceSyncTimerRef.current) {
        clearTimeout(sourceSyncTimerRef.current)
      }
      sourceSyncTimerRef.current = setTimeout(() => {
        sourceSyncTimerRef.current = null
        applyContentToView(newMarkdown, { preserveScroll: true, skipSourceUpdate: true })
      }, 300)
    }, [onChange, countWords, applyContentToView])

    useEffect(() => {
      return () => {
        if (sourceSyncTimerRef.current) {
          clearTimeout(sourceSyncTimerRef.current)
        }
      }
    }, [])

    const handleToggleMetadata = useCallback(() => {
      setShowMetadata(v => !v)
    }, [])

    const handleFrontmatterChange = useCallback((fields: FrontmatterField[]) => {
      const updated: FrontmatterData = { fields, rawYaml: '' }
      frontmatterRef.current = updated
      setFrontmatter(updated)

      // Trigger onChange to mark the document as dirty and refresh Source view
      if (viewRef.current && onChange) {
        const markdown = serializeWithComments(viewRef.current, commentThreadsRef.current, updated)
        sourceMarkdownRef.current = markdown
        setSourceMarkdown(markdown)
        const text = viewRef.current.state.doc.textContent
        onChange(markdown, countWords(text), text.length)
      }
    }, [onChange, countWords])

    const getOpenComments = useCallback((): OpenDocumentComment[] => {
      const view = viewRef.current
      if (!view) return []
      const threads = commentThreadsRef.current
      if (threads.size === 0) return []

      // Collect highlighted text per commentId
      const textById = new Map<string, string>()
      view.state.doc.descendants((node) => {
        if (!node.isText || !node.text) return
        for (const mark of node.marks) {
          if (mark.type === schema.marks.comment && mark.attrs.commentId) {
            const cid = String(mark.attrs.commentId)
            textById.set(cid, (textById.get(cid) || '') + node.text)
          }
        }
      })

      const results: OpenDocumentComment[] = []
      for (const [id, thread] of threads.entries()) {
        if (thread.entries.length === 0) continue
        results.push({
          id,
          highlightedText: textById.get(id) || '',
          entries: thread.entries
        })
      }
      return results
    }, [])

    useImperativeHandle(ref, () => ({
      getContent,
      setContent,
      addComment: handleAddComment,
      toggleComments: handleToggleComments,
      toggleSource: handleToggleSource,
      toggleMetadata: handleToggleMetadata,
      getOpenComments
    }))

    useEffect(() => {
      if (!editorRef.current) return

      // Parse initial content with comment extraction
      let doc
      let initialThreads = new Map<string, CommentThread>()

      if (initialContent) {
        const result = parseWithComments(initialContent)
        doc = result.doc
        initialThreads = result.threads
        // Store initial frontmatter for the MetadataPanel
        frontmatterRef.current = result.frontmatter
        setFrontmatter(result.frontmatter)
        if (result.frontmatter) setShowMetadata(true)
      } else {
        doc = schema.nodes.doc.create(null, schema.nodes.paragraph.create())
      }

      // Wrapper that calls the ref to always get latest onSave
      const handleSave = () => onSaveRef.current?.()

      const plugins = [
        buildInputRules(),
        buildKeymap(handleSave),
        history(),
        dropCursor(),
        gapCursor(),
        createSlashMenuPlugin(setSlashMenuState),
        createCommentPlugin(handleCommentStateChange),
        createImageDropPlugin({ getFilePath: () => filePathRef.current ?? null }),
        createPlaceholderPlugin(),
        createDiffHighlightPlugin(),
        createProgressPlugin()
      ]

      const state = EditorState.create({
        doc: doc || undefined,
        plugins
      })

      // Track mermaid node views for theme updates
      const mermaidNodeViews: Set<MermaidNodeView> = new Set()

      const view = new EditorView(editorRef.current, {
        state,
        dispatchTransaction(transaction: Transaction) {
          const newState = view.state.apply(transaction)
          view.updateState(newState)
          if (transaction.docChanged || transaction.selectionSet || transaction.storedMarksSet) {
            setSelectionTick(t => t + 1)
          }

          const commentMeta = transaction.getMeta(commentPluginKey) as CommentPluginMeta | undefined
          const commentMutated = Boolean(commentMeta?.addEntry || commentMeta?.resolveThread)
          const latestThreads = commentPluginKey.getState(newState)?.threads ?? commentThreadsRef.current
          commentThreadsRef.current = latestThreads

          if ((transaction.docChanged || commentMutated) && onChangeRef.current) {
            const markdown = serializeWithComments(view, latestThreads, frontmatterRef.current)
            sourceMarkdownRef.current = markdown
            setSourceMarkdown(markdown)
            const text = newState.doc.textContent
            onChangeRef.current(markdown, countWords(text), text.length)
          }
        },
        attributes: {
          class: 'prose prose-slate dark:prose-invert max-w-none'
        },
        nodeViews: {
          code_block: (node, view, getPos) => {
            const mermaidView = createMermaidNodeView(node, view, getPos)
            if (mermaidView) {
              mermaidNodeViews.add(mermaidView)
              return mermaidView
            }
            // Return undefined to use default rendering for non-mermaid code blocks
            return undefined as unknown as MermaidNodeView
          },
          image_block: (node, view, getPos) => {
            return createImageBlockNodeView(node, view, getPos, filePath ?? null)
          }
        }
      })

      viewRef.current = view

      // Load initial comment threads into the plugin
      if (initialThreads.size > 0) {
        commentThreadsRef.current = initialThreads
        view.dispatch(
          view.state.tr.setMeta(commentPluginKey, {
            threads: initialThreads,
            showComments: true
          } satisfies CommentPluginMeta)
        )
      }

      // Focus editor
      view.focus()

      // Emit initial stats
      if (onChangeRef.current) {
        const text = view.state.doc.textContent
        const markdown = serializeWithComments(view, commentThreadsRef.current, frontmatterRef.current)
        onChangeRef.current(markdown, countWords(text), text.length)
      }

      // Watch for theme changes (dark class toggle on html element)
      // to re-render mermaid diagrams with correct colors
      const themeObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.attributeName === 'class') {
            // Theme changed, re-initialize mermaid and re-render diagrams
            reinitializeMermaidForTheme()
            mermaidNodeViews.forEach((nodeView) => {
              nodeView.reRenderForTheme()
            })
          }
        }
      })

      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class']
      })

      return () => {
        themeObserver.disconnect()
        mermaidNodeViews.clear()
        view.destroy()
        viewRef.current = null
      }
    }, []) // Only run on mount

    // Listen for lightbox events dispatched by ImageBlockView
    useEffect(() => {
      const handler = (e: Event) => {
        const { src, alt } = (e as CustomEvent).detail
        setLightboxSrc(src)
        setLightboxAlt(alt || '')
      }
      window.addEventListener('image-lightbox', handler)
      return () => window.removeEventListener('image-lightbox', handler)
    }, [])

    // Load diff data when file path changes
    const loadDiffData = useCallback(async () => {
      if (!viewRef.current || !filePath) {
        // Clear diff highlights if no file
        if (viewRef.current) {
          setDiffHunks(viewRef.current, [])
        }
        return
      }

      try {
        const result = await window.electron.explorer.getFileDiff(filePath)
        if (result.success && result.hunks && viewRef.current) {
          setDiffHunks(viewRef.current, result.hunks as DiffHunk[])
        }
      } catch {
        // Silently ignore diff errors
      }
    }, [filePath])

    // Load diff data when file path changes
    useEffect(() => {
      loadDiffData()
    }, [loadDiffData])

    // Fetches the committed version of the current file from git and updates
    // the edits plugin.  Called on file open and after git commits.
    const refreshCommittedDoc = useCallback(() => {
      const fp = filePathRef.current
      if (!viewRef.current || !fp) return

      window.electron.git.showFile(fp).then((result: { success: boolean; content?: string | null }) => {
        if (!viewRef.current) return

        let committedDoc: ReturnType<typeof markdownParser.parse> | null = null
        if (result.success && result.content != null) {
          committedDoc = parseWithComments(result.content).doc
        }

        viewRef.current.dispatch(
          viewRef.current.state.tr.setMeta(progressPluginKey, {
            committedDoc
          } satisfies ProgressPluginMeta)
        )
      })
    }, [])

    // Fetch committed doc when file path changes (for always-on gutter lines).
    useEffect(() => {
      if (!viewRef.current) return

      if (filePath) {
        refreshCommittedDoc()
      } else {
        // No file path — clear committed doc and all gutter decorations
        viewRef.current.dispatch(
          viewRef.current.state.tr.setMeta(progressPluginKey, {
            committedDoc: null
          } satisfies ProgressPluginMeta)
        )
      }
    }, [filePath, refreshCommittedDoc])

    // Re-fetch committed doc and diff hunks after a git commit or live external disk update
    useEffect(() => {
      const handleRefresh = () => {
        refreshCommittedDoc()
        loadDiffData()
      }
      window.addEventListener('git:committed', handleRefresh)
      window.addEventListener('file:externalUpdated', handleRefresh)
      return () => {
        window.removeEventListener('git:committed', handleRefresh)
        window.removeEventListener('file:externalUpdated', handleRefresh)
      }
    }, [refreshCommittedDoc, loadDiffData])

    // Toggle side-by-side widgets and CSS Grid layout when showEdits changes.
    // This only controls the widget layer; gutter lines are handled above.
    useEffect(() => {
      const view = viewRef.current
      if (!view) return

      if (showEdits) {
        view.dom.classList.add('progress-active')
        view.dispatch(
          view.state.tr.setMeta(progressPluginKey, {
            showWidgets: true
          } satisfies ProgressPluginMeta)
        )
      } else {
        view.dom.classList.remove('progress-active')
        view.dispatch(
          view.state.tr.setMeta(progressPluginKey, {
            showWidgets: false
          } satisfies ProgressPluginMeta)
        )
      }
    }, [showEdits])

    // Handle slash menu item selection
    const handleSlashMenuSelect = useCallback((item: { action: (view: EditorView) => void }) => {
      if (!viewRef.current) return

      const view = viewRef.current

      // Delete the slash and query
      const { $from } = view.state.selection
      const textBefore = $from.parent.textContent.slice(0, $from.parentOffset)
      const slashIndex = textBefore.lastIndexOf('/')
      const from = $from.pos - (textBefore.length - slashIndex)
      const tr = view.state.tr.delete(from, $from.pos)
      view.dispatch(tr.setMeta(slashMenuPluginKey, { active: false, query: '', selectedIndex: 0, position: null }))

      item.action(view)
    }, [])

    // Close context menu
    const handleCloseContextMenu = useCallback(() => {
      if (!viewRef.current) return
      viewRef.current.dispatch(
        viewRef.current.state.tr.setMeta(commentPluginKey, {
          contextMenu: null
        } satisfies CommentPluginMeta)
      )
    }, [])

    const handleSendSelectionToCollaborator = useCallback(() => {
      const view = viewRef.current
      if (!view) return
      const { from, to, empty } = view.state.selection
      if (empty) return
      const selectedText = view.state.doc.textBetween(from, to, '\n')
      if (!selectedText.trim()) return
      sendSelectionToCollaborator({
        highlightedText: selectedText,
        filePath: filePathRef.current
      })
    }, [])

    // Build context menu items
    const contextMenuItems: ContextMenuItem[] = [
      {
        id: 'addComment',
        label: 'Add Comment',
        shortcut: 'Ctrl+Alt+M',
        action: () => {
          handleAddComment()
          handleCloseContextMenu()
        }
      },
      {
        id: 'sendToCollaborator',
        label: 'Send to Collaborator',
        shortcut: 'Ctrl+Shift+L',
        action: () => {
          handleSendSelectionToCollaborator()
          handleCloseContextMenu()
        }
      }
    ]

    const panelTitle =
      sidePanelMode === 'source'
        ? 'Markdown Source'
        : sidePanelMode === 'comments'
          ? `Comments${commentState.threads.size > 0 ? ` (${commentState.threads.size})` : ''}`
          : undefined

    const panelIcon =
      sidePanelMode === 'source'
        ? <Code2 className="w-3.5 h-3.5 flex-shrink-0" />
        : sidePanelMode === 'comments'
          ? <MessageSquare className="w-3.5 h-3.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
          : undefined

    const panelContent =
      sidePanelMode === 'source' ? (
        <CodeEditor
          content={sourceMarkdown}
          filePath={filePath || 'untitled.md'}
          onChange={handleSourceCodeChange}
          onSave={onSave || (() => {})}
        />
      ) : sidePanelMode === 'comments' ? (
        <CommentMargin
          view={viewRef.current}
          commentState={commentState}
          author={commentAuthor}
          filePath={filePath}
        />
      ) : null

    return (
      <div className="relative h-full flex flex-col bg-background">
        {/* Slim markdown formatting toolbar */}
        <EditorToolbar
          view={viewRef.current}
          selectionTick={selectionTick}
          hasMetadata={(frontmatter?.fields.length ?? 0) > 0}
          showMetadata={showMetadata}
          onToggleMetadata={handleToggleMetadata}
          commentCount={commentState.threads.size}
          sidePanelMode={sidePanelMode}
          onToggleSource={handleToggleSource}
          onToggleComments={handleToggleComments}
          onAddComment={handleAddComment}
        />

        {/* Frontmatter metadata panel — collapsible drawer below the toolbar */}
        <MetadataPanel
          fields={frontmatter?.fields ?? []}
          onChange={handleFrontmatterChange}
          isOpen={showMetadata}
          onToggle={handleToggleMetadata}
          hideToggleButton
        />

        {/* Rendered Markdown canvas + unified resizable sidepanel (Source or Comments) */}
        <CanvasSplitLayout
          panelOpen={sidePanelMode !== null}
          panelTitle={panelTitle}
          panelIcon={panelIcon}
          panelContent={panelContent}
          panelPercent={effectivePanelPercent}
          onPanelPercentChange={handlePanelPercentChange}
          onClosePanel={() => setSidePanelMode(null)}
          resizeTitle={
            sidePanelMode === 'source'
              ? 'Drag to resize Markdown source panel'
              : 'Drag to resize Comments panel'
          }
        >
          <div
            ref={scrollContainerRef}
            className="h-full overflow-auto thin-scrollbar"
          >
            <div
              ref={editorRef}
              className={cn(
                'min-h-full transition-[max-width] duration-200',
                showEdits
                  ? 'max-w-none px-4 sm:px-6 py-4'
                  : 'max-w-[780px] mx-auto px-4 sm:px-8 py-6'
              )}
            />
          </div>
          <SlashMenu
            state={slashMenuState}
            onSelect={handleSlashMenuSelect}
          />
          {/* Right-click context menu */}
          {commentState.contextMenu && (
            <ContextMenu
              items={contextMenuItems}
              position={commentState.contextMenu}
              onClose={handleCloseContextMenu}
            />
          )}
          {/* Image lightbox */}
          {lightboxSrc && (
            <Lightbox
              src={lightboxSrc}
              alt={lightboxAlt}
              onClose={() => setLightboxSrc(null)}
            />
          )}
        </CanvasSplitLayout>
      </div>
    )
  }
)

ProseMirrorEditor.displayName = 'ProseMirrorEditor'
