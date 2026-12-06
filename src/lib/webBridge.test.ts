/**
 * Unit tests for the Web Platform Bridge (`webBridge.ts`).
 *
 * Verifies that Markus's browser compatibility layer supports:
 * - Virtual workspace seeding and directory listing
 * - Opening, editing, saving, and creating files/directories in localStorage
 * - Switching active file paths across tabs
 * - Persistent store and saved workspace CRUD
 * - In-app modal dialog subscription and promise resolution
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createWebBridge, setWebActiveFilePath, subscribeWebDialogs } from './webBridge'

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() { return data.size },
    clear: () => { data.clear() },
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => { data.delete(key) },
    setItem: (key: string, value: string) => { data.set(key, String(value)) }
  }
}

describe('webBridge', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage())
  })

  it('seeds the default virtual workspace with sample files', async () => {
    const bridge = createWebBridge()
    const result = await bridge.explorer.readDirectory('/workspace')

    expect(result.success).toBe(true)
    const names = (result.entries || []).map((e: { name: string }) => e.name).sort()
    expect(names).toEqual(['Notes.md', 'Welcome.md', 'architecture.svg', 'config.json', 'preview.html'])
  })

  it('opens a virtual workspace file and emits onOpened', async () => {
    const bridge = createWebBridge()
    const opened = vi.fn()
    const unsub = bridge.file.onOpened(opened)

    const result = await bridge.file.openPath('/workspace/Welcome.md')
    expect(result.success).toBe(true)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(opened.mock.calls[0][0].filePath).toBe('/workspace/Welcome.md')
    expect(opened.mock.calls[0][0].content).toContain('# Welcome to Markus')

    unsub()
  })

  it('creates files and folders and persists saved edits', async () => {
    const bridge = createWebBridge()

    const dirResult = await bridge.explorer.createDirectory('/workspace/drafts')
    expect(dirResult.success).toBe(true)

    const fileResult = await bridge.explorer.createFile('/workspace/drafts/chapter1.md')
    expect(fileResult.success).toBe(true)

    setWebActiveFilePath('/workspace/drafts/chapter1.md')
    const saveResult = await bridge.file.save('# Chapter 1\n\nOnce upon a time.')
    expect(saveResult.success).toBe(true)

    // Verify persistence across fresh bridge instance
    const freshBridge = createWebBridge()
    const opened = vi.fn()
    freshBridge.file.onOpened(opened)
    await freshBridge.file.openPath('/workspace/drafts/chapter1.md')

    expect(opened).toHaveBeenCalledWith({
      filePath: '/workspace/drafts/chapter1.md',
      content: '# Chapter 1\n\nOnce upon a time.'
    })
  })

  it('persists store values and defaults workspaceFolders to /workspace', async () => {
    const bridge = createWebBridge()

    const defaultFolders = await bridge.store.get('workspaceFolders')
    expect(defaultFolders).toEqual([{ path: '/workspace', isGitRepo: false }])

    await bridge.store.set('theme', 'dark')
    expect(await bridge.store.get('theme')).toBe('dark')
  })

  it('saves, lists, loads, and deletes workspaces in localStorage', async () => {
    const bridge = createWebBridge()

    const saveRes = await bridge.workspace.save('My Docs', [{ path: '/workspace', isGitRepo: false }])
    expect(saveRes.success).toBe(true)

    const listRes = await bridge.workspace.list()
    expect(listRes.success).toBe(true)
    expect(listRes.workspaces).toHaveLength(1)
    expect(listRes.workspaces[0].name).toBe('My Docs')

    const loadRes = await bridge.workspace.load(listRes.workspaces[0].fileName)
    expect(loadRes.success).toBe(true)
    expect(loadRes.folders).toEqual([{ path: '/workspace', isGitRepo: false }])

    await bridge.workspace.delete(listRes.workspaces[0].fileName)
    const afterDelete = await bridge.workspace.list()
    expect(afterDelete.workspaces).toHaveLength(0)
  })

  it('routes dialog.showMessage through subscribeWebDialogs', async () => {
    const bridge = createWebBridge()
    const unsub = subscribeWebDialogs((req) => {
      expect(req.title).toBe('Confirm')
      req.resolve({ response: 1 })
    })

    const res = await bridge.dialog.showMessage({
      type: 'question',
      title: 'Confirm',
      message: 'Proceed?',
      buttons: ['Yes', 'No']
    })

    expect(res).toEqual({ response: 1 })
    unsub()
  })

  it('supports explicit targetPath in file.save and watch/unwatch lifecycle', async () => {
    const bridge = createWebBridge()
    await bridge.explorer.createFile('/workspace/live.md')
    expect(await bridge.file.watch('/workspace/live.md')).toEqual({ success: true })

    const saveRes = await bridge.file.save('# Saved directly', '/workspace/live.md')
    expect(saveRes).toEqual({ success: true, filePath: '/workspace/live.md' })

    const opened = vi.fn()
    bridge.file.onOpened(opened)
    await bridge.file.openPath('/workspace/live.md')
    expect(opened).toHaveBeenCalledWith({
      filePath: '/workspace/live.md',
      content: '# Saved directly'
    })

    expect(await bridge.file.unwatch('/workspace/live.md')).toEqual({ success: true })
  })

  it('returns safe non-crashing fallbacks for desktop-only APIs', async () => {
    const bridge = createWebBridge()

    expect(await bridge.git.isRepo()).toBe(false)
    expect(await bridge.git.getCollaborators()).toEqual([])
    expect(await bridge.terminal.create()).toBeNull()
  })
})
