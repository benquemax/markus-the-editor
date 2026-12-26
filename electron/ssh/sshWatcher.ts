/**
 * Remote SSH File & Directory Watcher
 *
 * - Batches lightweight `stat` checks per SSH authority for all open remote files
 * - Supports watching MULTIPLE remote directories simultaneously (`Map<dirUri, ...>`)
 *   using `--no-optional-locks` (no `.git/index.lock` contention) and emitting
 *   `{ dirPath }` so each `FolderPanel` only refreshes its own tree
 * - Adapts polling cadence on Windows where ControlMaster multiplexing is unavailable
 */

import path from 'path'
import type { BrowserWindow } from 'electron'
import { parseRemotePath, shellQuote } from './remotePath'
import { SshExecOptions, execRemote, readRemoteFile } from './sshClient'

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico',
  'mp4', 'webm', 'mov', 'avi', 'mkv', 'ogg'
])

const IS_WIN = process.platform === 'win32'
const FILE_POLL_INTERVAL_MS = IS_WIN ? 10_000 : 2500
const DIR_POLL_INTERVAL_MS = IS_WIN ? 12_000 : 3500
// Longer than FILE_POLL_INTERVAL_MS + write latency so self-saves never echo back
const SAVE_SUPPRESS_MS = FILE_POLL_INTERVAL_MS + 2500

interface RemoteWatchedFile {
  uri: string
  remotePath: string
  window: BrowserWindow
  lastSignature: string | null
  options?: SshExecOptions
}

interface HostPollGroup {
  files: Map<string, RemoteWatchedFile>
  timer: NodeJS.Timeout | null
  inFlight: boolean
}

interface RemoteWatchedDir {
  uri: string
  window: BrowserWindow
  timer: NodeJS.Timeout | null
  lastFingerprint: string | null
  inFlight: boolean
  generation: number
}

const hostGroups = new Map<string, HostPollGroup>()
const remoteSaveTimestamps = new Map<string, number>()
const watchedDirs = new Map<string, RemoteWatchedDir>()

function isBinaryRemotePath(uri: string): boolean {
  const ext = path.extname(uri).slice(1).toLowerCase()
  return BINARY_EXTENSIONS.has(ext)
}

/**
 * Fetches sub-second `mtime:size` signatures for a batch of remote paths in ONE SSH call.
 */
async function statRemoteBatch(
  authorityUri: string,
  remotePaths: string[],
  options: SshExecOptions = {}
): Promise<Map<string, string>> {
  const parts = parseRemotePath(authorityUri)
  const result = new Map<string, string>()
  if (!parts || remotePaths.length === 0) return result

  const quotedPaths = remotePaths.map(shellQuote).join(' ')
  const script = [
    `for p in ${quotedPaths}; do`,
    '  if [ -e "$p" ]; then',
    '    sig=$(stat -c "%y:%s" -- "$p" 2>/dev/null || stat -f "%Fm:%z" -- "$p" 2>/dev/null || stat -f "%m:%z" -- "$p" 2>/dev/null || wc -c < "$p")',
    '    printf "%s\\t%s\\0" "$p" "$sig"',
    '  else',
    '    printf "%s\\tMISSING\\0" "$p"',
    '  fi',
    'done'
  ].join('\n')

  const res = await execRemote(parts, script, { ...options, timeoutMs: 8000, allowNonZero: true })
  if (res.exitCode !== 0) return result

  for (const record of res.stdout.toString('utf-8').split('\0')) {
    if (!record) continue
    const tabIdx = record.lastIndexOf('\t')
    if (tabIdx <= 0) continue
    const p = record.slice(0, tabIdx)
    const sig = record.slice(tabIdx + 1).trim()
    result.set(p, sig)
  }

  return result
}

async function pollHostGroup(authority: string): Promise<void> {
  const group = hostGroups.get(authority)
  if (!group || group.inFlight || group.files.size === 0) return

  for (const [uri, entry] of Array.from(group.files.entries())) {
    if (entry.window.isDestroyed()) {
      group.files.delete(uri)
      remoteSaveTimestamps.delete(uri)
    }
  }
  if (group.files.size === 0) {
    if (group.timer) clearInterval(group.timer)
    hostGroups.delete(authority)
    return
  }

  group.inFlight = true
  try {
    const entries = Array.from(group.files.values())
    const sample = entries[0]
    const signatures = await statRemoteBatch(
      sample.uri,
      entries.map(e => e.remotePath),
      sample.options
    )

    for (const entry of entries) {
      if (!group.files.has(entry.uri)) continue
      const nextSig = signatures.get(entry.remotePath)
      if (!nextSig) continue

      if (nextSig === 'MISSING') {
        entry.lastSignature = 'MISSING'
        continue
      }

      if (entry.lastSignature === null) {
        entry.lastSignature = nextSig
        continue
      }

      if (nextSig === entry.lastSignature) continue
      entry.lastSignature = nextSig

      const lastSave = remoteSaveTimestamps.get(entry.uri) || 0
      if (Date.now() - lastSave < SAVE_SUPPRESS_MS) {
        continue
      }

      try {
        const buf = await readRemoteFile(entry.uri, entry.options)
        // Re-check tab wasn't closed/unwatched while download was in flight
        if (!group.files.has(entry.uri) || entry.window.isDestroyed()) continue

        if (isBinaryRemotePath(entry.uri)) {
          entry.window.webContents.send('file:externalChange', {
            filePath: entry.uri,
            data: buf.toString('base64'),
            isBinary: true
          })
        } else {
          entry.window.webContents.send('file:externalChange', {
            filePath: entry.uri,
            content: buf.toString('utf-8'),
            isBinary: false
          })
        }
      } catch {
        // Ignore transient read failures during remote atomic renames
      }
    }
  } catch {
    // Ignore transient network errors; next poll will retry
  } finally {
    group.inFlight = false
  }
}

export function markRemoteInternalSave(sshFilePath: string): void {
  remoteSaveTimestamps.set(sshFilePath, Date.now())
}

export function watchRemoteFile(
  sshFilePath: string,
  window: BrowserWindow,
  options?: SshExecOptions
): void {
  const parts = parseRemotePath(sshFilePath)
  if (!parts) return

  let group = hostGroups.get(parts.authority)
  if (!group) {
    group = { files: new Map(), timer: null, inFlight: false }
    hostGroups.set(parts.authority, group)
  }

  if (group.files.has(sshFilePath)) return

  group.files.set(sshFilePath, {
    uri: sshFilePath,
    remotePath: parts.remotePath,
    window,
    lastSignature: null,
    options
  })

  void pollHostGroup(parts.authority)

  if (!group.timer) {
    group.timer = setInterval(() => {
      void pollHostGroup(parts.authority)
    }, FILE_POLL_INTERVAL_MS)
  }
}

export function unwatchRemoteFile(sshFilePath: string): void {
  remoteSaveTimestamps.delete(sshFilePath)
  const parts = parseRemotePath(sshFilePath)
  if (!parts) return

  const group = hostGroups.get(parts.authority)
  if (!group) return
  group.files.delete(sshFilePath)

  if (group.files.size === 0) {
    if (group.timer) clearInterval(group.timer)
    hostGroups.delete(parts.authority)
  }
}

export function stopAllRemoteFileWatchers(): void {
  for (const group of Array.from(hostGroups.values())) {
    if (group.timer) clearInterval(group.timer)
  }
  hostGroups.clear()
  remoteSaveTimestamps.clear()
}

async function pollRemoteDirectory(entry: RemoteWatchedDir): Promise<void> {
  if (entry.inFlight) return
  if (entry.window.isDestroyed()) {
    unwatchRemoteDirectory(entry.uri)
    return
  }

  const parts = parseRemotePath(entry.uri)
  if (!parts) return

  const gen = entry.generation
  entry.inFlight = true
  try {
    const quoted = shellQuote(parts.remotePath)
    // Use --no-optional-locks so polling never contends on .git/index.lock.
    // For non-git directories, fall back to a shallow find (depth 3) to detect nested edits too.
    const script = [
      `if GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 git --no-optional-locks -C ${quoted} rev-parse --is-inside-work-tree >/dev/null 2>&1; then`,
      `  GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 git --no-optional-locks -C ${quoted} status --porcelain=v1 --untracked-files=all 2>/dev/null || true`,
      '  printf "\\n---\\n"',
      `  ls -1 -- ${quoted} 2>/dev/null || true`,
      'else',
      `  find ${quoted} -maxdepth 3 \\( -name .git -o -name node_modules \\) -prune -o -print 2>/dev/null | sort || ls -1 -- ${quoted} 2>/dev/null || true`,
      'fi'
    ].join('\n')

    const res = await execRemote(parts, script, { timeoutMs: 8000, allowNonZero: true })
    if (watchedDirs.get(entry.uri) !== entry || entry.generation !== gen) return
    if (res.exitCode !== 0) return

    const fingerprint = res.stdout.toString('utf-8')
    if (entry.lastFingerprint === null) {
      entry.lastFingerprint = fingerprint
      return
    }

    if (fingerprint !== entry.lastFingerprint) {
      entry.lastFingerprint = fingerprint
      if (!entry.window.isDestroyed()) {
        entry.window.webContents.send('explorer:directoryChanged', { dirPath: entry.uri })
      }
    }
  } catch {
    // Ignore transient network hiccups
  } finally {
    if (watchedDirs.get(entry.uri) === entry && entry.generation === gen) {
      entry.inFlight = false
    }
  }
}

export function watchRemoteDirectory(sshDirPath: string, window: BrowserWindow): void {
  const existing = watchedDirs.get(sshDirPath)
  if (existing && !existing.window.isDestroyed()) return
  if (existing) unwatchRemoteDirectory(sshDirPath)

  const entry: RemoteWatchedDir = {
    uri: sshDirPath,
    window,
    timer: null,
    lastFingerprint: null,
    inFlight: false,
    generation: 1
  }
  watchedDirs.set(sshDirPath, entry)

  void pollRemoteDirectory(entry)
  entry.timer = setInterval(() => {
    void pollRemoteDirectory(entry)
  }, DIR_POLL_INTERVAL_MS)
}

export function unwatchRemoteDirectory(sshDirPath: string): void {
  const entry = watchedDirs.get(sshDirPath)
  if (!entry) return
  entry.generation += 1
  if (entry.timer) clearInterval(entry.timer)
  watchedDirs.delete(sshDirPath)
}

export function stopRemoteDirectoryWatcher(): void {
  for (const dirPath of Array.from(watchedDirs.keys())) {
    unwatchRemoteDirectory(dirPath)
  }
}
