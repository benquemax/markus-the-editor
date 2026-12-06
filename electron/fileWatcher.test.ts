/**
 * Unit tests for Multi-File Real-Time Watcher (`electron/fileWatcher.ts`).
 *
 * Uses real temporary files on disk to verify direct writes, atomic rename-over-file
 * writes (used by coding agents), multi-file simultaneous watching, and per-file
 * internal-save suppression.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import type { BrowserWindow } from 'electron'
import { setupFileWatcher, unwatchFile, stopFileWatcher, markInternalSave } from './fileWatcher'

function createMockWindow() {
  const send = vi.fn()
  const win = {
    isDestroyed: () => false,
    webContents: { send }
  } as unknown as BrowserWindow
  return { win, send }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise(r => setTimeout(r, 40))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

describe('fileWatcher', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'markus-watcher-test-'))
  })

  afterEach(async () => {
    stopFileWatcher()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('emits file:externalChange in real time when a watched file is modified on disk', async () => {
    const fileA = path.join(tmpDir, 'doc.md')
    await fs.writeFile(fileA, '# Initial', 'utf-8')

    const { win, send } = createMockWindow()
    setupFileWatcher(fileA, win)
    // Give chokidar a moment to bind inotify/fsevents
    await new Promise(r => setTimeout(r, 150))

    await fs.writeFile(fileA, '# Updated by agent', 'utf-8')

    await waitFor(() => send.mock.calls.length > 0)
    expect(send).toHaveBeenCalledWith('file:externalChange', {
      filePath: fileA,
      content: '# Updated by agent',
      isBinary: false
    })
  })

  it('detects atomic write-and-rename replacements used by coding agents', async () => {
    const fileA = path.join(tmpDir, 'atomic.md')
    const tmpFile = path.join(tmpDir, '.atomic.md.tmp')
    await fs.writeFile(fileA, 'v1', 'utf-8')

    const { win, send } = createMockWindow()
    setupFileWatcher(fileA, win)
    await new Promise(r => setTimeout(r, 150))

    await fs.writeFile(tmpFile, 'v2 atomic', 'utf-8')
    await fs.rename(tmpFile, fileA)

    await waitFor(() =>
      send.mock.calls.some(
        ([channel, payload]) =>
          channel === 'file:externalChange' && payload?.content === 'v2 atomic'
      )
    )
  })

  it('watches multiple files simultaneously and suppresses internal saves per file', async () => {
    const fileA = path.join(tmpDir, 'a.md')
    const fileB = path.join(tmpDir, 'b.md')
    await fs.writeFile(fileA, 'A1', 'utf-8')
    await fs.writeFile(fileB, 'B1', 'utf-8')

    const { win, send } = createMockWindow()
    setupFileWatcher(fileA, win)
    setupFileWatcher(fileB, win)
    await new Promise(r => setTimeout(r, 150))

    // Mark only fileA as an internal save, then write both files
    markInternalSave(fileA)
    await fs.writeFile(fileA, 'A2 internal', 'utf-8')
    await fs.writeFile(fileB, 'B2 external', 'utf-8')

    await waitFor(() =>
      send.mock.calls.some(([, payload]) => payload?.filePath === fileB && payload?.content === 'B2 external')
    )
    // fileA should have been suppressed
    expect(
      send.mock.calls.some(([, payload]) => payload?.filePath === fileA)
    ).toBe(false)

    // Unwatching fileB stops further notifications for it
    unwatchFile(fileB)
  })
})
