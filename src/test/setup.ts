import '@testing-library/jest-dom'
import { vi } from 'vitest'

// Mock window.electron for tests
const mockElectron = {
  file: {
    save: vi.fn().mockResolvedValue({ success: true }),
    saveBinary: vi.fn().mockResolvedValue({ success: true }),
    saveAs: vi.fn().mockResolvedValue({ success: true }),
    open: vi.fn().mockResolvedValue(undefined),
    openPath: vi.fn().mockResolvedValue({ success: true }),
    getCurrentPath: vi.fn().mockResolvedValue(null),
    watch: vi.fn().mockResolvedValue({ success: true }),
    unwatch: vi.fn().mockResolvedValue({ success: true }),
    onNew: vi.fn().mockReturnValue(() => {}),
    onOpened: vi.fn().mockReturnValue(() => {}),
    onRequestContent: vi.fn().mockReturnValue(() => {}),
    onExternalChange: vi.fn().mockReturnValue(() => {})
  },
  dialog: {
    showMessage: vi.fn().mockResolvedValue({ response: 0 })
  },
  store: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined)
  },
  git: {
    isRepo: vi.fn().mockResolvedValue(false),
    isRepoAtPath: vi.fn().mockResolvedValue(false),
    status: vi.fn().mockResolvedValue({
      current: 'main',
      tracking: 'origin/main',
      files: [],
      ahead: 0,
      behind: 0
    }),
    branches: vi.fn().mockResolvedValue({
      all: ['main'],
      current: 'main'
    }),
    checkout: vi.fn().mockResolvedValue({ success: true }),
    pull: vi.fn().mockResolvedValue({ success: true }),
    commit: vi.fn().mockResolvedValue({ success: true }),
    push: vi.fn().mockResolvedValue({ success: true }),
    add: vi.fn().mockResolvedValue({ success: true }),
    showFile: vi.fn().mockResolvedValue({ success: true, content: null }),
    getConfig: vi.fn().mockResolvedValue(null),
    getCollaborators: vi.fn().mockResolvedValue([])
  },
  shell: {
    openExternal: vi.fn().mockResolvedValue(undefined)
  },
  menu: {
    onToggleTheme: vi.fn().mockReturnValue(() => {}),
    onToggleSplitView: vi.fn().mockReturnValue(() => {}),
    onOpenCommandPalette: vi.fn().mockReturnValue(() => {}),
    onAddComment: vi.fn().mockReturnValue(() => {}),
    onToggleComments: vi.fn().mockReturnValue(() => {}),
    onToggleShowEdits: vi.fn().mockReturnValue(() => {}),
    onOpenSettings: vi.fn().mockReturnValue(() => {}),
    onToggleTerminal: vi.fn().mockReturnValue(() => {}),
    onToggleCollaborator: vi.fn().mockReturnValue(() => {})
  },
  dsh: {
    getStatus: vi.fn().mockResolvedValue({ state: 'disconnected', command: 'dsh', configOptions: [] }),
    getSettings: vi.fn().mockResolvedValue({ dshSource: 'auto', command: 'dsh', autoVerify: false, maxVerifyRounds: 4, extraEffortAspects: [], autoApproveEdits: true, mcpServers: [] }),
    setSettings: vi.fn().mockResolvedValue({ dshSource: 'auto', command: 'dsh', autoVerify: false, maxVerifyRounds: 4, extraEffortAspects: [], autoApproveEdits: true, mcpServers: [] }),
    discoverMcpServers: vi.fn().mockResolvedValue([]),
    getRuntimeInfo: vi.fn().mockResolvedValue({ systemAvailable: false, systemPath: null, systemVersion: null, bundledAvailable: false, bundledPath: null, bundledVersion: null, bundledKind: null, nodeVersion: 'v22.0.0', nodeCompatible: true }),
    installBundled: vi.fn().mockResolvedValue({ success: false, info: { systemAvailable: false, systemPath: null, systemVersion: null, bundledAvailable: false, bundledPath: null, bundledVersion: null, bundledKind: null, nodeVersion: 'v22.0.0', nodeCompatible: true } }),
    connect: vi.fn().mockResolvedValue({ state: 'disconnected', command: 'dsh', configOptions: [] }),
    newSession: vi.fn().mockResolvedValue({ state: 'disconnected', command: 'dsh', configOptions: [] }),
    setConfigOption: vi.fn().mockResolvedValue({ success: true, configOptions: [] }),
    prompt: vi.fn().mockResolvedValue({ success: true }),
    verifyNow: vi.fn().mockResolvedValue({ success: true }),
    cancel: vi.fn().mockResolvedValue({ success: true }),
    resolvePermission: vi.fn().mockResolvedValue({ success: true }),
    onEvent: vi.fn().mockReturnValue(() => {})
  },
  explorer: {
    readDirectory: vi.fn().mockResolvedValue({ success: true, entries: [] }),
    openFolder: vi.fn().mockResolvedValue({ success: false, error: 'Cancelled' }),
    getGitRoot: vi.fn().mockResolvedValue({ success: true, gitRoot: null }),
    getGitStatus: vi.fn().mockResolvedValue({ success: true, files: [] }),
    getFileDiff: vi.fn().mockResolvedValue({ success: true, hunks: [] }),
    createFile: vi.fn().mockResolvedValue({ success: true, path: '/mock/file.md' }),
    createDirectory: vi.fn().mockResolvedValue({ success: true, path: '/mock/dir' }),
    saveBinaryFile: vi.fn().mockResolvedValue({ success: true, path: '/mock/image.jpg' }),
    listFiles: vi.fn().mockResolvedValue({ success: true, files: [] }),
    copyFile: vi.fn().mockResolvedValue({ success: true, path: '/mock/dest.jpg' }),
    watchDirectory: vi.fn().mockResolvedValue({ success: true }),
    unwatchDirectory: vi.fn().mockResolvedValue({ success: true }),
    onDirectoryChanged: vi.fn().mockReturnValue(() => {}),
    onOpenFolder: vi.fn().mockReturnValue(() => {})
  }
}

// @ts-expect-error - mock
globalThis.window = {
  ...globalThis.window,
  electron: mockElectron
}

// Mock matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  }))
})
