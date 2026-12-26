/**
 * Multi-Directory Watcher
 *
 * Watches multiple local AND remote SSH workspace folders simultaneously
 * (`Map<dirPath, ...>`) without folders clobbering each other's watchers.
 * Emits `{ dirPath }` on `explorer:directoryChanged` so only the affected
 * `FolderPanel` refreshes.
 */

import chokidar, { FSWatcher } from 'chokidar'
import { BrowserWindow, IpcMain } from 'electron'
import { isRemotePath } from './ssh/remotePath'
import {
  watchRemoteDirectory,
  unwatchRemoteDirectory,
  stopRemoteDirectoryWatcher
} from './ssh/sshWatcher'

interface LocalDirWatcher {
  watcher: FSWatcher
  debounceTimer: NodeJS.Timeout | null
}

const localWatchers = new Map<string, LocalDirWatcher>()
const DEBOUNCE_DELAY = 300

/**
 * Starts watching a local or remote SSH directory for changes.
 * Safe to call for multiple directories simultaneously.
 */
export function watchDirectory(dirPath: string, window: BrowserWindow) {
  if (!dirPath) return

  if (isRemotePath(dirPath)) {
    watchRemoteDirectory(dirPath, window)
    return
  }

  if (localWatchers.has(dirPath)) {
    return
  }

  const watcher = chokidar.watch(dirPath, {
    persistent: true,
    ignoreInitial: true,
    ignored: [
      /(^|[/\\])\../,
      '**/node_modules/**',
      '**/.git/**'
    ],
    awaitWriteFinish: {
      stabilityThreshold: 200,
      pollInterval: 100
    },
    depth: 10
  })

  const entry: LocalDirWatcher = { watcher, debounceTimer: null }
  localWatchers.set(dirPath, entry)

  const notifyChange = () => {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer)
    }

    entry.debounceTimer = setTimeout(() => {
      if (window && !window.isDestroyed()) {
        window.webContents.send('explorer:directoryChanged', { dirPath })
      }
      entry.debounceTimer = null
    }, DEBOUNCE_DELAY)
  }

  watcher.on('add', notifyChange)
  watcher.on('unlink', notifyChange)
  watcher.on('addDir', notifyChange)
  watcher.on('unlinkDir', notifyChange)
}

/**
 * Stops watching a single directory (or all directories when `dirPath` is omitted).
 */
export function unwatchDirectory(dirPath?: string) {
  if (!dirPath) {
    stopDirectoryWatcher()
    return
  }

  if (isRemotePath(dirPath)) {
    unwatchRemoteDirectory(dirPath)
    return
  }

  const entry = localWatchers.get(dirPath)
  if (!entry) return
  if (entry.debounceTimer) {
    clearTimeout(entry.debounceTimer)
  }
  void entry.watcher.close()
  localWatchers.delete(dirPath)
}

/**
 * Stops watching all local and remote directories.
 */
export function stopDirectoryWatcher() {
  stopRemoteDirectoryWatcher()

  for (const [dirPath, entry] of Array.from(localWatchers.entries())) {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer)
    }
    void entry.watcher.close()
    localWatchers.delete(dirPath)
  }
}

/**
 * Sets up IPC handlers for directory watching.
 */
export function setupDirectoryWatcherHandlers(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null) {
  ipcMain.handle('explorer:watchDirectory', async (_, dirPath: string) => {
    const mainWindow = getMainWindow()
    if (!mainWindow) return { success: false, error: 'No window' }

    watchDirectory(dirPath, mainWindow)
    return { success: true }
  })

  ipcMain.handle('explorer:unwatchDirectory', async (_, dirPath?: string) => {
    unwatchDirectory(dirPath)
    return { success: true }
  })
}
