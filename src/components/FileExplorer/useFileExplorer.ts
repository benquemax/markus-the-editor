/**
 * File Explorer Hook
 *
 * Manages the state and logic for the file explorer sidebar.
 * Handles loading directories, expanding/collapsing folders, and git status updates.
 */

import { useState, useCallback, useEffect, useRef } from 'react'
import {
  FileTreeNode,
  GitStatus,
  updateNodeInTree,
  findNodeByPath,
  applyGitStatusToTree,
  sortNodes
} from '../../lib/fileTree'
import { isPathInsideFolder, joinWorkspacePath } from '../../lib/remotePath'

interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

interface UseFileExplorerOptions {
  rootPath: string | null
  onOpenFile?: (filePath: string) => void
  activeFilePath?: string | null
}

interface UseFileExplorerReturn {
  tree: FileTreeNode[]
  selectedPath: string | null
  isLoading: boolean
  error: string | null
  refresh: () => Promise<void>
  selectNode: (node: FileTreeNode) => void
  toggleExpand: (node: FileTreeNode) => Promise<void>
  openSelectedFile: () => void
}

export function useFileExplorer({ rootPath, onOpenFile, activeFilePath }: UseFileExplorerOptions): UseFileExplorerReturn {
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Incremented after each refresh so the reveal useEffect re-runs
  // on the fresh tree data (e.g., after a URL import adds a new file)
  const [refreshGeneration, setRefreshGeneration] = useState(0)

  // Use refs for git status map to avoid recreating the refresh function
  const gitStatusMapRef = useRef<Map<string, GitStatus>>(new Map())

  /**
   * Loads entries from a directory and converts them to tree nodes.
   */
  const loadDirectory = useCallback(async (dirPath: string): Promise<FileTreeNode[]> => {
    const result = await window.electron.explorer.readDirectory(dirPath)

    if (!result.success || !result.entries) {
      throw new Error(result.error || `Failed to read directory: ${dirPath}`)
    }

    return result.entries.map((entry: FileEntry) => ({
      id: entry.path,
      name: entry.name,
      path: entry.path,
      type: entry.type,
      isExpanded: false,
      children: entry.type === 'directory' ? undefined : undefined,
      gitStatus: gitStatusMapRef.current.get(entry.path) || null
    }))
  }, [])

  /**
   * Fetches git status for all files in the repository.
   */
  const loadGitStatus = useCallback(async (gitRoot: string) => {
    const result = await window.electron.explorer.getGitStatus(gitRoot)

    if (result.success && result.files) {
      const statusMap = new Map<string, GitStatus>()
      for (const file of result.files) {
        statusMap.set(file.path, file.status)
      }
      gitStatusMapRef.current = statusMap
      return statusMap
    }

    return new Map<string, GitStatus>()
  }, [])

  /**
   * Loads the root directory and initializes the tree.
   */
  const loadRoot = useCallback(async () => {
    if (!rootPath) {
      setTree([])
      return
    }

    setIsLoading(true)
    setError(null)

    try {
      // First check if this is a git repo and load status
      const gitResult = await window.electron.explorer.getGitRoot(rootPath)
      if (gitResult.success && gitResult.gitRoot) {
        await loadGitStatus(gitResult.gitRoot)
      }

      // Load the root directory
      const entries = await loadDirectory(rootPath)
      const sortedEntries = sortNodes(entries)

      // Apply git status to nodes
      const treeWithStatus = applyGitStatusToTree(sortedEntries, gitStatusMapRef.current)
      setTree(treeWithStatus)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setIsLoading(false)
    }
  }, [rootPath, loadDirectory, loadGitStatus])

  /**
   * Refreshes the tree and git status.
   */
  const refresh = useCallback(async () => {
    await loadRoot()
    // Signal the reveal useEffect to re-run so the active file is
    // re-revealed on the fresh tree (needed after file imports, etc.)
    setRefreshGeneration(prev => prev + 1)
  }, [loadRoot])

  /**
   * Toggles expansion of a directory node.
   * Lazy loads children when first expanded.
   */
  const toggleExpand = useCallback(async (node: FileTreeNode) => {
    if (node.type !== 'directory') return

    // If collapsing, just toggle the state
    if (node.isExpanded) {
      setTree(prev => updateNodeInTree(prev, node.path, n => ({
        ...n,
        isExpanded: false
      })))
      return
    }

    // If expanding and children not loaded, load them
    if (!node.children) {
      // Mark as loading
      setTree(prev => updateNodeInTree(prev, node.path, n => ({
        ...n,
        isLoading: true
      })))

      try {
        const children = await loadDirectory(node.path)
        const sortedChildren = sortNodes(children)
        const childrenWithStatus = applyGitStatusToTree(sortedChildren, gitStatusMapRef.current)

        setTree(prev => updateNodeInTree(prev, node.path, n => ({
          ...n,
          isLoading: false,
          isExpanded: true,
          children: childrenWithStatus
        })))
      } catch {
        setTree(prev => updateNodeInTree(prev, node.path, n => ({
          ...n,
          isLoading: false
        })))
      }
    } else {
      // Children already loaded, just toggle expanded
      setTree(prev => updateNodeInTree(prev, node.path, n => ({
        ...n,
        isExpanded: true
      })))
    }
  }, [loadDirectory])

  /**
   * Reveals a file in the tree by expanding all ancestor directories
   * and selecting the file. Uses the current tree state to avoid
   * re-loading directories that are already expanded.
   */
  const revealFile = useCallback(async (filePath: string) => {
    if (!rootPath || !isPathInsideFolder(filePath, rootPath) || filePath === rootPath) return

    // Build the chain of ancestor directory paths from root to the file's parent
    const normalizedRoot = rootPath.endsWith('/') ? rootPath : `${rootPath}/`
    const relativePath = filePath.slice(normalizedRoot.length)
    const segments = relativePath.split('/').filter(Boolean)
    const ancestorPaths: string[] = []
    let current = rootPath
    // All segments except the last one (which is the file itself)
    for (let i = 0; i < segments.length - 1; i++) {
      current = joinWorkspacePath(current, segments[i])
      ancestorPaths.push(current)
    }

    // Expand each ancestor directory sequentially, lazy-loading as needed.
    // We read the latest tree from the state setter to avoid stale closures.
    for (const dirPath of ancestorPaths) {
      // Use a promise + setState callback to read the current tree state
      const needsLoad = await new Promise<boolean>((resolve) => {
        setTree(prev => {
          const node = findNodeByPath(prev, dirPath)
          if (!node || node.type !== 'directory') {
            resolve(false)
            return prev
          }
          if (node.isExpanded && node.children) {
            // Already expanded and loaded — nothing to do
            resolve(false)
            return prev
          }
          if (node.children && !node.isExpanded) {
            // Children loaded but collapsed — just expand
            resolve(false)
            return updateNodeInTree(prev, dirPath, n => ({ ...n, isExpanded: true }))
          }
          // Children not loaded — need async load
          resolve(true)
          return updateNodeInTree(prev, dirPath, n => ({ ...n, isLoading: true }))
        })
      })

      if (needsLoad) {
        try {
          const children = await loadDirectory(dirPath)
          const sortedChildren = sortNodes(children)
          const childrenWithStatus = applyGitStatusToTree(sortedChildren, gitStatusMapRef.current)

          setTree(prev => updateNodeInTree(prev, dirPath, n => ({
            ...n,
            isLoading: false,
            isExpanded: true,
            children: childrenWithStatus
          })))
        } catch {
          setTree(prev => updateNodeInTree(prev, dirPath, n => ({
            ...n,
            isLoading: false
          })))
          return // Stop revealing if a directory fails to load
        }
      }
    }

    setSelectedPath(filePath)
  }, [rootPath, loadDirectory])

  /**
   * Selects a node in the tree.
   */
  const selectNode = useCallback((node: FileTreeNode) => {
    setSelectedPath(node.path)
  }, [])

  /**
   * Opens the currently selected file.
   */
  const openSelectedFile = useCallback(() => {
    if (selectedPath) {
      onOpenFile?.(selectedPath)
    }
  }, [selectedPath, onOpenFile])

  // Watch only this folder's rootPath on mount/change (never restarted on refresh)
  useEffect(() => {
    if (!rootPath) return
    void window.electron.explorer.watchDirectory(rootPath)
    return () => {
      void window.electron.explorer.unwatchDirectory(rootPath)
    }
  }, [rootPath])

  // Load root when path changes
  useEffect(() => {
    void loadRoot()
  }, [loadRoot])

  // Subscribe to directory change events scoped to THIS folder
  useEffect(() => {
    const unsubscribe = window.electron.explorer.onDirectoryChanged((data?: { dirPath?: string }) => {
      if (data?.dirPath && rootPath && data.dirPath !== rootPath) return
      void refresh()
    })

    return unsubscribe
  }, [refresh, rootPath])

  // Reveal the active file in the tree when it changes.
  // Only triggers for files within this folder panel's root path.
  useEffect(() => {
    if (activeFilePath && rootPath && isPathInsideFolder(activeFilePath, rootPath) && activeFilePath !== rootPath) {
      revealFile(activeFilePath)
    }
  }, [activeFilePath, rootPath, revealFile, refreshGeneration])

  return {
    tree,
    selectedPath,
    isLoading,
    error,
    refresh,
    selectNode,
    toggleExpand,
    openSelectedFile
  }
}
