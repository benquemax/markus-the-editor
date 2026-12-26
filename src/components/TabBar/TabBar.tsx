/**
 * TabBar Component
 *
 * Unified top navigation bar combining:
 * - Workspace sidebar toggle and compact application menu (essential for web mode
 *   where there is no native OS menu bar, and convenient on desktop)
 * - Open file tabs with file-type icons, dirty indicators, and quick close
 * - Right-aligned utility controls (Save, Split View, Theme, Terminal, Command Palette, Settings)
 */

import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  X, Plus, FileText, Image, Film, Braces, Code, File,
  PanelLeft, PanelLeftClose, PanelTop, PanelTopClose,
  Code2, Sun, Moon, Monitor, Terminal, Settings, Search,
  Save, Menu, FolderOpen, FilePlus2, Download, Upload, Globe,
  MessageSquare, Tag, Sparkles, GitCompareArrows, Server
} from 'lucide-react'
import { cn } from '../../lib/utils'
import { FileType } from '../../lib/fileTypes'
import { parseRemoteUri } from '../../lib/remotePath'
import type { Tab } from './tabUtils'

export type ThemeMode = 'light' | 'dark' | 'system'

interface TabBarProps {
  tabs: Tab[]
  activeTabId: string | null
  onTabClick: (tabId: string) => void
  onTabClose: (tabId: string) => void
  onNewTab?: () => void
  showWorkspace?: boolean
  onToggleWorkspace?: () => void
  isVertical?: boolean
  // Quick actions & menu callbacks
  isDirty?: boolean
  isMarkdownTab?: boolean
  canToggleSource?: boolean
  canToggleMetadata?: boolean
  onToggleSource?: () => void
  theme?: ThemeMode
  onThemeChange?: (theme: ThemeMode) => void
  onSave?: () => void
  onSaveAs?: () => void
  onOpenFile?: () => void
  onOpenFolder?: () => void
  onOpenRemoteFolder?: () => void
  canToggleDiff?: boolean
  showDiff?: boolean
  onToggleDiff?: () => void
  onOpenCommandPalette?: () => void
  onOpenSettings?: () => void
  showTerminal?: boolean
  onToggleTerminal?: () => void
  showCollaborator?: boolean
  onToggleCollaborator?: () => void
  isElectron?: boolean
  onImportDocument?: () => void
  onImportUrl?: () => void
  onExport?: (format: 'html' | 'docx' | 'odt') => void
  onToggleComments?: () => void
  onToggleMetadata?: () => void
}

/**
 * Returns the appropriate icon component and accent color class for a file type.
 */
function getFileTypeMeta(fileType: FileType) {
  switch (fileType) {
    case 'markdown': return { Icon: FileText, color: 'text-blue-500 dark:text-blue-400' }
    case 'image': return { Icon: Image, color: 'text-emerald-500 dark:text-emerald-400' }
    case 'video': return { Icon: Film, color: 'text-purple-500 dark:text-purple-400' }
    case 'json': return { Icon: Braces, color: 'text-amber-500 dark:text-amber-400' }
    case 'html': return { Icon: Code, color: 'text-orange-500 dark:text-orange-400' }
    default: return { Icon: File, color: 'text-muted-foreground' }
  }
}

const MENU_ITEM_CLASS = cn(
  'flex items-center justify-between gap-4 px-2.5 py-1.5 text-xs rounded-md outline-none cursor-pointer select-none',
  'text-foreground focus:bg-accent focus:text-accent-foreground data-[disabled]:opacity-40 data-[disabled]:pointer-events-none'
)

export function TabBar({
  tabs,
  activeTabId,
  onTabClick,
  onTabClose,
  onNewTab,
  showWorkspace,
  onToggleWorkspace,
  isVertical,
  isDirty,
  isMarkdownTab,
  canToggleSource,
  canToggleMetadata,
  onToggleSource,
  theme = 'system',
  onThemeChange,
  onSave,
  onSaveAs,
  onOpenFile,
  onOpenFolder,
  onOpenRemoteFolder,
  canToggleDiff,
  showDiff,
  onToggleDiff,
  onOpenCommandPalette,
  onOpenSettings,
  showTerminal,
  onToggleTerminal,
  showCollaborator,
  onToggleCollaborator,
  isElectron = true,
  onImportDocument,
  onImportUrl,
  onExport,
  onToggleComments,
  onToggleMetadata
}: TabBarProps) {
  if (tabs.length === 0 && !onNewTab) {
    return null
  }

  const WorkspaceIcon = isVertical
    ? (showWorkspace ? PanelTopClose : PanelTop)
    : (showWorkspace ? PanelLeftClose : PanelLeft)

  const cycleTheme = () => {
    if (!onThemeChange) return
    const next: ThemeMode = theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light'
    onThemeChange(next)
  }

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor
  const themeLabel = theme === 'light' ? 'Light theme' : theme === 'dark' ? 'Dark theme' : 'System theme'

  return (
    <header className="h-10 flex items-center bg-muted/40 border-b border-border/80 select-none flex-shrink-0 px-1.5 gap-1">
      {/* Left controls: App menu & Workspace toggle */}
      <div className="flex items-center gap-0.5 flex-shrink-0">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              className="flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/80 transition-colors"
              title="Menu"
              aria-label="Application menu"
            >
              <Menu className="w-4 h-4" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              className="z-50 min-w-[220px] bg-popover/95 backdrop-blur-md border border-border rounded-xl shadow-xl p-1.5"
            >
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                File
              </div>
              {onNewTab && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onNewTab}>
                  <span className="flex items-center gap-2"><FilePlus2 className="w-3.5 h-3.5 text-muted-foreground" />New Tab</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+T</kbd>
                </DropdownMenu.Item>
              )}
              {onOpenFile && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onOpenFile}>
                  <span className="flex items-center gap-2"><FileText className="w-3.5 h-3.5 text-muted-foreground" />Open File...</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+O</kbd>
                </DropdownMenu.Item>
              )}
              {onOpenFolder && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onOpenFolder}>
                  <span className="flex items-center gap-2"><FolderOpen className="w-3.5 h-3.5 text-muted-foreground" />Open Folder...</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+Shift+A</kbd>
                </DropdownMenu.Item>
              )}
              {onOpenRemoteFolder && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onOpenRemoteFolder}>
                  <span className="flex items-center gap-2"><Server className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400" />Open Remote Folder (SSH)...</span>
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Separator className="h-px bg-border my-1" />
              {onSave && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onSave}>
                  <span className="flex items-center gap-2"><Save className="w-3.5 h-3.5 text-muted-foreground" />Save</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+S</kbd>
                </DropdownMenu.Item>
              )}
              {onSaveAs && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onSaveAs}>
                  <span className="flex items-center gap-2"><Save className="w-3.5 h-3.5 text-muted-foreground" />Save As...</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+Shift+S</kbd>
                </DropdownMenu.Item>
              )}
              {(onExport || onImportDocument || onImportUrl) && (
                <>
                  <DropdownMenu.Separator className="h-px bg-border my-1" />
                  <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Import &amp; Export
                  </div>
                  {isElectron && onImportDocument && (
                    <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onImportDocument}>
                      <span className="flex items-center gap-2"><Upload className="w-3.5 h-3.5 text-muted-foreground" />Import Document...</span>
                    </DropdownMenu.Item>
                  )}
                  {isElectron && onImportUrl && (
                    <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onImportUrl}>
                      <span className="flex items-center gap-2"><Globe className="w-3.5 h-3.5 text-muted-foreground" />Import from URL...</span>
                    </DropdownMenu.Item>
                  )}
                  {onExport && (
                    <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onExport('html')}>
                      <span className="flex items-center gap-2"><Download className="w-3.5 h-3.5 text-muted-foreground" />Export as HTML</span>
                    </DropdownMenu.Item>
                  )}
                  {isElectron && onExport && (
                    <>
                      <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onExport('docx')}>
                        <span className="flex items-center gap-2"><Download className="w-3.5 h-3.5 text-muted-foreground" />Export as Word (.docx)</span>
                      </DropdownMenu.Item>
                      <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onExport('odt')}>
                        <span className="flex items-center gap-2"><Download className="w-3.5 h-3.5 text-muted-foreground" />Export as OpenDocument</span>
                      </DropdownMenu.Item>
                    </>
                  )}
                </>
              )}
              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                View
              </div>
              {onToggleSource && canToggleSource && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onToggleSource}>
                  <span className="flex items-center gap-2"><Code2 className="w-3.5 h-3.5 text-muted-foreground" />Toggle Source</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+\</kbd>
                </DropdownMenu.Item>
              )}
              {onToggleMetadata && canToggleMetadata && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onToggleMetadata}>
                  <span className="flex items-center gap-2"><Tag className="w-3.5 h-3.5 text-muted-foreground" />Toggle Metadata</span>
                </DropdownMenu.Item>
              )}
              {onToggleComments && isMarkdownTab && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onToggleComments}>
                  <span className="flex items-center gap-2"><MessageSquare className="w-3.5 h-3.5 text-muted-foreground" />Toggle Comments</span>
                </DropdownMenu.Item>
              )}
              {onToggleCollaborator && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onToggleCollaborator}>
                  <span className="flex items-center gap-2"><Sparkles className="w-3.5 h-3.5 text-muted-foreground" />{showCollaborator ? 'Hide Markus Collaborator' : 'Show Markus Collaborator'}</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+Shift+C</kbd>
                </DropdownMenu.Item>
              )}
              {onOpenSettings && (
                <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={onOpenSettings}>
                  <span className="flex items-center gap-2"><Settings className="w-3.5 h-3.5 text-muted-foreground" />Settings</span>
                  <kbd className="text-[10px] text-muted-foreground">Ctrl+,</kbd>
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {onToggleWorkspace && (
          <button
            onClick={onToggleWorkspace}
            className={cn(
              'flex items-center justify-center w-7 h-7 rounded-md transition-colors',
              showWorkspace
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
            )}
            title="Toggle Workspace (Ctrl+B)"
            aria-label="Toggle Workspace"
          >
            <WorkspaceIcon className="w-4 h-4" />
          </button>
        )}

        <div className="w-px h-4 bg-border/80 mx-1" />
      </div>

      {/* Center: Scrollable tab strip */}
      <div className="flex-1 flex items-center gap-1 overflow-x-auto thin-scrollbar min-w-0 py-1">
        {tabs.map(tab => {
          const { Icon, color } = getFileTypeMeta(tab.fileType)
          const isActive = activeTabId === tab.id
          const remoteInfo = parseRemoteUri(tab.filePath)
          return (
            <div
              key={tab.id}
              onClick={() => onTabClick(tab.id)}
              title={remoteInfo ? `${remoteInfo.hostLabel}:${remoteInfo.remotePath}` : (tab.filePath || tab.title)}
              className={cn(
                'group flex items-center gap-1.5 pl-2.5 pr-1.5 h-7 rounded-md cursor-pointer min-w-0 max-w-[200px] transition-all text-xs flex-shrink-0',
                isActive
                  ? 'bg-background text-foreground shadow-sm ring-1 ring-border/80 font-medium'
                  : 'text-muted-foreground hover:text-foreground hover:bg-accent/60'
              )}
            >
              <Icon className={cn('w-3.5 h-3.5 flex-shrink-0', isActive ? color : 'text-muted-foreground/80')} />
              {remoteInfo && (
                <span title={`Remote SSH: ${remoteInfo.hostLabel}`} className="flex-shrink-0">
                  <Server className="w-2.5 h-2.5 text-blue-500 dark:text-blue-400" />
                </span>
              )}
              <span className={cn('truncate', tab.isDirty && 'italic')}>
                {tab.title}
              </span>
              {tab.isDirty && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-primary flex-shrink-0"
                  title="Unsaved changes"
                />
              )}
              <button
                className={cn(
                  'p-0.5 rounded hover:bg-accent/90 flex-shrink-0 ml-0.5 transition-opacity',
                  isActive ? 'opacity-70 hover:opacity-100' : 'opacity-0 group-hover:opacity-80 hover:!opacity-100'
                )}
                onClick={(e) => {
                  e.stopPropagation()
                  onTabClose(tab.id)
                }}
                title="Close Tab (Ctrl+W)"
                aria-label={`Close ${tab.title}`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )
        })}

        {onNewTab && (
          <button
            onClick={onNewTab}
            className="flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/70 transition-colors flex-shrink-0"
            title="New Tab (Ctrl+T)"
            aria-label="New Tab"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Right utility actions */}
      <div className="flex items-center gap-1 flex-shrink-0 pl-1">
        {onToggleDiff && (canToggleDiff || showDiff) && (
          <button
            onClick={onToggleDiff}
            className={cn(
              'flex items-center gap-1 px-2 h-7 rounded-md text-xs font-medium transition-colors',
              showDiff
                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-1 ring-amber-500/30'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
            )}
            title="Toggle editable Diff view (HEAD vs Working Copy) (Ctrl+Alt+D)"
            data-testid="toolbar-diff-toggle"
          >
            <GitCompareArrows className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Diff</span>
          </button>
        )}

        {onSave && (
          <button
            onClick={onSave}
            className={cn(
              'flex items-center gap-1 px-2 h-7 rounded-md text-xs font-medium transition-colors',
              isDirty
                ? 'bg-primary/12 text-primary hover:bg-primary/20'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
            )}
            title="Save (Ctrl+S)"
          >
            <Save className="w-3.5 h-3.5" />
            {isDirty && <span className="hidden sm:inline">Save</span>}
          </button>
        )}

        {isElectron && onToggleTerminal && (
          <button
            onClick={onToggleTerminal}
            className={cn(
              'flex items-center justify-center w-7 h-7 rounded-md transition-colors',
              showTerminal
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
            )}
            title="Toggle Terminal (Ctrl+Shift+T)"
            aria-label="Toggle Terminal"
          >
            <Terminal className="w-4 h-4" />
          </button>
        )}

        {onThemeChange && (
          <button
            onClick={cycleTheme}
            className="flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/70 transition-colors"
            title={`${themeLabel} — click to switch`}
            aria-label={themeLabel}
          >
            <ThemeIcon className="w-4 h-4" />
          </button>
        )}

        {onOpenCommandPalette && (
          <button
            onClick={onOpenCommandPalette}
            className="hidden md:flex items-center gap-1.5 px-2 h-7 rounded-md border border-border/80 bg-background/70 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/60 transition-colors"
            title="Command Palette (Ctrl+P)"
          >
            <Search className="w-3 h-3" />
            <kbd className="text-[10px] font-sans">Ctrl+P</kbd>
          </button>
        )}

        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent/70 transition-colors"
            title="Settings (Ctrl+,)"
            aria-label="Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        )}

        {onToggleCollaborator && (
          <button
            onClick={onToggleCollaborator}
            className={cn(
              'flex items-center gap-1 px-2 h-7 rounded-md text-xs font-medium transition-colors',
              showCollaborator
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/70'
            )}
            title="Toggle Markus Collaborator (Ctrl+Shift+C)"
            aria-label="Toggle Markus Collaborator"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Markus</span>
          </button>
        )}
      </div>
    </header>
  )
}
