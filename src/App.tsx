/**
 * Markus Root Application Component
 *
 * Orchestrates multi-tab editing, workspace folder management, split Markdown
 * source view, Git conflict resolution, keyboard shortcuts, command palette,
 * settings, and platform-aware features across both Electron desktop builds
 * and standard web browsers.
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { RefreshCw } from 'lucide-react'
import { StatusBar } from './components/StatusBar'
import { CommandPalette } from './components/CommandPalette'
import { GitPanel } from './components/GitPanel'
import { ConflictBanner } from './components/ConflictBanner'
import { ConflictResolver } from './components/ConflictResolver'
import { Workspace, FolderEntry } from './components/Workspace'
import { TabBar, Tab, ThemeMode, createUntitledTab, createFileTab, createBinaryFileTab } from './components/TabBar'
import { FileViewer, FileViewerHandle } from './components/FileViewer'
import { CollaboratorPanel } from './components/Collaborator'
import { QuakeTerminal } from './components/Terminal'
import { SettingsView } from './components/SettingsView/SettingsView'
import { WebDialog } from './components/WebDialog'
import { FileConflict, parseConflicts } from './lib/conflictParser'
import { getFileType, isBinaryFile, isSupportedFile } from './lib/fileTypes'
import { extractComments } from './lib/comments'
import { onCommentToCollaborator, onSelectionToCollaborator } from './lib/collaboratorBridge'
import type { DocumentCommentInput } from './lib/dshTypes'
import { UrlInputDialog } from './components/UrlInputDialog'
import { extractDroppedUrl } from './lib/urlUtils'
import { cn } from './lib/utils'
import { useLayoutMode } from './lib/useLayoutMode'
import { useCommentAuthor } from './lib/useCommentAuthor'
import { isElectronApp } from './lib/platform'
import { setWebActiveFilePath } from './lib/webBridge'
import {
  findEnclosingFolder,
  getParentWorkspacePath,
  isPathInsideFolder,
  isRemotePath
} from './lib/remotePath'

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve(result.includes(',') ? result.split(',')[1] : result)
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

function App() {
  const isElectron = isElectronApp()

  // Tabs state
  const [tabs, setTabs] = useState<Tab[]>(() => [createUntitledTab([])])
  const [activeTabId, setActiveTabId] = useState<string | null>(() => tabs[0]?.id || null)

  // Derived state from active tab
  const activeTab = tabs.find(t => t.id === activeTabId) || null
  const content = activeTab?.content || ''
  const filePath = activeTab?.filePath || null
  const isDirty = activeTab?.isDirty || false

  const [wordCount, setWordCount] = useState(0)
  const [charCount, setCharCount] = useState(0)
  const [theme, setTheme] = useState<ThemeMode>('system')
  const [showEdits, setShowEdits] = useState(false)
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const [showGitPanel, setShowGitPanel] = useState(false)
  const [isGitRepo, setIsGitRepo] = useState(false)
  const [behindCount, setBehindCount] = useState(0)
  const [isPulling, setIsPulling] = useState(false)
  const [activeConflict, setActiveConflict] = useState<FileConflict | null>(null)
  // Default to visible — panels are only hidden when launched directly with a file
  const [showWorkspace, setShowWorkspace] = useState(true)
  const [folders, setFolders] = useState<FolderEntry[]>([])
  const [workspaceWidth, setWorkspaceWidth] = useState(268)
  const [isResizing, setIsResizing] = useState(false)
  const [showCollaborator, setShowCollaborator] = useState(true)
  const [collaboratorWidth, setCollaboratorWidth] = useState(340)
  const [collaboratorHeight, setCollaboratorHeight] = useState(260)
  const [isResizingCollaborator, setIsResizingCollaborator] = useState(false)
  // Shared right-side Canvas sidepanel width as a percentage (20–75%) of the document container
  const [canvasPanelPercent, setCanvasPanelPercent] = useState(45)
  const [showSettings, setShowSettings] = useState(false)
  const [showUrlImport, setShowUrlImport] = useState(false)
  const [showRemoteDialog, setShowRemoteDialog] = useState(false)
  // Set of tab IDs currently displaying the editable Monaco HEAD ↔ Working Copy Diff view
  const [diffTabIds, setDiffTabIds] = useState<Record<string, boolean>>({})
  const [showTerminal, setShowTerminal] = useState(false)
  const [terminalHeight, setTerminalHeight] = useState(() => Math.floor(window.innerHeight * 0.5))
  const [terminalOpacity, setTerminalOpacity] = useState(75)
  const [workspaceHeight, setWorkspaceHeight] = useState(200)
  // Prevents persistence effects from overwriting stored settings with initial defaults before loadState completes
  const [stateLoaded, setStateLoaded] = useState(false)
  // Pending external disk content for tabs that have unsaved local edits
  const [externalConflicts, setExternalConflicts] = useState<Record<string, string>>({})
  // Transient status notice shown briefly when a file live-reloads from disk
  const [liveSyncNotice, setLiveSyncNotice] = useState<string | null>(null)
  const liveSyncTimerRef = useRef<ReturnType<typeof setTimeout>>()

  const { isVertical } = useLayoutMode()
  const { author: commentAuthor } = useCommentAuthor()
  const editorRef = useRef<FileViewerHandle>(null)
  const activeTabIdRef = useRef(activeTabId)
  activeTabIdRef.current = activeTabId
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs

  const flashLiveSyncNotice = useCallback((label = 'Updated from disk') => {
    setLiveSyncNotice(label)
    if (liveSyncTimerRef.current) clearTimeout(liveSyncTimerRef.current)
    liveSyncTimerRef.current = setTimeout(() => setLiveSyncNotice(null), 2500)
  }, [])

  // Per-mode dimension helpers — vertical uses height, horizontal uses width
  const workspaceDimension = isVertical ? workspaceHeight : workspaceWidth
  const setWorkspaceDimension = isVertical ? setWorkspaceHeight : setWorkspaceWidth
  const collaboratorDimension = isVertical ? collaboratorHeight : collaboratorWidth
  const setCollaboratorDimension = isVertical ? setCollaboratorHeight : setCollaboratorWidth

  // Update tab content helper
  const updateTabContent = useCallback((tabId: string, newContent: string, markDirty = true) => {
    setTabs(prev => prev.map(tab =>
      tab.id === tabId
        ? { ...tab, content: newContent, isDirty: markDirty ? newContent !== tab.savedContent : tab.isDirty }
        : tab
    ))
  }, [])

  // Update binary tab data (e.g. edited embedded image metadata)
  const updateTabBinaryData = useCallback((tabId: string, newBinaryData: string, markDirty = true) => {
    setTabs(prev => prev.map(tab =>
      tab.id === tabId
        ? {
            ...tab,
            binaryData: newBinaryData,
            isDirty: markDirty ? newBinaryData !== (tab.savedBinaryData ?? '') : tab.isDirty
          }
        : tab
    ))
  }, [])

  // Mark tab as saved (supports both text and binary tabs)
  const markTabSaved = useCallback((tabId: string, contentThatWasSaved?: string, newFilePath?: string, savedBinary?: string) => {
    setTabs(prev => prev.map(tab => {
      if (tab.id !== tabId) return tab

      const isBinary = savedBinary !== undefined || (tab.binaryData !== undefined && isBinaryFile(tab.fileType))
      const savedContent = isBinary ? tab.savedContent : (contentThatWasSaved ?? tab.content)
      const nextBinary = isBinary ? (savedBinary ?? tab.binaryData) : tab.binaryData
      const updatedTab: Tab = {
        ...tab,
        content: isBinary ? tab.content : savedContent,
        savedContent,
        binaryData: nextBinary,
        savedBinaryData: isBinary ? nextBinary : tab.savedBinaryData,
        isDirty: false
      }

      if (newFilePath) {
        updatedTab.filePath = newFilePath
        updatedTab.title = newFilePath.split('/').pop() || newFilePath
        updatedTab.id = newFilePath
      }

      return updatedTab
    }))

    if (newFilePath && tabId !== newFilePath) {
      setActiveTabId(newFilePath)
      setDiffTabIds(prev => {
        if (!(tabId in prev)) return prev
        const next = { ...prev, [newFilePath]: prev[tabId] }
        delete next[tabId]
        return next
      })
    }
  }, [])

  // Create new tab
  const createNewTab = useCallback(() => {
    const newTab = createUntitledTab(tabs)
    setTabs(prev => [...prev, newTab])
    setActiveTabId(newTab.id)
    editorRef.current?.setContent('')
  }, [tabs])

  // Open text file in new tab or switch to existing
  const openFileInTab = useCallback((openFilePath: string, fileContent: string) => {
    void window.electron.file.watch(openFilePath)
    setTabs(prev => {
      const existingTab = prev.find(t => t.filePath === openFilePath)
      if (existingTab) {
        if (existingTab.id !== activeTabIdRef.current) {
          setActiveTabId(existingTab.id)
          if (existingTab.fileType === 'markdown') {
            editorRef.current?.setContent(existingTab.content)
          }
        }
        return prev
      }

      const newTab = createFileTab(openFilePath, fileContent)
      setActiveTabId(newTab.id)
      if (newTab.fileType === 'markdown') {
        requestAnimationFrame(() => editorRef.current?.setContent(fileContent))
      }

      // Replace an untouched empty initial Untitled tab so the tab bar stays tidy
      if (prev.length === 1 && !prev[0].filePath && !prev[0].isDirty && prev[0].content === '') {
        return [newTab]
      }
      return [...prev, newTab]
    })
  }, [])

  // Open binary file in new tab or switch to existing
  const openBinaryFileInTab = useCallback((openFilePath: string, binaryData: string) => {
    void window.electron.file.watch(openFilePath)
    setTabs(prev => {
      const existingTab = prev.find(t => t.filePath === openFilePath)
      if (existingTab) {
        setActiveTabId(existingTab.id)
        return prev
      }

      const newTab = createBinaryFileTab(openFilePath, binaryData)
      setActiveTabId(newTab.id)
      if (prev.length === 1 && !prev[0].filePath && !prev[0].isDirty && prev[0].content === '') {
        return [newTab]
      }
      return [...prev, newTab]
    })
  }, [])

  // Close tab
  const closeTab = useCallback(async (tabId: string) => {
    const tabToClose = tabs.find(t => t.id === tabId)
    if (!tabToClose) return

    if (tabToClose.isDirty) {
      const result = await window.electron.dialog.showMessage({
        type: 'question',
        title: 'Unsaved Changes',
        message: `Do you want to save changes to "${tabToClose.title}"?`,
        buttons: ['Save', "Don't Save", 'Cancel']
      })

      if (result.response === 2) return
      if (result.response === 0) {
        if (tabToClose.binaryData !== undefined && isBinaryFile(tabToClose.fileType) && tabToClose.filePath) {
          await window.electron.file.saveBinary(tabToClose.binaryData, tabToClose.filePath)
        } else if (tabToClose.filePath) {
          await window.electron.file.save(tabToClose.content, tabToClose.filePath)
        } else {
          const saveResult = await window.electron.file.saveAs(tabToClose.content)
          if (!saveResult.success) return
        }
      }
    }

    // Stop watching the closed file and clear any pending disk conflict / diff state
    setDiffTabIds(prev => {
      if (!(tabId in prev)) return prev
      const next = { ...prev }
      delete next[tabId]
      return next
    })
    if (tabToClose.filePath) {
      void window.electron.file.unwatch(tabToClose.filePath)
      setExternalConflicts(prev => {
        if (!(tabToClose.filePath! in prev)) return prev
        const next = { ...prev }
        delete next[tabToClose.filePath!]
        return next
      })
    }

    setTabs(prev => {
      const remaining = prev.filter(t => t.id !== tabId)

      if (tabId === activeTabId && remaining.length > 0) {
        const currentIndex = prev.findIndex(t => t.id === tabId)
        const newIndex = Math.min(currentIndex, remaining.length - 1)
        const nextTab = remaining[newIndex]
        setActiveTabId(nextTab.id)
        if (nextTab.fileType === 'markdown') {
          editorRef.current?.setContent(nextTab.content)
        }
      }

      if (remaining.length === 0) {
        const newTab = createUntitledTab([])
        setActiveTabId(newTab.id)
        editorRef.current?.setContent('')
        return [newTab]
      }

      return remaining
    })
  }, [tabs, activeTabId])

  // Switch to tab
  const switchToTab = useCallback((tabId: string) => {
    const tab = tabs.find(t => t.id === tabId)
    if (tab) {
      setActiveTabId(tabId)
      if (tab.fileType === 'markdown') {
        editorRef.current?.setContent(tab.content)
      }
    }
  }, [tabs])

  const activeFileType = activeTab?.fileType
  const activeContent = activeTab?.content ?? ''
  const isTextTab = activeFileType !== undefined && activeFileType !== 'image' && activeFileType !== 'video'
  const isDiffMode = Boolean(activeTabId && diffTabIds[activeTabId] && isTextTab)

  const toggleActiveTabDiff = useCallback(() => {
    const id = activeTabIdRef.current
    if (!id) return
    const tab = tabsRef.current.find(t => t.id === id)
    if (!tab || tab.fileType === 'image' || tab.fileType === 'video') return
    setDiffTabIds(prev => ({ ...prev, [id]: !prev[id] }))
  }, [])

  const closeActiveTabDiff = useCallback(() => {
    const id = activeTabIdRef.current
    if (!id) return
    setDiffTabIds(prev => {
      if (!prev[id]) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }, [])

  const handleOpenFileInDiff = useCallback(async (targetFilePath: string) => {
    const existingTab = tabsRef.current.find(t => t.filePath === targetFilePath)
    if (existingTab) {
      setActiveTabId(existingTab.id)
      setDiffTabIds(prev => ({ ...prev, [existingTab.id]: true }))
      return
    }
    setDiffTabIds(prev => ({ ...prev, [targetFilePath]: true }))
    const result = await window.electron.file.openPath(targetFilePath)
    if (!result.success) {
      setDiffTabIds(prev => {
        const next = { ...prev }
        delete next[targetFilePath]
        return next
      })
    }
  }, [])

  // Keep word & char counts accurate immediately when opening or switching markdown tabs
  useEffect(() => {
    if (activeFileType !== 'markdown') {
      setWordCount(0)
      setCharCount(0)
      return
    }
    const stripped = activeContent.replace(/^---\n[\s\S]*?\n---\n?/, '').trim()
    const words = stripped ? stripped.split(/\s+/).filter(Boolean).length : 0
    setWordCount(words)
    setCharCount(stripped.length)
  }, [activeTabId, activeFileType, activeContent])

  // Keep Electron main process and web bridge active file path synchronized with the focused tab
  useEffect(() => {
    if (isElectron) {
      void window.electron.file.setCurrentPath(filePath)
    } else {
      setWebActiveFilePath(filePath)
    }
  }, [filePath, isElectron])

  // Apply theme
  useEffect(() => {
    const root = document.documentElement
    const applyTheme = (t: ThemeMode) => {
      if (t === 'system') {
        const isDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches
        root.classList.toggle('dark', isDarkMode)
      } else {
        root.classList.toggle('dark', t === 'dark')
      }
    }

    applyTheme(theme)

    if (theme === 'system') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
      const handler = () => applyTheme('system')
      mediaQuery.addEventListener('change', handler)
      return () => mediaQuery.removeEventListener('change', handler)
    }
  }, [theme])

  // Forward renderer-side errors to the centralized logger
  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      window.electron.logger.log('error', `[window.onerror] ${event.message} at ${event.filename}:${event.lineno}`)
    }
    const handleRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason instanceof Error ? event.reason.stack || event.reason.message : String(event.reason)
      window.electron.logger.log('error', `[unhandledrejection] ${reason}`)
    }
    window.addEventListener('error', handleError)
    window.addEventListener('unhandledrejection', handleRejection)
    return () => {
      window.removeEventListener('error', handleError)
      window.removeEventListener('unhandledrejection', handleRejection)
    }
  }, [])

  // Load saved theme and workspace state
  useEffect(() => {
    const loadState = async () => {
      const [
        launchedWithFile,
        savedTheme,
        savedFolders,
        savedWorkspaceWidth,
        savedWorkspaceHeight,
        savedCollaboratorWidth,
        savedCollaboratorHeight,
        savedSplitSourcePercent,
        savedTerminalHeight,
        savedTerminalOpacity
      ] = await Promise.all([
        window.electron.store.get('_launchedWithFile'),
        window.electron.store.get('theme'),
        window.electron.store.get('workspaceFolders'),
        window.electron.store.get('workspaceWidth'),
        window.electron.store.get('workspaceHeight'),
        window.electron.store.get('collaboratorWidth'),
        window.electron.store.get('collaboratorHeight'),
        window.electron.store.get('splitSourcePercent'),
        window.electron.store.get('terminalHeight'),
        window.electron.store.get('terminalOpacity')
      ])

      if (savedTheme) setTheme(savedTheme as ThemeMode)
      if (launchedWithFile) {
        setShowWorkspace(false)
        setShowCollaborator(false)
      }
      if (savedFolders && Array.isArray(savedFolders)) {
        const loaded = savedFolders as FolderEntry[]
        setFolders(loaded)
        // In web mode, auto-open Welcome.md from the virtual workspace so
        // the browser UI starts with a rich, editable sample document
        if (!isElectron && loaded.some(f => f.path === '/workspace')) {
          window.electron.file.openPath('/workspace/Welcome.md')
        }
      }
      if (typeof savedWorkspaceWidth === 'number') setWorkspaceWidth(savedWorkspaceWidth)
      if (typeof savedWorkspaceHeight === 'number') setWorkspaceHeight(savedWorkspaceHeight)
      if (typeof savedCollaboratorWidth === 'number') setCollaboratorWidth(savedCollaboratorWidth)
      if (typeof savedCollaboratorHeight === 'number') setCollaboratorHeight(savedCollaboratorHeight)
      if (typeof savedSplitSourcePercent === 'number') {
        setCanvasPanelPercent(Math.max(20, Math.min(75, savedSplitSourcePercent)))
      }
      if (typeof savedTerminalHeight === 'number') setTerminalHeight(savedTerminalHeight)
      if (typeof savedTerminalOpacity === 'number') setTerminalOpacity(savedTerminalOpacity)

      setStateLoaded(true)
    }
    loadState()
  }, [isElectron])

  // Persist user preferences only after initial state has finished loading
  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('theme', theme)
  }, [theme, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('showWorkspace', showWorkspace)
  }, [showWorkspace, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('workspaceFolders', folders)
  }, [folders, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('workspaceWidth', workspaceWidth)
  }, [workspaceWidth, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('workspaceHeight', workspaceHeight)
  }, [workspaceHeight, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('collaboratorWidth', collaboratorWidth)
  }, [collaboratorWidth, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('collaboratorHeight', collaboratorHeight)
  }, [collaboratorHeight, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('splitSourcePercent', canvasPanelPercent)
  }, [canvasPanelPercent, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('terminalHeight', terminalHeight)
  }, [terminalHeight, stateLoaded])

  useEffect(() => {
    if (!stateLoaded) return
    window.electron.store.set('terminalOpacity', terminalOpacity)
  }, [terminalOpacity, stateLoaded])

  // Tracks folders the user explicitly removed via X so switching tabs inside
  // them doesn't aggressively re-add a folder the user just dismissed
  const dismissedFoldersRef = useRef<Set<string>>(new Set())

  /**
   * Adds a folder to the workspace, checking if it's inside a git repo.
   */
  const addFolderToWorkspace = useCallback(async (folderPath: string) => {
    dismissedFoldersRef.current.delete(folderPath)
    if (folders.some(f => f.path === folderPath)) {
      return
    }

    const trackRecentFolder = async (resolvedPath: string) => {
      const recent = ((await window.electron.store.get('recentFolders')) as string[] | null) ?? []
      const filtered = recent.filter(f => f !== resolvedPath)
      const updated = [resolvedPath, ...filtered].slice(0, 5)
      window.electron.store.set('recentFolders', updated)
    }

    if (isRemotePath(folderPath)) {
      const conn = await window.electron.ssh.connectFolder({ spec: folderPath })
      if (!conn.success || !conn.path) {
        await window.electron.dialog.showMessage({
          type: 'error',
          title: 'Remote SSH Connection Failed',
          message: conn.error || `Could not reconnect to ${folderPath}`,
          buttons: ['OK']
        })
        return
      }
      const resolvedRemote = conn.gitRoot || conn.path
      const remoteIsGit = Boolean(conn.isGitRepo || conn.gitRoot)
      dismissedFoldersRef.current.delete(resolvedRemote)
      setFolders(prev =>
        prev.some(f => f.path === resolvedRemote)
          ? prev
          : [...prev, { path: resolvedRemote, isGitRepo: remoteIsGit }]
      )
      trackRecentFolder(resolvedRemote)
      return
    }

    const repoAtPath = await window.electron.git.isRepoAtPath(folderPath)
    if (repoAtPath) {
      setFolders(prev => prev.some(f => f.path === folderPath) ? prev : [...prev, { path: folderPath, isGitRepo: true }])
      trackRecentFolder(folderPath)
      return
    }

    const gitRootResult = await window.electron.explorer.getGitRoot(folderPath)
    if (gitRootResult.success && gitRootResult.gitRoot) {
      dismissedFoldersRef.current.delete(gitRootResult.gitRoot)
      setFolders(prev =>
        prev.some(f => f.path === gitRootResult.gitRoot)
          ? prev
          : [...prev, { path: gitRootResult.gitRoot!, isGitRepo: true }]
      )
      trackRecentFolder(gitRootResult.gitRoot)
      return
    }

    setFolders(prev => prev.some(f => f.path === folderPath) ? prev : [...prev, { path: folderPath, isGitRepo: false }])
    trackRecentFolder(folderPath)
  }, [folders])

  const handleFoldersChange = useCallback((nextFolders: FolderEntry[]) => {
    setFolders(prev => {
      const nextPaths = new Set(nextFolders.map(f => f.path))
      for (const oldFolder of prev) {
        if (!nextPaths.has(oldFolder.path)) {
          dismissedFoldersRef.current.add(oldFolder.path)
        }
      }
      for (const nextFolder of nextFolders) {
        dismissedFoldersRef.current.delete(nextFolder.path)
      }
      return nextFolders
    })
  }, [])

  // Check if in git repo when file path changes and auto-add to workspace.
  // Deliberately depends only on [filePath, isElectron] (NOT `folders`) so
  // clicking X to remove a folder from the workspace never immediately re-adds it.
  useEffect(() => {
    let cancelled = false

    if (filePath) {
      window.electron.git.isRepo(filePath).then((repo: boolean) => {
        if (!cancelled) setIsGitRepo(repo)
      })

      // Skip auto-adding synthetic browser picked paths
      if (!isElectron && filePath.startsWith('/picked/')) return

      const isDismissed = (dir: string) =>
        Array.from(dismissedFoldersRef.current).some(d => isPathInsideFolder(dir, d))

      window.electron.explorer.getGitRoot(filePath).then((result: { success: boolean; gitRoot?: string | null }) => {
        if (cancelled) return
        if (result.success && result.gitRoot) {
          const root = result.gitRoot
          if (isDismissed(root)) return
          setFolders(prev => prev.some(f => f.path === root) ? prev : [...prev, { path: root, isGitRepo: true }])
        } else {
          const parentDir = getParentWorkspacePath(filePath)
          if (!parentDir || isDismissed(parentDir)) return
          setFolders(prev => {
            const alreadyCovered = prev.some(f => isPathInsideFolder(parentDir, f.path))
            return alreadyCovered ? prev : [...prev, { path: parentDir, isGitRepo: false }]
          })
        }
      })
    } else {
      setIsGitRepo(false)
      setBehindCount(0)
    }

    return () => {
      cancelled = true
    }
  }, [filePath, isElectron])

  const checkForUpdates = useCallback(async () => {
    if (!isGitRepo || !filePath) return

    try {
      await window.electron.git.fetch(filePath)
      const status = await window.electron.git.status(filePath)
      if (status) {
        setBehindCount(status.behind)
      }
    } catch {
      // Silently ignore fetch errors
    }
  }, [isGitRepo, filePath])

  useEffect(() => {
    if (!isGitRepo || !filePath) return

    checkForUpdates()
    const interval = setInterval(checkForUpdates, 2 * 60 * 1000)
    return () => clearInterval(interval)
  }, [isGitRepo, filePath, checkForUpdates])

  const handlePull = useCallback(async () => {
    setIsPulling(true)

    try {
      const result = await window.electron.git.pullWithConflictDetection(filePath ?? undefined)

      if (!result.success) {
        await window.electron.dialog.showMessage({
          type: 'error',
          title: 'Pull Failed',
          message: result.error || 'Failed to pull updates',
          buttons: ['OK']
        })
        return
      }

      if (result.hasConflicts && result.content) {
        const conflict = parseConflicts(result.content, filePath || '')
        if (conflict.sections.length > 0) {
          setActiveConflict(conflict)
        } else {
          await window.electron.dialog.showMessage({
            type: 'warning',
            title: 'Merge Conflict',
            message: 'There was a merge conflict but it could not be parsed. Please resolve it manually.',
            buttons: ['OK']
          })
        }
      } else if (result.content && activeTabId) {
        updateTabContent(activeTabId, result.content, false)
        editorRef.current?.setContent(result.content)
        markTabSaved(activeTabId, result.content)
        setBehindCount(0)
      }
    } catch (err) {
      await window.electron.dialog.showMessage({
        type: 'error',
        title: 'Error',
        message: String(err),
        buttons: ['OK']
      })
    } finally {
      setIsPulling(false)
    }
  }, [filePath, activeTabId, updateTabContent, markTabSaved])

  const handleConflictResolved = useCallback(async (resolvedContent: string) => {
    try {
      const result = await window.electron.git.writeResolution(resolvedContent, filePath ?? undefined)

      if (result.success && activeTabId) {
        updateTabContent(activeTabId, resolvedContent, false)
        editorRef.current?.setContent(resolvedContent)
        markTabSaved(activeTabId, resolvedContent)
        setActiveConflict(null)
        setBehindCount(0)

        const commitResult = await window.electron.dialog.showMessage({
          type: 'question',
          title: 'Merge Complete',
          message: 'Conflicts resolved successfully. Would you like to commit the merge now?',
          buttons: ['Commit', 'Later']
        })

        if (commitResult.response === 0) {
          setShowGitPanel(true)
        }
      } else {
        await window.electron.dialog.showMessage({
          type: 'error',
          title: 'Error',
          message: result.error || 'Failed to save resolved content',
          buttons: ['OK']
        })
      }
    } catch (err) {
      await window.electron.dialog.showMessage({
        type: 'error',
        title: 'Error',
        message: String(err),
        buttons: ['OK']
      })
    }
  }, [filePath, activeTabId, updateTabContent, markTabSaved])

  const handleConflictCancel = useCallback(async () => {
    const result = await window.electron.dialog.showMessage({
      type: 'question',
      title: 'Cancel Merge',
      message: 'Are you sure you want to cancel? This will abort the merge and restore your previous version.',
      buttons: ['Cancel Merge', 'Continue Resolving']
    })

    if (result.response === 0) {
      try {
        await window.electron.git.abortMerge(filePath ?? undefined)
        const fileResult = await window.electron.git.readCurrentFile(filePath ?? undefined)
        if (fileResult.success && fileResult.content !== undefined && activeTabId) {
          updateTabContent(activeTabId, fileResult.content, false)
          editorRef.current?.setContent(fileResult.content)
        }
        setActiveConflict(null)
        checkForUpdates()
      } catch (err) {
        await window.electron.dialog.showMessage({
          type: 'error',
          title: 'Error',
          message: String(err),
          buttons: ['OK']
        })
      }
    }
  }, [filePath, checkForUpdates, activeTabId, updateTabContent])

  // Handle file operations from main process / web bridge
  useEffect(() => {
    const unsubNew = window.electron.file.onNew(() => {
      createNewTab()
    })

    const unsubOpened = window.electron.file.onOpened((data: { content: string; filePath: string }) => {
      openFileInTab(data.filePath, data.content)
    })

    const unsubBinaryOpened = window.electron.file.onBinaryOpened((data: { data: string; filePath: string }) => {
      openBinaryFileInTab(data.filePath, data.data)
    })

    const unsubRequestContent = window.electron.file.onRequestContent(async () => {
      const currentTabId = activeTabIdRef.current
      const currentTab = tabsRef.current.find(t => t.id === currentTabId)
      if (!currentTab) return
      if (currentTab.binaryData !== undefined && isBinaryFile(currentTab.fileType) && currentTab.filePath) {
        const result = await window.electron.file.saveBinary(currentTab.binaryData, currentTab.filePath)
        if (result.success) {
          markTabSaved(currentTab.id, undefined, undefined, currentTab.binaryData)
        }
        return
      }
      const currentContent = editorRef.current?.getContent() ?? currentTab.content
      const result = await window.electron.file.save(currentContent, currentTab.filePath ?? undefined)
      if (result.success) {
        markTabSaved(currentTab.id, currentContent, result.filePath && !currentTab.filePath ? result.filePath : undefined)
      }
    })

    const unsubExternalChange = window.electron.file.onExternalChange((event: {
      filePath?: string
      content?: string
      data?: string
      isBinary?: boolean
    }) => {
      const changedPath = event.filePath
      const targetTab = changedPath
        ? tabsRef.current.find(t => t.filePath === changedPath)
        : tabsRef.current.find(t => t.id === activeTabIdRef.current)

      if (!targetTab) return

      // Live-update binary files (images/videos) immediately when clean
      if (event.isBinary && event.data !== undefined) {
        if (!targetTab.isDirty || event.data === targetTab.binaryData) {
          setTabs(prev => prev.map(tab =>
            tab.id === targetTab.id
              ? { ...tab, binaryData: event.data, savedBinaryData: event.data, isDirty: false }
              : tab
          ))
          if (targetTab.id === activeTabIdRef.current) {
            flashLiveSyncNotice()
          }
        }
        return
      }

      const externalContent = event.content
      if (externalContent === undefined) return

      // Ignore no-op updates where disk already matches editor content
      if (externalContent === targetTab.content) {
        setTabs(prev => prev.map(tab =>
          tab.id === targetTab.id ? { ...tab, savedContent: externalContent, isDirty: false } : tab
        ))
        if (targetTab.filePath) {
          setExternalConflicts(prev => {
            if (!(targetTab.filePath! in prev)) return prev
            const next = { ...prev }
            delete next[targetTab.filePath!]
            return next
          })
        }
        return
      }

      // If the tab has no unsaved local edits, silently reload in real time
      if (!targetTab.isDirty) {
        setTabs(prev => prev.map(tab =>
          tab.id === targetTab.id
            ? { ...tab, content: externalContent, savedContent: externalContent, isDirty: false }
            : tab
        ))
        if (targetTab.id === activeTabIdRef.current) {
          if (targetTab.fileType === 'markdown') {
            editorRef.current?.setContent(externalContent, { preserveScroll: true })
          }
          flashLiveSyncNotice()
        }
        return
      }

      // Tab has unsaved local edits: queue a non-blocking banner instead of overwriting user typing
      if (targetTab.filePath) {
        setExternalConflicts(prev => ({ ...prev, [targetTab.filePath!]: externalContent }))
      }
    })

    return () => {
      unsubNew()
      unsubOpened()
      unsubBinaryOpened()
      unsubRequestContent()
      unsubExternalChange()
    }
  }, [createNewTab, openFileInTab, openBinaryFileInTab, markTabSaved, flashLiveSyncNotice])

  const handleImport = useCallback(async () => {
    await window.electron.converter.importWithDialog()
  }, [])

  const importUrlToTab = useCallback(async (url: string) => {
    const tabId = `url-import-${Date.now()}`
    const loadingTab: Tab = {
      id: tabId,
      filePath: null,
      title: 'Importing...',
      content: `Importing ${url}...`,
      savedContent: '',
      isDirty: false,
      fileType: 'markdown' as const
    }
    setTabs(prev => [...prev, loadingTab])
    setActiveTabId(tabId)

    const result = await window.electron.converter.importUrl(url)
    if (result.success && result.markdown) {
      setTabs(prev => prev.map(t => t.id === tabId ? {
        ...t,
        title: result.title || 'Imported Page',
        content: result.markdown!,
        isDirty: true
      } : t))
    } else {
      setTabs(prev => prev.filter(t => t.id !== tabId))
    }
  }, [])

  const handleImportUrl = useCallback(async (url: string) => {
    setShowUrlImport(false)
    await importUrlToTab(url)
  }, [importUrlToTab])

  const handleExport = useCallback(async (format: 'docx' | 'odt' | 'html') => {
    const currentContent = editorRef.current?.getContent() ?? content
    await window.electron.converter.exportFile(currentContent, format)
  }, [content])

  // Handle menu events
  useEffect(() => {
    const unsubTheme = window.electron.menu.onToggleTheme(setTheme)
    const unsubSplit = window.electron.menu.onToggleSplitView(() => editorRef.current?.toggleSource())
    const unsubPalette = window.electron.menu.onOpenCommandPalette(() => setShowCommandPalette(true))
    const unsubExplorer = window.electron.menu.onToggleWorkspace(() => setShowWorkspace(v => !v))
    const unsubOpenFolder = window.electron.explorer.onOpenFolder((data: { path: string }) => {
      addFolderToWorkspace(data.path)
      setShowWorkspace(true)
    })
    const unsubAddComment = window.electron.menu.onAddComment(() => {
      editorRef.current?.addComment()
    })
    const unsubToggleComments = window.electron.menu.onToggleComments(() => {
      editorRef.current?.toggleComments()
    })
    const unsubShowEdits = window.electron.menu.onToggleShowEdits(() => setShowEdits(v => !v))
    const unsubOpenSettings = window.electron.menu.onOpenSettings(() => {
      setShowSettings(true)
    })
    const unsubToggleTerminal = window.electron.menu.onToggleTerminal(() => {
      setShowTerminal(v => !v)
    })
    const unsubToggleCollaborator = window.electron.menu.onToggleCollaborator(() => {
      setShowCollaborator(v => !v)
    })

    const unsubImport = window.electron.converter.onImport(handleImport)
    const unsubImportUrl = window.electron.converter.onImportUrl(() => setShowUrlImport(true))
    const unsubExportDocx = window.electron.converter.onExportDocx(() => handleExport('docx'))
    const unsubExportOdt = window.electron.converter.onExportOdt(() => handleExport('odt'))
    const unsubExportHtml = window.electron.converter.onExportHtml(() => handleExport('html'))

    return () => {
      unsubTheme()
      unsubSplit()
      unsubPalette()
      unsubExplorer()
      unsubOpenFolder()
      unsubAddComment()
      unsubToggleComments()
      unsubShowEdits()
      unsubOpenSettings()
      unsubToggleTerminal()
      unsubToggleCollaborator()
      unsubImport()
      unsubImportUrl()
      unsubExportDocx()
      unsubExportOdt()
      unsubExportHtml()
    }
  }, [addFolderToWorkspace, handleImport, handleImportUrl, handleExport])

  const handleSaveAs = useCallback(async () => {
    const currentContent = editorRef.current?.getContent() ?? content
    const result = await window.electron.file.saveAs(currentContent)
    if (result.success && result.filePath && activeTabId) {
      markTabSaved(activeTabId, currentContent, result.filePath)
    }
  }, [content, activeTabId, markTabSaved])

  const handleOpenFolder = useCallback(async () => {
    const result = await window.electron.explorer.openFolder()
    if (result.success && result.path) {
      addFolderToWorkspace(result.path)
      setShowWorkspace(true)
    }
  }, [addFolderToWorkspace])

  const handleSave = useCallback(async () => {
    if (activeTab?.binaryData !== undefined && isBinaryFile(activeTab.fileType) && filePath && activeTabId) {
      const result = await window.electron.file.saveBinary(activeTab.binaryData, filePath)
      if (result.success) {
        markTabSaved(activeTabId, undefined, undefined, activeTab.binaryData)
      }
      return
    }

    const currentContent = editorRef.current?.getContent() ?? content
    if (filePath) {
      const result = await window.electron.file.save(currentContent, filePath)
      if (result.success && activeTabId) {
        markTabSaved(activeTabId, currentContent)
        setExternalConflicts(prev => {
          if (!(filePath in prev)) return prev
          const next = { ...prev }
          delete next[filePath]
          return next
        })
      }
    } else {
      const result = await window.electron.file.saveAs(currentContent)
      if (result.success && result.filePath && activeTabId) {
        markTabSaved(activeTabId, currentContent, result.filePath)
        void window.electron.file.watch(result.filePath)
      }
    }
  }, [activeTab, content, filePath, activeTabId, markTabSaved])

  const handleLoadExternalVersion = useCallback(() => {
    if (!filePath || !activeTabId) return
    const diskContent = externalConflicts[filePath]
    if (diskContent === undefined) return

    setTabs(prev => prev.map(tab =>
      tab.id === activeTabId
        ? { ...tab, content: diskContent, savedContent: diskContent, isDirty: false }
        : tab
    ))
    if (activeTab?.fileType === 'markdown') {
      editorRef.current?.setContent(diskContent, { preserveScroll: true })
    }
    setExternalConflicts(prev => {
      const next = { ...prev }
      delete next[filePath]
      return next
    })
    flashLiveSyncNotice()
  }, [filePath, activeTabId, activeTab?.fileType, externalConflicts, flashLiveSyncNotice])

  const handleDismissExternalConflict = useCallback(() => {
    if (!filePath) return
    setExternalConflicts(prev => {
      const next = { ...prev }
      delete next[filePath]
      return next
    })
  }, [filePath])

  // Handle keyboard shortcuts (including ones normally fired by Electron's native menu in web mode)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return

      // Ctrl+P - Command palette
      if (e.key === 'p') {
        e.preventDefault()
        setShowCommandPalette(true)
      }
      // Ctrl+S - Save (always handled in web mode; ProseMirror handles it in markdown too)
      if (!e.shiftKey && e.key === 's' && !isElectron) {
        e.preventDefault()
        handleSave()
      }
      // Ctrl+Shift+S - Save As
      if (e.shiftKey && (e.key === 'S' || e.key === 's')) {
        e.preventDefault()
        handleSaveAs()
      }
      // Ctrl+O - Open file (web mode fallback for native menu)
      if (!e.shiftKey && e.key === 'o' && !isElectron) {
        e.preventDefault()
        window.electron.file.open()
      }
      // Ctrl+\ - Toggle Source Canvas panel (Markdown or HTML)
      if (e.key === '\\') {
        e.preventDefault()
        editorRef.current?.toggleSource()
      }
      // Ctrl+B - Toggle workspace (only when focus isn't inside ProseMirror, where Ctrl+B is bold)
      if (!e.shiftKey && e.key === 'b') {
        const target = e.target as HTMLElement | null
        if (!target?.closest('.ProseMirror')) {
          e.preventDefault()
          setShowWorkspace(v => !v)
        }
      }
      // Ctrl+T - New tab
      if (!e.shiftKey && e.key === 't') {
        e.preventDefault()
        createNewTab()
      }
      // Ctrl+W - Close tab
      if (!e.shiftKey && e.key === 'w') {
        e.preventDefault()
        if (activeTabId) {
          closeTab(activeTabId)
        }
      }
      // Ctrl+, - Open settings
      if (e.key === ',') {
        e.preventDefault()
        setShowSettings(true)
      }
      // Ctrl+Shift+T - Toggle terminal (desktop only)
      if (e.shiftKey && (e.key === 'T' || e.key === 't') && isElectron) {
        e.preventDefault()
        setShowTerminal(v => !v)
      }
      // Ctrl+Shift+A - Add folder to workspace
      if (e.shiftKey && (e.key === 'A' || e.key === 'a')) {
        e.preventDefault()
        handleOpenFolder()
      }
      // Ctrl+Alt+D - Toggle editable Diff view (HEAD vs Working Copy)
      if (e.altKey && (e.key === 'D' || e.key === 'd')) {
        e.preventDefault()
        toggleActiveTabDiff()
      }
      // Ctrl+Shift+D - Toggle Show Edits
      if (e.shiftKey && (e.key === 'D' || e.key === 'd')) {
        e.preventDefault()
        setShowEdits(v => !v)
      }
      // Ctrl+Shift+C - Toggle Markus Collaborator panel
      if (e.shiftKey && (e.key === 'C' || e.key === 'c')) {
        e.preventDefault()
        setShowCollaborator(v => !v)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleSave, handleSaveAs, createNewTab, closeTab, activeTabId, handleOpenFolder, toggleActiveTabDiff, isElectron])

  const handleOpenFileFromExplorer = useCallback(async (openFilePath: string) => {
    const existingTab = tabsRef.current.find(t => t.filePath === openFilePath)
    if (existingTab) {
      setActiveTabId(existingTab.id)
      setDiffTabIds(prev => {
        if (!prev[existingTab.id]) return prev
        const next = { ...prev }
        delete next[existingTab.id]
        return next
      })
      if (existingTab.fileType === 'markdown') {
        editorRef.current?.setContent(existingTab.content)
      }
      return
    }
    await window.electron.file.openPath(openFilePath)
  }, [])

  // Handle drag and drop (works in both Electron with native paths and Web with File API)
  useEffect(() => {
    const IMPORTABLE_EXTENSIONS = ['.docx', '.doc', '.odt', '.pdf']

    const handleDrop = async (e: DragEvent) => {
      if (e.defaultPrevented) return
      e.preventDefault()
      e.stopPropagation()

      const droppedUrl = extractDroppedUrl(e.dataTransfer)
      if (droppedUrl) {
        await importUrlToTab(droppedUrl)
        return
      }

      const items = Array.from(e.dataTransfer?.files || [])
      if (items.length === 0) return

      const firstItem = items[0] as File & { path?: string }
      const droppedPath = firstItem.path

      // Web browser fallback: File objects don't expose `.path`, so read them directly
      if (!droppedPath) {
        const virtualPath = `/workspace/${firstItem.name}`
        if (isBinaryFile(getFileType(firstItem.name))) {
          const base64 = await readFileAsBase64(firstItem)
          openBinaryFileInTab(virtualPath, base64)
        } else {
          const text = await firstItem.text()
          openFileInTab(virtualPath, text)
        }
        return
      }

      const ext = '.' + (droppedPath.split('.').pop() || '').toLowerCase()
      if (IMPORTABLE_EXTENSIONS.includes(ext)) {
        const basename = droppedPath.split('/').pop() || droppedPath
        const result = await window.electron.dialog.showMessage({
          type: 'question',
          title: 'Convert to Markdown?',
          message: `Convert "${basename}" to Markdown?`,
          buttons: ['Convert', 'Cancel']
        })
        if (result.response === 0) {
          await window.electron.converter.importFile(droppedPath)
        }
        return
      }

      const fileType = getFileType(droppedPath)
      const isSupported = isSupportedFile(fileType)

      if (isSupported) {
        await window.electron.file.openPath(droppedPath)
      } else {
        const gitResult = await window.electron.explorer.getGitRoot(droppedPath)
        if (gitResult.success && gitResult.gitRoot) {
          addFolderToWorkspace(gitResult.gitRoot)
          setShowWorkspace(true)
        }
      }
    }

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
    }

    document.addEventListener('drop', handleDrop)
    document.addEventListener('dragover', handleDragOver)

    return () => {
      document.removeEventListener('drop', handleDrop)
      document.removeEventListener('dragover', handleDragOver)
    }
  }, [addFolderToWorkspace, importUrlToTab, openBinaryFileInTab, openFileInTab])

  const handleContentChange = useCallback((newContent: string, newWordCount: number, newCharCount: number) => {
    const targetTabId = activeTabIdRef.current
    if (targetTabId) {
      updateTabContent(targetTabId, newContent)
    }
    setWordCount(newWordCount)
    setCharCount(newCharCount)
  }, [updateTabContent])

  const handleBinaryChange = useCallback((newBinaryData: string) => {
    const targetTabId = activeTabIdRef.current
    if (targetTabId) {
      updateTabBinaryData(targetTabId, newBinaryData)
    }
  }, [updateTabBinaryData])

  useEffect(() => {
    return () => {
      if (liveSyncTimerRef.current) clearTimeout(liveSyncTimerRef.current)
    }
  }, [])

  // Auto-open the Collaborator panel whenever a comment or selection is sent to Markus
  useEffect(() => {
    const unsubComment = onCommentToCollaborator(() => setShowCollaborator(true))
    const unsubSelection = onSelectionToCollaborator(() => setShowCollaborator(true))
    return () => {
      unsubComment()
      unsubSelection()
    }
  }, [])

  const workspaceFolderPaths = useMemo(() => folders.map(f => f.path), [folders])

  // Extract open margin comments from the active markdown tab for CollaboratorPanel
  const openComments = useMemo<DocumentCommentInput[]>(() => {
    if (activeFileType !== 'markdown' || !activeContent) return []
    const { cleaned, comments } = extractComments(activeContent)
    return comments
      .filter(c => c.thread.entries.length > 0)
      .map(c => ({
        id: c.thread.id,
        highlightedText: cleaned.slice(c.startOffset, c.endOffset),
        entries: c.thread.entries,
        filePath
      }))
  }, [activeFileType, activeContent, filePath])

  const commands = [
    { id: 'newTab', label: 'New Tab', shortcut: 'Ctrl+T', action: createNewTab },
    { id: 'closeTab', label: 'Close Tab', shortcut: 'Ctrl+W', action: () => activeTabId && closeTab(activeTabId) },
    { id: 'open', label: 'Open File', shortcut: 'Ctrl+O', action: () => window.electron.file.open() },
    { id: 'openFolder', label: 'Open Folder', shortcut: 'Ctrl+Shift+A', action: handleOpenFolder },
    ...(isElectron ? [
      { id: 'openRemoteFolder', label: 'Open Remote Folder (SSH)...', action: () => { setShowWorkspace(true); setShowRemoteDialog(true) } }
    ] : []),
    { id: 'save', label: 'Save', shortcut: 'Ctrl+S', action: handleSave },
    { id: 'saveAs', label: 'Save As...', shortcut: 'Ctrl+Shift+S', action: handleSaveAs },
    { id: 'workspace', label: 'Toggle Workspace', shortcut: 'Ctrl+B', action: () => setShowWorkspace(v => !v) },
    { id: 'collaborator', label: 'Toggle Markus Collaborator', shortcut: 'Ctrl+Shift+C', action: () => setShowCollaborator(v => !v) },
    { id: 'split', label: 'Toggle Source View', shortcut: 'Ctrl+\\', action: () => editorRef.current?.toggleSource() },
    ...(isTextTab ? [
      { id: 'toggleDiff', label: 'Toggle Diff View (HEAD vs Working Copy)', shortcut: 'Ctrl+Alt+D', action: toggleActiveTabDiff }
    ] : []),
    { id: 'theme-light', label: 'Light Theme', action: () => setTheme('light') },
    { id: 'theme-dark', label: 'Dark Theme', action: () => setTheme('dark') },
    { id: 'theme-system', label: 'System Theme', action: () => setTheme('system') },
    { id: 'addComment', label: 'Add Comment', shortcut: 'Ctrl+Alt+M', action: () => editorRef.current?.addComment() },
    { id: 'toggleComments', label: 'Toggle Comments', action: () => editorRef.current?.toggleComments() },
    { id: 'toggleMetadata', label: 'Toggle Metadata', action: () => editorRef.current?.toggleMetadata() },
    { id: 'settings', label: 'Settings', shortcut: 'Ctrl+,', action: () => setShowSettings(true) },
    { id: 'exportHtml', label: 'Export as HTML', action: () => handleExport('html') },
    ...(isElectron ? [
      { id: 'terminal', label: 'Toggle Terminal', shortcut: 'Ctrl+Shift+T', action: () => setShowTerminal(v => !v) },
      { id: 'import', label: 'Import Document...', shortcut: 'Ctrl+Shift+I', action: handleImport },
      { id: 'importUrl', label: 'Import from URL...', shortcut: 'Ctrl+Shift+U', action: () => setShowUrlImport(true) },
      { id: 'exportDocx', label: 'Export as Word Document', action: () => handleExport('docx') },
      { id: 'exportOdt', label: 'Export as OpenDocument', action: () => handleExport('odt') }
    ] : []),
    ...(isGitRepo ? [
      { id: 'git', label: 'Git Panel', action: () => setShowGitPanel(v => !v) }
    ] : [])
  ]

  return (
    <div className="h-screen flex flex-col bg-background text-foreground">
      {/* Warning banner when file is behind remote */}
      {isGitRepo && (
        <ConflictBanner
          behind={behindCount}
          onPull={handlePull}
          isPulling={isPulling}
        />
      )}

      {/* Unified top navigation & tab bar */}
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onTabClick={switchToTab}
        onTabClose={closeTab}
        onNewTab={createNewTab}
        showWorkspace={showWorkspace}
        onToggleWorkspace={() => setShowWorkspace(v => !v)}
        isVertical={isVertical}
        isDirty={isDirty}
        isMarkdownTab={activeTab?.fileType === 'markdown'}
        canToggleSource={activeTab?.fileType === 'markdown' || activeTab?.fileType === 'html'}
        canToggleMetadata={activeTab?.fileType === 'markdown' || activeTab?.fileType === 'image'}
        onToggleSource={() => editorRef.current?.toggleSource()}
        theme={theme}
        onThemeChange={setTheme}
        onSave={handleSave}
        onSaveAs={handleSaveAs}
        onOpenFile={() => window.electron.file.open()}
        onOpenFolder={handleOpenFolder}
        onOpenRemoteFolder={isElectron ? () => { setShowWorkspace(true); setShowRemoteDialog(true) } : undefined}
        canToggleDiff={isTextTab && (isGitRepo || !isElectron)}
        showDiff={isDiffMode}
        onToggleDiff={toggleActiveTabDiff}
        onOpenCommandPalette={() => setShowCommandPalette(true)}
        onOpenSettings={() => setShowSettings(true)}
        showTerminal={showTerminal}
        onToggleTerminal={() => setShowTerminal(v => !v)}
        showCollaborator={showCollaborator}
        onToggleCollaborator={() => setShowCollaborator(v => !v)}
        isElectron={isElectron}
        onImportDocument={handleImport}
        onImportUrl={() => setShowUrlImport(true)}
        onExport={handleExport}
        onToggleComments={() => editorRef.current?.toggleComments()}
        onToggleMetadata={() => editorRef.current?.toggleMetadata()}
      />

      {/* Non-blocking banner when disk changed while current tab has unsaved local edits */}
      {filePath && filePath in externalConflicts && (
        <div className="flex items-center justify-between gap-3 px-4 py-2 bg-amber-500/12 border-b border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="truncate">
              <strong>{activeTab?.title}</strong> was updated on disk while you have unsaved edits.
            </span>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              onClick={handleLoadExternalVersion}
              className="px-2.5 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 font-medium transition-colors"
            >
              Load Disk Version
            </button>
            <button
              onClick={handleDismissExternalConflict}
              className="px-2.5 py-1 rounded-md border border-amber-500/40 hover:bg-amber-500/15 font-medium transition-colors"
            >
              Keep My Edits
            </button>
          </div>
        </div>
      )}

      {/* Quake-style dropdown terminal — Electron desktop only */}
      {isElectron && (
        <QuakeTerminal
          visible={showTerminal}
          height={terminalHeight}
          onHeightChange={setTerminalHeight}
          opacity={terminalOpacity}
          onToggle={() => setShowTerminal(v => !v)}
          cwd={findEnclosingFolder(filePath, workspaceFolderPaths) || folders[0]?.path}
        />
      )}

      <main className={cn('flex-1 flex overflow-hidden', isVertical && 'flex-col')}>
        {/* Workspace sidebar */}
        {showWorkspace && (
          <>
            <div
              className={cn(
                'flex flex-col flex-shrink-0 overflow-hidden',
                isVertical ? 'border-b border-border/80' : 'border-r border-border/80'
              )}
              style={isVertical ? { height: workspaceDimension } : { width: workspaceDimension }}
            >
              <Workspace
                folders={folders}
                onFoldersChange={handleFoldersChange}
                onAddFolder={addFolderToWorkspace}
                onOpenFile={handleOpenFileFromExplorer}
                onOpenFileDiff={handleOpenFileInDiff}
                activeFilePath={filePath}
                onConflict={(conflictContent) => {
                  const conflict = parseConflicts(conflictContent, filePath || '')
                  if (conflict.sections.length > 0) {
                    setActiveConflict(conflict)
                  }
                }}
                showEdits={showEdits}
                onToggleShowEdits={setShowEdits}
                showRemoteDialogExternal={showRemoteDialog}
                onRemoteDialogExternalClose={() => setShowRemoteDialog(false)}
              />
            </div>
            {/* Resize handle */}
            <div
              className={cn(
                'hover:bg-primary/40 active:bg-primary transition-colors flex-shrink-0',
                isVertical ? 'h-1 cursor-row-resize' : 'w-1 cursor-col-resize',
                isResizing && 'bg-primary'
              )}
              onMouseDown={(e) => {
                e.preventDefault()
                setIsResizing(true)
                const startPos = isVertical ? e.clientY : e.clientX
                const startSize = workspaceDimension

                const handleMouseMove = (moveEvent: MouseEvent) => {
                  const currentPos = isVertical ? moveEvent.clientY : moveEvent.clientX
                  const [min, max] = isVertical ? [120, 420] : [180, 480]
                  const newSize = Math.max(min, Math.min(max, startSize + currentPos - startPos))
                  setWorkspaceDimension(newSize)
                }

                const handleMouseUp = () => {
                  setIsResizing(false)
                  document.removeEventListener('mousemove', handleMouseMove)
                  document.removeEventListener('mouseup', handleMouseUp)
                }

                document.addEventListener('mousemove', handleMouseMove)
                document.addEventListener('mouseup', handleMouseUp)
              }}
            />
          </>
        )}

        {/* Editor/Viewer — hosts its own unified Canvas sidepanel (Source / Comments) */}
        {activeTab && (
          <div className="flex-1 flex flex-col overflow-hidden min-w-0">
            <div className="flex-1 overflow-hidden">
              <FileViewer
                ref={editorRef}
                tab={activeTab}
                onContentChange={handleContentChange}
                onBinaryChange={handleBinaryChange}
                onSave={handleSave}
                commentAuthor={commentAuthor}
                showEdits={showEdits}
                diffMode={isDiffMode}
                onCloseDiffMode={closeActiveTabDiff}
                canvasPanelPercent={canvasPanelPercent}
                onCanvasPanelPercentChange={setCanvasPanelPercent}
              />
            </div>
          </div>
        )}

        {/* Markus Collaborator panel (DeepSeek Harness ACP + Verifier Subagent) */}
        {showCollaborator && (
          <>
            <div
              className={cn(
                'hover:bg-primary/40 active:bg-primary transition-colors flex-shrink-0',
                isVertical ? 'h-1 cursor-row-resize' : 'w-1 cursor-col-resize',
                isResizingCollaborator && 'bg-primary'
              )}
              onMouseDown={(e) => {
                e.preventDefault()
                setIsResizingCollaborator(true)
                const startPos = isVertical ? e.clientY : e.clientX
                const startSize = collaboratorDimension

                const handleMouseMove = (moveEvent: MouseEvent) => {
                  const currentPos = isVertical ? moveEvent.clientY : moveEvent.clientX
                  const [min, max] = isVertical ? [180, 500] : [280, 620]
                  const newSize = Math.max(min, Math.min(max, startSize - (currentPos - startPos)))
                  setCollaboratorDimension(newSize)
                }

                const handleMouseUp = () => {
                  setIsResizingCollaborator(false)
                  document.removeEventListener('mousemove', handleMouseMove)
                  document.removeEventListener('mouseup', handleMouseUp)
                }

                document.addEventListener('mousemove', handleMouseMove)
                document.addEventListener('mouseup', handleMouseUp)
              }}
            />
            <div
              className={cn(
                'flex flex-col flex-shrink-0 overflow-hidden',
                isVertical ? 'border-t border-border/80' : 'border-l border-border/80'
              )}
              style={isVertical ? { height: collaboratorDimension } : { width: collaboratorDimension }}
            >
              <CollaboratorPanel
                workspaceFolders={workspaceFolderPaths}
                activeFilePath={filePath}
                activeFileIsDirty={isDirty}
                openComments={openComments}
                onOpenFile={handleOpenFileFromExplorer}
                onOpenSettings={() => setShowSettings(true)}
              />
            </div>
          </>
        )}
      </main>

      <StatusBar
        wordCount={wordCount}
        charCount={charCount}
        isDirty={isDirty}
        filePath={filePath}
        fileType={activeTab?.fileType}
        isGitRepo={isGitRepo}
        isElectron={isElectron}
        liveSyncNotice={liveSyncNotice}
        onGitClick={() => setShowGitPanel(true)}
      />

      <CommandPalette
        open={showCommandPalette}
        onOpenChange={setShowCommandPalette}
        commands={commands}
      />

      {showGitPanel && (
        <GitPanel
          open={showGitPanel}
          onOpenChange={setShowGitPanel}
          repoPath={filePath}
        />
      )}

      <SettingsView
        open={showSettings}
        onOpenChange={setShowSettings}
        theme={theme}
        onThemeChange={setTheme}
        isElectron={isElectron}
      />

      <UrlInputDialog
        isOpen={showUrlImport}
        onSubmit={handleImportUrl}
        onClose={() => setShowUrlImport(false)}
      />

      {/* Conflict resolver modal */}
      {activeConflict && (
        <ConflictResolver
          conflict={activeConflict}
          onResolve={handleConflictResolved}
          onCancel={handleConflictCancel}
        />
      )}

      {/* Browser-mode in-app modal dialogs */}
      <WebDialog />
    </div>
  )
}

export default App
