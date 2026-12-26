/**
 * FileViewer Router Component
 *
 * Routes to the appropriate viewer/editor based on file type and exposes a
 * unified imperative handle (`FileViewerHandle`) for content retrieval,
 * comments, metadata drawer toggles, and canvas source-panel toggles.
 */

import { forwardRef, useImperativeHandle, useRef } from 'react'
import { ProseMirrorEditor, ProseMirrorEditorHandle, OpenDocumentComment } from '../../editor/ProseMirrorEditor'
import { ImageViewer, ImageViewerHandle } from './ImageViewer'
import { VideoPlayer } from './VideoPlayer'
import { JsonEditor } from './JsonEditor'
import { HtmlEditor, HtmlEditorHandle } from './HtmlEditor'
import { CodeEditor, CodeEditorHandle } from './CodeEditor'
import { DiffViewer, DiffViewerHandle } from './DiffViewer'
import { Tab } from '../TabBar'
import { FileQuestion } from 'lucide-react'

interface FileViewerProps {
  tab: Tab
  onContentChange: (content: string, wordCount: number, charCount: number) => void
  onBinaryChange?: (binaryData: string) => void
  onSave: () => void
  commentAuthor?: string
  showEdits?: boolean
  diffMode?: boolean
  onCloseDiffMode?: () => void
  canvasPanelPercent?: number
  onCanvasPanelPercentChange?: (percent: number) => void
}

export interface FileViewerHandle {
  setContent: (content: string, options?: { preserveScroll?: boolean }) => void
  getContent: () => string
  addComment: () => void
  toggleComments: () => void
  toggleSource: () => void
  toggleMetadata: () => void
  getOpenComments: () => OpenDocumentComment[]
}

/**
 * Unsupported File Viewer
 * Shown when a file type is not recognized.
 */
function UnsupportedViewer({ filePath }: { filePath: string | null }) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-muted-foreground p-8">
      <FileQuestion className="w-16 h-16 mb-4 opacity-50" />
      <h2 className="text-lg font-medium mb-2">Unsupported File Type</h2>
      <p className="text-sm text-center max-w-md">
        {filePath
          ? `Cannot display file: ${filePath.split('/').pop()}`
          : 'This file type is not supported for viewing or editing.'}
      </p>
    </div>
  )
}

export const FileViewer = forwardRef<FileViewerHandle, FileViewerProps>(
  function FileViewer(
    {
      tab,
      onContentChange,
      onBinaryChange,
      onSave,
      commentAuthor,
      showEdits,
      diffMode = false,
      onCloseDiffMode,
      canvasPanelPercent,
      onCanvasPanelPercentChange
    },
    ref
  ) {
    const proseMirrorRef = useRef<ProseMirrorEditorHandle>(null)
    const htmlEditorRef = useRef<HtmlEditorHandle>(null)
    const imageViewerRef = useRef<ImageViewerHandle>(null)
    const codeEditorRef = useRef<CodeEditorHandle>(null)
    const diffViewerRef = useRef<DiffViewerHandle>(null)

    useImperativeHandle(ref, () => ({
      setContent: (content: string, options?: { preserveScroll?: boolean }) => {
        if (proseMirrorRef.current) {
          proseMirrorRef.current.setContent(content, options)
        }
      },
      getContent: () => {
        if (diffViewerRef.current) {
          return diffViewerRef.current.getContent()
        }
        if (proseMirrorRef.current) {
          return proseMirrorRef.current.getContent()
        }
        if (codeEditorRef.current) {
          return codeEditorRef.current.getContent()
        }
        return tab.content
      },
      addComment: () => {
        proseMirrorRef.current?.addComment()
      },
      toggleComments: () => {
        proseMirrorRef.current?.toggleComments()
      },
      toggleSource: () => {
        if (proseMirrorRef.current) {
          proseMirrorRef.current.toggleSource()
        } else if (htmlEditorRef.current) {
          htmlEditorRef.current.toggleSource()
        }
      },
      toggleMetadata: () => {
        if (proseMirrorRef.current) {
          proseMirrorRef.current.toggleMetadata()
        } else if (imageViewerRef.current) {
          imageViewerRef.current.toggleMetadata()
        }
      },
      getOpenComments: () => {
        return proseMirrorRef.current?.getOpenComments() ?? []
      }
    }), [tab.content])

    // Handle content changes for non-markdown editors and DiffViewer
    const handleTextContentChange = (content: string) => {
      if (tab.fileType === 'markdown') {
        const stripped = content.replace(/^---\n[\s\S]*?\n---\n?/, '').trim()
        const words = stripped ? stripped.split(/\s+/).filter(Boolean).length : 0
        onContentChange(content, words, stripped.length)
      } else {
        onContentChange(content, 0, 0)
      }
    }

    // Editable HEAD ↔ Working Copy diff view for any text-based file (keyed per tab for isolated undo stacks)
    if (diffMode && tab.fileType !== 'image' && tab.fileType !== 'video') {
      return (
        <DiffViewer
          key={tab.id}
          ref={diffViewerRef}
          filePath={tab.filePath}
          content={tab.content}
          onChange={handleTextContentChange}
          onSave={onSave}
          onCloseDiff={onCloseDiffMode}
        />
      )
    }

    switch (tab.fileType) {
      case 'markdown':
        return (
          <ProseMirrorEditor
            ref={proseMirrorRef}
            initialContent={tab.content}
            filePath={tab.filePath}
            onChange={onContentChange}
            onSave={onSave}
            commentAuthor={commentAuthor}
            showEdits={showEdits}
            canvasPanelPercent={canvasPanelPercent}
            onCanvasPanelPercentChange={onCanvasPanelPercentChange}
          />
        )

      case 'image':
        if (!tab.binaryData) {
          return <UnsupportedViewer filePath={tab.filePath} />
        }
        return (
          <ImageViewer
            ref={imageViewerRef}
            data={tab.binaryData}
            filePath={tab.filePath || ''}
            isDirty={tab.isDirty}
            onBinaryChange={onBinaryChange}
            onSave={onSave}
          />
        )

      case 'video':
        if (!tab.binaryData) {
          return <UnsupportedViewer filePath={tab.filePath} />
        }
        return (
          <VideoPlayer
            data={tab.binaryData}
            filePath={tab.filePath || ''}
          />
        )

      case 'json':
        return (
          <JsonEditor
            content={tab.content}
            onChange={handleTextContentChange}
            onSave={onSave}
          />
        )

      case 'html':
        return (
          <HtmlEditor
            ref={htmlEditorRef}
            content={tab.content}
            filePath={tab.filePath}
            onChange={handleTextContentChange}
            onSave={onSave}
            canvasPanelPercent={canvasPanelPercent}
            onCanvasPanelPercentChange={onCanvasPanelPercentChange}
          />
        )

      default:
        return (
          <CodeEditor
            ref={codeEditorRef}
            content={tab.content}
            filePath={tab.filePath}
            onChange={handleTextContentChange}
            onSave={onSave}
          />
        )
    }
  }
)
