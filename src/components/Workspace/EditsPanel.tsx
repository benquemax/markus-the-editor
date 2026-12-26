/**
 * EditsPanel Component
 *
 * Shows a filtered view of all edited & untracked files across workspace
 * repositories (both local and remote SSH). Each file row lets you open it
 * in the editor OR jump directly into the editable HEAD ↔ Working Copy Diff view.
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { GitBranch, FileText, Loader2, GitCompareArrows, RefreshCw, Server } from 'lucide-react'
import { cn } from '../../lib/utils'
import { getFileType, isSupportedFile } from '../../lib/fileTypes'
import { getPathDisplayName, isPathInsideFolder, parseRemoteUri } from '../../lib/remotePath'
import type { FolderEntry } from './Workspace'

type EditStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'

interface EditedFile {
  path: string
  name: string
  status: EditStatus
}

interface RepoEdits {
  repoPath: string
  repoName: string
  remoteHost?: string
  files: EditedFile[]
}

interface EditsPanelProps {
  folders: FolderEntry[]
  onOpenFile: (filePath: string) => void
  onOpenFileDiff?: (filePath: string) => void
  activeFilePath?: string | null
}

function statusDotColor(status: EditStatus): string {
  switch (status) {
    case 'modified': return 'bg-yellow-500'
    case 'added': return 'bg-green-500'
    case 'untracked': return 'bg-emerald-500'
    case 'deleted': return 'bg-red-500'
    case 'renamed': return 'bg-blue-500'
  }
}

function statusTextColor(status: EditStatus): string {
  switch (status) {
    case 'modified': return 'text-yellow-500'
    case 'added': return 'text-green-500'
    case 'untracked': return 'text-emerald-500'
    case 'deleted': return 'text-red-500'
    case 'renamed': return 'text-blue-500'
  }
}

function statusLetter(status: EditStatus): string {
  switch (status) {
    case 'modified': return 'M'
    case 'added': return 'A'
    case 'untracked': return 'U'
    case 'deleted': return 'D'
    case 'renamed': return 'R'
  }
}

function relativeFileName(filePath: string, repoPath: string): string {
  if (isPathInsideFolder(filePath, repoPath) && filePath !== repoPath) {
    const normalizedRepo = repoPath.endsWith('/') ? repoPath : `${repoPath}/`
    return filePath.slice(normalizedRepo.length)
  }
  return getPathDisplayName(filePath)
}

export function EditsPanel({ folders, onOpenFile, onOpenFileDiff, activeFilePath }: EditsPanelProps) {
  const [repoEdits, setRepoEdits] = useState<RepoEdits[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const fetchIdRef = useRef(0)

  const fetchEdits = useCallback(async (manual = false) => {
    const requestId = ++fetchIdRef.current
    if (manual) setIsRefreshing(true)
    const gitFolders = folders.filter(f => f.isGitRepo)
    if (gitFolders.length === 0) {
      setRepoEdits([])
      setIsLoading(false)
      setIsRefreshing(false)
      return
    }

    const perRepo = await Promise.all(
      gitFolders.map(async (folder): Promise<RepoEdits | null> => {
        try {
          const result = await window.electron.explorer.getGitStatus(folder.path)
          if (result.success && result.files) {
            type GitFile = { path: string; status: string }
            const files: GitFile[] = result.files
            const editedFiles = files
              .filter(f =>
                f.status === 'modified' ||
                f.status === 'added' ||
                f.status === 'deleted' ||
                f.status === 'renamed' ||
                f.status === 'untracked'
              )
              .map(f => ({
                path: f.path,
                name: relativeFileName(f.path, folder.path),
                status: f.status as EditStatus
              }))

            if (editedFiles.length > 0) {
              const remote = parseRemoteUri(folder.path)
              return {
                repoPath: folder.path,
                repoName: getPathDisplayName(folder.path),
                remoteHost: remote?.hostLabel,
                files: editedFiles
              }
            }
          }
        } catch {
          // Silently skip repos that fail to return status
        }
        return null
      })
    )

    if (requestId !== fetchIdRef.current) return

    setRepoEdits(perRepo.filter((r): r is RepoEdits => r !== null))
    setIsLoading(false)
    setIsRefreshing(false)
  }, [folders])

  useEffect(() => {
    void fetchEdits()
  }, [fetchEdits])

  // Poll every 10 seconds so remote & local edits stay fresh
  useEffect(() => {
    const interval = setInterval(() => void fetchEdits(), 10000)
    return () => clearInterval(interval)
  }, [fetchEdits])

  // Refresh immediately on git commits or directory/external changes
  useEffect(() => {
    const handleRefresh = () => void fetchEdits()
    window.addEventListener('git:committed', handleRefresh)
    const unsubDir = window.electron.explorer.onDirectoryChanged(handleRefresh)
    return () => {
      window.removeEventListener('git:committed', handleRefresh)
      unsubDir()
    }
  }, [fetchEdits])

  const handleFileClick = useCallback((filePath: string) => {
    const fileType = getFileType(filePath)
    if (isSupportedFile(fileType)) {
      onOpenFile(filePath)
    }
  }, [onOpenFile])

  const handleDiffClick = useCallback((e: React.MouseEvent, filePath: string) => {
    e.stopPropagation()
    if (onOpenFileDiff) {
      onOpenFileDiff(filePath)
    } else {
      handleFileClick(filePath)
    }
  }, [onOpenFileDiff, handleFileClick])

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (repoEdits.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-center px-4">
        <FileText className="w-8 h-8 text-muted-foreground/40 mb-2" />
        <p className="text-xs text-muted-foreground mb-2">No uncommitted edits</p>
        <button
          type="button"
          onClick={() => void fetchEdits(true)}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
        >
          <RefreshCw className={cn('w-3 h-3', isRefreshing && 'animate-spin')} />
          Refresh
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between px-2 py-1">
        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          Changed files
        </span>
        <button
          type="button"
          onClick={() => void fetchEdits(true)}
          className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          title="Refresh Git changes"
          aria-label="Refresh Git changes"
        >
          <RefreshCw className={cn('w-3 h-3', isRefreshing && 'animate-spin')} />
        </button>
      </div>

      {repoEdits.map(repo => (
        <div key={repo.repoPath} className="border border-border rounded-md m-1 overflow-hidden">
          {/* Repo header */}
          <div className="flex items-center gap-1.5 px-2 py-1.5 bg-amber-500/5 dark:bg-amber-400/5">
            {repo.remoteHost ? (
              <Server className="w-3.5 h-3.5 text-blue-500 dark:text-blue-400 flex-shrink-0" />
            ) : (
              <GitBranch className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
            )}
            <span className="text-xs font-medium text-amber-600 dark:text-amber-400 truncate">
              {repo.repoName}
            </span>
            {repo.remoteHost && (
              <span className="text-[10px] px-1 py-0.5 rounded bg-blue-500/12 text-blue-600 dark:text-blue-300 font-mono truncate max-w-[100px]">
                {repo.remoteHost}
              </span>
            )}
            <span className="text-[10px] text-muted-foreground ml-auto flex-shrink-0">
              {repo.files.length}
            </span>
          </div>

          {/* File list */}
          <div className="max-h-72 overflow-auto widget-scroll">
            {repo.files.map(file => {
              const fileType = getFileType(file.path)
              const isDeleted = file.status === 'deleted'
              const canDiff = !isDeleted && fileType !== 'image' && fileType !== 'video'
              return (
                <div
                  key={file.path}
                  onClick={isDeleted ? undefined : () => handleFileClick(file.path)}
                  className={cn(
                    'group flex items-center gap-1.5 px-2 py-1 text-xs transition-colors',
                    isDeleted ? 'cursor-default opacity-70' : 'cursor-pointer hover:bg-accent',
                    activeFilePath === file.path && !isDeleted && 'bg-accent'
                  )}
                  title={`${file.name} (${file.status})`}
                >
                  <FileText className={cn('w-3.5 h-3.5 flex-shrink-0', statusTextColor(file.status))} />
                  <span className="truncate flex-1">{file.name}</span>
                  {canDiff && onOpenFileDiff && (
                    <button
                      type="button"
                      onClick={(e) => handleDiffClick(e, file.path)}
                      className="p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-background/80 opacity-75 group-hover:opacity-100 transition-opacity flex-shrink-0"
                      title="Open editable Diff view (HEAD vs working copy)"
                      aria-label={`Diff ${file.name}`}
                    >
                      <GitCompareArrows className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <span className={cn('text-[10px] font-mono font-semibold flex-shrink-0', statusTextColor(file.status))}>
                    {statusLetter(file.status)}
                  </span>
                  <span className={cn('w-1.5 h-1.5 rounded-full flex-shrink-0', statusDotColor(file.status))} />
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
