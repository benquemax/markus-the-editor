/**
 * HTML Editor Component
 *
 * Renders the HTML document preview by default inside a sandboxed iframe.
 * Toggling the `Source` switch opens the unified resizable Canvas sidepanel
 * showing raw HTML markup in Monaco with live preview updates.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Code2, Globe } from 'lucide-react'
import { MonacoWrapper } from './MonacoWrapper'
import { CanvasSplitLayout } from '../CanvasSplitLayout'
import { ToolbarSwitchButton } from '../DocumentToolbarSwitch'
import { useCompactToolbar } from '../../lib/useCompactToolbar'

export interface HtmlEditorHandle {
  toggleSource: () => void
}

interface HtmlEditorProps {
  content: string
  filePath?: string | null
  onChange: (content: string) => void
  onSave: () => void
  canvasPanelPercent?: number
  onCanvasPanelPercentChange?: (percent: number) => void
}

const COMPACT_THRESHOLD_PX = 360

export const HtmlEditor = forwardRef<HtmlEditorHandle, HtmlEditorProps>(function HtmlEditor(
  {
    content,
    filePath,
    onChange,
    onSave,
    canvasPanelPercent = 45,
    onCanvasPanelPercentChange
  },
  ref
) {
  const [showSource, setShowSource] = useState(false)
  const [localPanelPercent, setLocalPanelPercent] = useState(canvasPanelPercent)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const isCompact = useCompactToolbar(toolbarRef, COMPACT_THRESHOLD_PX)

  const effectivePanelPercent = onCanvasPanelPercentChange ? canvasPanelPercent : localPanelPercent
  const handlePanelPercentChange = onCanvasPanelPercentChange ?? setLocalPanelPercent

  const handleToggleSource = useCallback(() => {
    setShowSource(v => !v)
  }, [])

  useImperativeHandle(ref, () => ({
    toggleSource: handleToggleSource
  }), [handleToggleSource])

  const handleEditorChange = useCallback((value: string) => {
    onChange(value)
  }, [onChange])

  // Generate a Blob URL for the sandboxed iframe preview and revoke it on cleanup
  const previewUrl = useMemo(() => {
    let htmlContent = content
    if (!content.toLowerCase().includes('<!doctype') && !content.toLowerCase().includes('<html')) {
      htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      padding: 1rem;
      margin: 0;
      line-height: 1.5;
    }
  </style>
</head>
<body>
${content}
</body>
</html>`
    }

    const blob = new Blob([htmlContent], { type: 'text/html' })
    return URL.createObjectURL(blob)
  }, [content])

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const fileName = filePath ? filePath.split('/').pop() : 'HTML Preview'

  return (
    <div className="h-full flex flex-col bg-background">
      {/* Slim document toolbar matching Markdown & Image viewers */}
      <div
        ref={toolbarRef}
        data-compact-switches={isCompact ? 'true' : 'false'}
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border/70 bg-background/80 backdrop-blur-sm flex-shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0 text-xs text-muted-foreground">
          <Globe className="w-3.5 h-3.5 text-orange-500 dark:text-orange-400 flex-shrink-0" />
          <span className="truncate font-medium text-foreground">{fileName}</span>
          <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground flex-shrink-0">
            Rendered
          </span>
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          <ToolbarSwitchButton
            icon={<Code2 className="w-3.5 h-3.5" />}
            label="Source"
            active={showSource}
            compact={isCompact}
            onClick={handleToggleSource}
            title={showSource ? 'Close HTML Source (Ctrl+\\)' : 'Show HTML Source (Ctrl+\\)'}
            dataTestId="toolbar-switch-source"
          />
        </div>
      </div>

      {/* Rendered HTML preview by default; raw HTML markup in resizable Canvas sidepanel */}
      <CanvasSplitLayout
        panelOpen={showSource}
        panelTitle="HTML Source"
        panelIcon={<Code2 className="w-3.5 h-3.5 flex-shrink-0" />}
        panelContent={
          <MonacoWrapper
            value={content}
            language="html"
            onChange={handleEditorChange}
            onSave={onSave}
          />
        }
        panelPercent={effectivePanelPercent}
        onPanelPercentChange={handlePanelPercentChange}
        onClosePanel={() => setShowSource(false)}
        resizeTitle="Drag to resize HTML source panel"
      >
        <div className="h-full w-full bg-white">
          <iframe
            src={previewUrl}
            title="HTML Preview"
            className="w-full h-full border-0"
            sandbox="allow-scripts allow-same-origin"
          />
        </div>
      </CanvasSplitLayout>
    </div>
  )
})

HtmlEditor.displayName = 'HtmlEditor'
