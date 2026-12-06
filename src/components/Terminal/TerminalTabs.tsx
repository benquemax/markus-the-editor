/**
 * Simple tab bar for terminal sessions.
 *
 * Shows tab titles, a close button per tab, a + button to create new
 * terminals, and a right-aligned hide/close button (X) so the dropdown
 * Quake terminal can always be dismissed even though it overlays the top bar.
 */

import { X, Plus } from 'lucide-react'
import { cn } from '../../lib/utils'

export interface TerminalTab {
  id: string
  title: string
}

interface TerminalTabsProps {
  tabs: TerminalTab[]
  activeTabId: string | null
  onTabClick: (id: string) => void
  onTabClose: (id: string) => void
  onNewTab: () => void
  /** Hides the dropdown Quake terminal panel without killing active PTY sessions */
  onHidePanel?: () => void
}

export function TerminalTabs({
  tabs,
  activeTabId,
  onTabClick,
  onTabClose,
  onNewTab,
  onHidePanel
}: TerminalTabsProps) {
  return (
    <div className="flex items-center justify-between h-8 border-b border-border/50 px-1.5 gap-2 flex-shrink-0">
      <div className="flex items-center gap-0.5 min-w-0 overflow-x-auto thin-scrollbar">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={cn(
              "flex items-center gap-1 px-2 py-1 text-xs rounded-sm transition-colors flex-shrink-0",
              "hover:bg-neutral-800",
              tab.id === activeTabId
                ? "bg-neutral-800 text-neutral-100"
                : "text-neutral-400"
            )}
            onClick={() => onTabClick(tab.id)}
          >
            <span className="truncate max-w-[110px]">{tab.title}</span>
            {tabs.length > 1 && (
              <span
                className="hover:bg-neutral-700 rounded-sm p-0.5"
                title="Close terminal tab"
                onClick={(e) => {
                  e.stopPropagation()
                  onTabClose(tab.id)
                }}
              >
                <X className="w-3 h-3" />
              </span>
            )}
          </button>
        ))}
        <button
          type="button"
          className="p-1 text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 rounded-sm transition-colors flex-shrink-0"
          onClick={onNewTab}
          title="New terminal"
          aria-label="New terminal"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {onHidePanel && (
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className="hidden sm:inline text-[10px] font-mono text-neutral-500">
            Ctrl+Shift+T
          </span>
          <button
            type="button"
            onClick={onHidePanel}
            className="flex items-center justify-center w-6 h-6 rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
            title="Hide Terminal (Ctrl+Shift+T)"
            aria-label="Hide Terminal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  )
}
