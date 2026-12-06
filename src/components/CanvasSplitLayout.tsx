/**
 * CanvasSplitLayout Component
 *
 * Shared resizable split container used by rendered document viewers (Markdown
 * and HTML) to host a toggleable right-side "canvas" sidepanel for raw markup
 * (`Source`) or margin discussions (`Comments`).
 *
 * Keeps panel resizing, header chrome, and toggle/switch semantics consistent
 * across all document types.
 */

import { ReactNode, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { cn } from '../lib/utils'

interface CanvasSplitLayoutProps {
  /** Primary rendered document view (always visible on the left) */
  children: ReactNode
  /** Whether the right-side canvas panel is currently open */
  panelOpen: boolean
  /** Header title for the active canvas panel (e.g. "Markdown Source", "HTML Source", "Comments") */
  panelTitle?: string
  /** Optional header icon rendered next to the panel title */
  panelIcon?: ReactNode
  /** Optional action controls placed in the panel header before the close button */
  panelHeaderActions?: ReactNode
  /** Content rendered inside the right-side canvas panel */
  panelContent?: ReactNode
  /** Width of the right-side canvas panel as a percentage (20–75) */
  panelPercent: number
  /** Called as the user drags the resize divider */
  onPanelPercentChange: (nextPercent: number) => void
  /** Called when the user clicks the panel close button */
  onClosePanel?: () => void
  /** Accessible label / tooltip for the resize handle */
  resizeTitle?: string
}

const MIN_PANEL_PERCENT = 20
const MAX_PANEL_PERCENT = 75

export function CanvasSplitLayout({
  children,
  panelOpen,
  panelTitle,
  panelIcon,
  panelHeaderActions,
  panelContent,
  panelPercent,
  onPanelPercentChange,
  onClosePanel,
  resizeTitle = 'Drag to resize side panel'
}: CanvasSplitLayoutProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [isResizing, setIsResizing] = useState(false)

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault()
    const container = containerRef.current
    if (!container) return

    setIsResizing(true)
    const rect = container.getBoundingClientRect()

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const fromRight = rect.right - moveEvent.clientX
      const rawPercent = (fromRight / Math.max(1, rect.width)) * 100
      const clamped = Math.max(MIN_PANEL_PERCENT, Math.min(MAX_PANEL_PERCENT, Math.round(rawPercent * 10) / 10))
      onPanelPercentChange(clamped)
    }

    const handleMouseUp = () => {
      setIsResizing(false)
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }

  return (
    <div ref={containerRef} className="relative flex-1 flex min-h-0 overflow-hidden">
      {/* Primary rendered document area */}
      <div className="relative flex-1 min-w-0 h-full overflow-hidden flex flex-col">
        {children}
      </div>

      {/* Resizable right-side Canvas panel (Source or Comments) */}
      {panelOpen && panelContent && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={resizeTitle}
            title={resizeTitle}
            onMouseDown={handleResizeStart}
            className={cn(
              'w-1 cursor-col-resize hover:bg-primary/40 active:bg-primary transition-colors flex-shrink-0 bg-border/70',
              isResizing && 'bg-primary'
            )}
          />
          <aside
            data-canvas-panel="true"
            className="flex flex-col flex-shrink-0 overflow-hidden bg-background min-w-[220px]"
            style={{ width: `${panelPercent}%` }}
          >
            {panelTitle && (
              <div className="h-8 px-3 flex items-center justify-between gap-2 border-b border-border/70 bg-muted/30 flex-shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {panelIcon}
                  <span className="truncate">{panelTitle}</span>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {panelHeaderActions}
                  {onClosePanel && (
                    <button
                      type="button"
                      onClick={onClosePanel}
                      className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/80 transition-colors"
                      title={`Close ${panelTitle}`}
                      aria-label={`Close ${panelTitle}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
              {panelContent}
            </div>
          </aside>
        </>
      )}
    </div>
  )
}
