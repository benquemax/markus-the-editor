/**
 * StatusBar Component
 *
 * Compact bottom bar displaying active file path, unsaved indicator,
 * runtime mode badge (when running in a web browser), Git quick-access,
 * reading time estimate, word/character counts, and file format label.
 */

import { GitBranch, FileText, Globe, RefreshCw, Server } from 'lucide-react'
import type { FileType } from '../lib/fileTypes'
import { parseRemoteUri } from '../lib/remotePath'

interface StatusBarProps {
  wordCount: number
  charCount: number
  isDirty: boolean
  filePath: string | null
  fileType?: FileType
  isGitRepo: boolean
  isElectron?: boolean
  liveSyncNotice?: string | null
  onGitClick: () => void
}

function formatFileType(fileType?: FileType): string {
  switch (fileType) {
    case 'markdown': return 'Markdown'
    case 'json': return 'JSON'
    case 'html': return 'HTML'
    case 'image': return 'Image'
    case 'video': return 'Video'
    default: return 'Plain Text'
  }
}

export function StatusBar({
  wordCount,
  charCount,
  isDirty,
  filePath,
  fileType = 'markdown',
  isGitRepo,
  isElectron = true,
  liveSyncNotice,
  onGitClick
}: StatusBarProps) {
  const readingMinutes = wordCount > 0 ? Math.max(1, Math.ceil(wordCount / 220)) : 0
  const remoteInfo = parseRemoteUri(filePath)

  return (
    <footer className="h-7 bg-muted/40 border-t border-border/80 flex items-center justify-between px-3 text-[11px] text-muted-foreground select-none flex-shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        {!isElectron && (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium"
            title="Running in browser mode (localStorage + File System Access API)"
          >
            <Globe className="w-3 h-3" />
            Web
          </span>
        )}
        {remoteInfo && (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/12 text-blue-600 dark:text-blue-300 font-mono font-medium flex-shrink-0"
            title={`Remote SSH workspace: ${remoteInfo.hostLabel}`}
          >
            <Server className="w-3 h-3" />
            {remoteInfo.hostLabel}
          </span>
        )}
        <div className="flex items-center gap-1.5 min-w-0">
          <FileText className="w-3 h-3 flex-shrink-0 opacity-75" />
          <span className="truncate max-w-[320px]" title={filePath || 'Untitled'}>
            {remoteInfo ? remoteInfo.remotePath : (filePath || 'Untitled')}
          </span>
          {isDirty && (
            <span className="inline-flex items-center px-1.5 py-0.2 rounded-full bg-primary/12 text-primary font-medium text-[10px]">
              Edited
            </span>
          )}
          {liveSyncNotice && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium text-[10px]">
              <RefreshCw className="w-2.5 h-2.5" />
              {liveSyncNotice}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3.5 flex-shrink-0">
        {isGitRepo && (
          <button
            onClick={onGitClick}
            className="flex items-center gap-1 hover:text-foreground transition-colors"
            title="Open Git Panel"
          >
            <GitBranch className="w-3 h-3" />
            <span>Git</span>
          </button>
        )}

        {fileType === 'markdown' && (
          <>
            {readingMinutes > 0 && (
              <span className="hidden sm:inline">{readingMinutes} min read</span>
            )}
            <span>{wordCount.toLocaleString()} {wordCount === 1 ? 'word' : 'words'}</span>
            <span className="hidden sm:inline">{charCount.toLocaleString()} chars</span>
          </>
        )}

        <span className="text-muted-foreground/80 font-medium">
          {formatFileType(fileType)}
        </span>
      </div>
    </footer>
  )
}
