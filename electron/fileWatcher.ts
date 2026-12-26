/**
 * Multi-File Real-Time Watcher
 *
 * Watches all currently open files in Electron so external modifications
 * (e.g., from coding agents, CLI tools, or other editors) stream to the
 * renderer in real time.
 *
 * Key design choices:
 * - Supports watching multiple open tabs simultaneously (`Map<filePath, FSWatcher>`)
 * - Handles atomic save patterns (write temp file + rename over target) used by
 *   most AI agents and editors by enabling chokidar's `atomic` option and re-checking
 *   the file briefly after `unlink` events
 * - Tracks per-file internal save timestamps so saving File A never suppresses
 *   real-time external updates arriving for File B
 * - Supports both text and binary files
 */

import chokidar, { FSWatcher } from 'chokidar'
import fs from 'fs/promises'
import path from 'path'
import { BrowserWindow } from 'electron'
import { isRemotePath } from './ssh/remotePath'
import {
  watchRemoteFile,
  unwatchRemoteFile,
  markRemoteInternalSave,
  stopAllRemoteFileWatchers
} from './ssh/sshWatcher'

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico',
  'mp4', 'webm', 'mov', 'avi', 'mkv', 'ogg'
])

interface WatchedEntry {
  watcher: FSWatcher
  recheckTimer: NodeJS.Timeout | null
}

const watchers = new Map<string, WatchedEntry>()
const lastSaveTimestamps = new Map<string, number>()

// Suppress change events that arrive immediately after Markus's own save
const SAVE_SUPPRESS_MS = 800

function isBinaryPath(filePath: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase()
  return BINARY_EXTENSIONS.has(ext)
}

async function emitFileChange(filePath: string, window: BrowserWindow) {
  if (window.isDestroyed()) return

  const lastSave = lastSaveTimestamps.get(filePath) || 0
  if (Date.now() - lastSave < SAVE_SUPPRESS_MS) return

  try {
    if (isBinaryPath(filePath)) {
      const buf = await fs.readFile(filePath)
      if (!window.isDestroyed()) {
        window.webContents.send('file:externalChange', {
          filePath,
          data: buf.toString('base64'),
          isBinary: true
        })
      }
    } else {
      const content = await fs.readFile(filePath, 'utf-8')
      if (!window.isDestroyed()) {
        window.webContents.send('file:externalChange', {
          filePath,
          content,
          isBinary: false
        })
      }
    }
  } catch (error) {
    // File may momentarily not exist mid-atomic-rename; ignore ENOENT silently
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.error('Error reading externally changed file:', filePath, error)
    }
  }
}

/**
 * Starts watching a file for real-time external changes.
 * Safe to call repeatedly for the same path (no-op if already watched).
 */
export function setupFileWatcher(filePath: string, window: BrowserWindow) {
  if (isRemotePath(filePath)) {
    watchRemoteFile(filePath, window)
    return
  }

  if (watchers.has(filePath)) {
    return
  }

  const watcher = chokidar.watch(filePath, {
    persistent: true,
    ignoreInitial: true,
    // Handle atomic rename-over-file writes used by agents and editors
    atomic: 150,
    awaitWriteFinish: {
      stabilityThreshold: 120,
      pollInterval: 50
    }
  })

  const entry: WatchedEntry = { watcher, recheckTimer: null }
  watchers.set(filePath, entry)

  const handleChange = () => {
    void emitFileChange(filePath, window)
  }

  watcher.on('change', handleChange)
  watcher.on('add', handleChange)

  // On Linux/macOS, an atomic rename over an existing inode can emit `unlink`
  // on a single-file watcher without re-attaching automatically. Briefly wait,
  // check if the path exists again, emit its fresh content, and re-watch the new inode.
  watcher.on('unlink', () => {
    if (entry.recheckTimer) clearTimeout(entry.recheckTimer)
    entry.recheckTimer = setTimeout(async () => {
      entry.recheckTimer = null
      try {
        await fs.access(filePath)
        // File was atomically replaced — emit new content and re-attach watcher to new inode
        await emitFileChange(filePath, window)
        unwatchFile(filePath)
        if (!window.isDestroyed()) {
          setupFileWatcher(filePath, window)
        }
      } catch {
        // File was genuinely deleted; keep watcher clean
      }
    }, 150)
  })
}

/**
 * Marks the current time as an internal save for a specific file so its own
 * disk write doesn't echo back as an external change event.
 */
export function markInternalSave(filePath?: string | null) {
  if (!filePath) return
  if (isRemotePath(filePath)) {
    markRemoteInternalSave(filePath)
    return
  }
  lastSaveTimestamps.set(filePath, Date.now())
}

/**
 * Stops watching a single file (e.g., when its tab is closed).
 */
export function unwatchFile(filePath: string) {
  if (isRemotePath(filePath)) {
    unwatchRemoteFile(filePath)
    return
  }
  const entry = watchers.get(filePath)
  if (!entry) return
  if (entry.recheckTimer) {
    clearTimeout(entry.recheckTimer)
  }
  void entry.watcher.close()
  watchers.delete(filePath)
}

/**
 * Stops all active file watchers (called on window close / app shutdown).
 */
export function stopFileWatcher() {
  for (const [filePath] of watchers) {
    unwatchFile(filePath)
  }
  stopAllRemoteFileWatchers()
}
