/**
 * Editable Git Diff Viewer Component
 *
 * Displays a live, editable Monaco DiffEditor comparing the committed `HEAD`
 * version of a file (left / original, read-only) against the current working
 * copy (right / modified, directly editable) — for both local and remote SSH
 * repositories.
 *
 * Stability guarantees:
 * - Uses `keepCurrentOriginalModel` / `keepCurrentModifiedModel` and explicitly
 *   detaches models (`setModel(null)`) before disposal on unmount so Monaco 0.55+
 *   never throws `TextModel got disposed before DiffEditorWidget model got reset`.
 * - Avoids controlled `modified` prop fighting by passing an initial snapshot
 *   and syncing only genuine external updates (`content !== lastEmittedContentRef`)
 *   via `executeEdits`, preserving cursor selection and scroll position.
 * - Exposes `DiffViewerHandle.getContent()` via `forwardRef` so `Ctrl+S` always
 *   saves the exact latest buffer text (including empty strings).
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import { DiffEditor, DiffOnMount } from '@monaco-editor/react'
import type { editor } from 'monaco-editor'
import {
  GitCompareArrows,
  Columns2,
  AlignJustify,
  RefreshCw,
  RotateCcw,
  X,
  Loader2,
  Server,
  AlertCircle
} from 'lucide-react'
import { useDarkMode } from '../../lib/useDarkMode'
import { getLanguageFromPath } from '../../lib/monacoLanguage'
import { parseRemoteUri } from '../../lib/remotePath'
import { cn } from '../../lib/utils'

export interface DiffViewerHandle {
  getContent: () => string
}

interface DiffViewerProps {
  filePath: string | null
  content: string
  onChange: (content: string) => void
  onSave: () => void
  onCloseDiff?: () => void
}

export const DiffViewer = forwardRef<DiffViewerHandle, DiffViewerProps>(function DiffViewer(
  {
    filePath,
    content,
    onChange,
    onSave,
    onCloseDiff
  },
  ref
) {
  const isDarkMode = useDarkMode()
  const [originalContent, setOriginalContent] = useState<string>('')
  const [isNewFile, setIsNewFile] = useState(false)
  const [isLoadingHead, setIsLoadingHead] = useState(true)
  const [headError, setHeadError] = useState<string | null>(null)
  const [sideBySide, setSideBySide] = useState(true)

  // Capture initial modified text once per mounted (keyed) tab so `@monaco-editor/react`
  // never fights user keystrokes via its internal `useEffect([modified])`.
  const initialModifiedRef = useRef(content)
  const lastEmittedContentRef = useRef(content)
  const diffEditorRef = useRef<editor.IStandaloneDiffEditor | null>(null)
  const changeDisposableRef = useRef<{ dispose: () => void } | null>(null)
  const isApplyingExternalRef = useRef(false)
  const headRequestIdRef = useRef(0)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    onSaveRef.current = onSave
  }, [onSave])

  useImperativeHandle(ref, () => ({
    getContent: () => {
      const modifiedEditor = diffEditorRef.current?.getModifiedEditor()
      return modifiedEditor ? modifiedEditor.getValue() : lastEmittedContentRef.current
    }
  }), [])

  const loadHeadVersion = useCallback(async () => {
    const reqId = ++headRequestIdRef.current
    if (!filePath) {
      setOriginalContent('')
      setIsNewFile(true)
      setHeadError(null)
      setIsLoadingHead(false)
      return
    }

    setIsLoadingHead(true)
    setHeadError(null)
    try {
      const result = await window.electron.git.showFile(filePath)
      if (reqId !== headRequestIdRef.current) return

      if (!result.success) {
        setOriginalContent('')
        setIsNewFile(false)
        setHeadError(result.error || 'Could not load HEAD version')
      } else if (result.content === null || result.content === undefined) {
        setOriginalContent('')
        setIsNewFile(true)
      } else {
        setOriginalContent(result.content)
        setIsNewFile(false)
      }
    } catch (err) {
      if (reqId !== headRequestIdRef.current) return
      setOriginalContent('')
      setIsNewFile(false)
      setHeadError(String(err))
    } finally {
      if (reqId === headRequestIdRef.current) {
        setIsLoadingHead(false)
      }
    }
  }, [filePath])

  useEffect(() => {
    void loadHeadVersion()
  }, [loadHeadVersion])

  // Refresh HEAD automatically after a commit
  useEffect(() => {
    const handleCommit = () => {
      void loadHeadVersion()
    }
    window.addEventListener('git:committed', handleCommit)
    return () => window.removeEventListener('git:committed', handleCommit)
  }, [loadHeadVersion])

  // Safely detach Monaco models before disposal on unmount to prevent Monaco 0.55+ throw
  useEffect(() => {
    return () => {
      changeDisposableRef.current?.dispose()
      changeDisposableRef.current = null
      const diffEditor = diffEditorRef.current
      diffEditorRef.current = null
      if (diffEditor) {
        try {
          const models = diffEditor.getModel()
          diffEditor.setModel(null)
          models?.original?.dispose()
          models?.modified?.dispose()
        } catch {
          // Ignore if already disposed
        }
      }
    }
  }, [])

  const handleDiffMount: DiffOnMount = useCallback((diffEditor, monaco) => {
    diffEditorRef.current = diffEditor
    const modifiedEditor = diffEditor.getModifiedEditor()

    changeDisposableRef.current?.dispose()
    changeDisposableRef.current = modifiedEditor.onDidChangeModelContent(() => {
      if (isApplyingExternalRef.current) return
      const nextVal = modifiedEditor.getValue()
      lastEmittedContentRef.current = nextVal
      onChangeRef.current(nextVal)
    })

    modifiedEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current()
    })
  }, [])

  // Sync ONLY genuine external updates (e.g. remote agent disk write or Load Disk Version)
  // into the modified pane without clobbering user typing or cursor position.
  useEffect(() => {
    if (content === lastEmittedContentRef.current) return
    lastEmittedContentRef.current = content

    const modifiedEditor = diffEditorRef.current?.getModifiedEditor()
    const model = modifiedEditor?.getModel()
    if (!modifiedEditor || !model) return
    if (model.getValue() === content) return

    const selection = modifiedEditor.getSelection()
    const scrollTop = modifiedEditor.getScrollTop()
    isApplyingExternalRef.current = true
    try {
      model.pushEditOperations(
        [],
        [{ range: model.getFullModelRange(), text: content }],
        () => null
      )
      if (selection) modifiedEditor.setSelection(selection)
      modifiedEditor.setScrollTop(scrollTop)
    } finally {
      isApplyingExternalRef.current = false
    }
  }, [content])

  const handleRevertToHead = useCallback(async () => {
    if (isNewFile || headError) return
    const res = await window.electron.dialog.showMessage({
      type: 'question',
      title: 'Revert to HEAD',
      message: `Discard current changes and revert "${filePath?.split('/').pop() || 'this file'}" to HEAD?`,
      buttons: ['Revert', 'Cancel']
    })
    if (res.response !== 0) return

    const modifiedEditor = diffEditorRef.current?.getModifiedEditor()
    const model = modifiedEditor?.getModel()
    lastEmittedContentRef.current = originalContent
    if (model) {
      isApplyingExternalRef.current = true
      try {
        model.pushEditOperations(
          [],
          [{ range: model.getFullModelRange(), text: originalContent }],
          () => null
        )
      } finally {
        isApplyingExternalRef.current = false
      }
    }
    onChangeRef.current(originalContent)
  }, [filePath, isNewFile, headError, originalContent])

  const diffOptions = useMemo(
    () => ({
      renderSideBySide: sideBySide,
      originalEditable: false,
      readOnly: false,
      minimap: { enabled: false },
      fontSize: 13,
      lineNumbers: 'on' as const,
      wordWrap: 'on' as const,
      automaticLayout: true,
      scrollBeyondLastLine: false,
      ignoreTrimWhitespace: false,
      renderIndicators: true,
      diffWordWrap: 'on' as const
    }),
    [sideBySide]
  )

  const language = getLanguageFromPath(filePath)
  const remote = parseRemoteUri(filePath)
  const displayName = remote ? remote.remotePath : (filePath?.split('/').pop() || 'Untitled')
  const hasDifferences = originalContent !== content

  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      {/* Slim Diff Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/80 bg-muted/30 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <GitCompareArrows className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
          <span className="text-xs font-medium text-foreground truncate" title={filePath || undefined}>
            {displayName}
          </span>
          {remote && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/12 text-blue-600 dark:text-blue-300 text-[10px] font-mono flex-shrink-0">
              <Server className="w-2.5 h-2.5" />
              {remote.hostLabel}
            </span>
          )}
          {isLoadingHead ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground flex-shrink-0">
              <Loader2 className="w-3 h-3 animate-spin" />
              Loading HEAD...
            </span>
          ) : headError ? (
            <span
              className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-destructive/12 text-destructive font-medium truncate max-w-[260px]"
              title={headError}
            >
              <AlertCircle className="w-3 h-3 flex-shrink-0" />
              <span className="truncate">{headError}</span>
            </span>
          ) : isNewFile ? (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-medium flex-shrink-0">
              New file (not in HEAD)
            </span>
          ) : !hasDifferences ? (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-medium flex-shrink-0">
              Matches HEAD
            </span>
          ) : (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium flex-shrink-0">
              HEAD ↔ Working Copy (editable)
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          <div className="inline-flex items-center p-0.5 rounded-md bg-muted/80 border border-border/60">
            <button
              type="button"
              onClick={() => setSideBySide(true)}
              className={cn(
                'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded transition-colors',
                sideBySide
                  ? 'bg-background text-foreground shadow-sm font-medium'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              title="Side-by-side diff"
            >
              <Columns2 className="w-3 h-3" />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={() => setSideBySide(false)}
              className={cn(
                'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded transition-colors',
                !sideBySide
                  ? 'bg-background text-foreground shadow-sm font-medium'
                  : 'text-muted-foreground hover:text-foreground'
              )}
              title="Inline diff"
            >
              <AlignJustify className="w-3 h-3" />
              <span>Inline</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadHeadVersion()}
            className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            title="Refresh HEAD baseline"
            aria-label="Refresh HEAD baseline"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          {!isNewFile && !headError && hasDifferences && (
            <button
              type="button"
              onClick={() => void handleRevertToHead()}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
              title="Revert working copy to HEAD"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Revert</span>
            </button>
          )}

          {onCloseDiff && (
            <button
              type="button"
              onClick={onCloseDiff}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-border/80 bg-background hover:bg-accent text-foreground transition-colors"
              title="Close Diff view and return to editor"
            >
              <X className="w-3 h-3" />
              <span>Exit Diff</span>
            </button>
          )}
        </div>
      </div>

      {/* Editable Monaco DiffEditor */}
      <div className="flex-1 min-h-0">
        <DiffEditor
          height="100%"
          language={language}
          original={originalContent}
          modified={initialModifiedRef.current}
          keepCurrentOriginalModel
          keepCurrentModifiedModel
          theme={isDarkMode ? 'vs-dark' : 'light'}
          onMount={handleDiffMount}
          options={diffOptions}
        />
      </div>
    </div>
  )
})
