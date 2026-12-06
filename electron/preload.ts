import { contextBridge, ipcRenderer } from 'electron'
import type {
  CollaboratorTurnRequest,
  DshConfigOption,
  DshRuntimeInfo,
  DshSettings,
  DshStatus,
  DshStreamEvent,
  McpServerConfig
} from './dsh/types'

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

export interface GitFileStatus {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed'
}

export interface DiffHunk {
  startLine: number
  endLine: number
  type: 'added' | 'modified'
}

export type ExportFormat = 'docx' | 'odt' | 'html'

export interface ElectronAPI {
  terminal: {
    create: (cwd?: string, cols?: number, rows?: number) => Promise<string | null>
    write: (id: string, data: string) => Promise<void>
    resize: (id: string, cols: number, rows: number) => Promise<void>
    destroy: (id: string) => Promise<void>
    onData: (callback: (data: { id: string; data: string }) => void) => () => void
    onExit: (callback: (data: { id: string; exitCode: number }) => void) => () => void
  }
  file: {
    save: (content: string, filePath?: string) => Promise<{ success: boolean; filePath?: string; error?: string }>
    saveBinary: (base64Data: string, filePath?: string) => Promise<{ success: boolean; filePath?: string; error?: string }>
    saveAs: (content: string) => Promise<{ success: boolean; filePath?: string; error?: string }>
    open: () => Promise<void>
    openPath: (path: string) => Promise<{ success: boolean; error?: string }>
    readBinary: (path: string) => Promise<{ success: boolean; data?: string; error?: string }>
    getCurrentPath: () => Promise<string | null>
    watch: (filePath: string) => Promise<{ success: boolean }>
    unwatch: (filePath: string) => Promise<{ success: boolean }>
    onNew: (callback: () => void) => () => void
    onOpened: (callback: (data: { content: string; filePath: string }) => void) => () => void
    onBinaryOpened: (callback: (data: { data: string; filePath: string }) => void) => () => void
    onRequestContent: (callback: () => void) => () => void
    onExternalChange: (callback: (data: { filePath: string; content?: string; data?: string; isBinary?: boolean }) => void) => () => void
  }
  dialog: {
    showMessage: (options: {
      type: string
      title: string
      message: string
      buttons: string[]
    }) => Promise<{ response: number }>
  }
  store: {
    get: (key: string) => Promise<unknown>
    set: (key: string, value: unknown) => Promise<void>
  }
  git: {
    isRepo: () => Promise<boolean>
    isRepoAtPath: (folderPath: string) => Promise<boolean>
    status: () => Promise<{
      current: string | null
      tracking: string | null
      files: Array<{ path: string; index: string; working_dir: string }>
      ahead: number
      behind: number
    }>
    branches: () => Promise<{
      all: string[]
      current: string
    }>
    checkout: (branch: string) => Promise<{ success: boolean; error?: string }>
    pull: () => Promise<{ success: boolean; error?: string }>
    commit: (message: string) => Promise<{ success: boolean; error?: string }>
    push: () => Promise<{ success: boolean; error?: string }>
    add: (files: string[]) => Promise<{ success: boolean; error?: string }>
    addAll: () => Promise<{ success: boolean; error?: string }>
    stash: () => Promise<{ success: boolean; error?: string }>
    stashPop: () => Promise<{ success: boolean; error?: string }>
    fetch: () => Promise<{ success: boolean; error?: string }>
    pushWithConflictHandling: () => Promise<{
      success: boolean
      content?: string
      hasConflicts: boolean
      error?: string
    }>
    showFile: (filePath: string) => Promise<{ success: boolean; content?: string | null; error?: string }>
    getConfig: (key: string) => Promise<string | null>
    getCollaborators: () => Promise<string[]>
    pullWithConflictDetection: () => Promise<{
      success: boolean
      content?: string
      hasConflicts: boolean
      error?: string
    }>
    readCurrentFile: () => Promise<{ success: boolean; content?: string; error?: string }>
    writeResolution: (content: string) => Promise<{ success: boolean; error?: string }>
    abortMerge: () => Promise<{ success: boolean; error?: string }>
  }
  ai: {
    getSettings: () => Promise<{
      enabled: boolean
      apiEndpoint: string
      apiKey: string
      model: string
    }>
    setSettings: (settings: Partial<{
      enabled: boolean
      apiEndpoint: string
      apiKey: string
      model: string
    }>) => Promise<{
      enabled: boolean
      apiEndpoint: string
      apiKey: string
      model: string
    }>
    testConnection: () => Promise<{ success: boolean; error?: string }>
    merge: (localContent: string, remoteContent: string) => Promise<{
      success: boolean
      merged?: string
      error?: string
    }>
  }
  logger: {
    log: (level: 'info' | 'warn' | 'error', message: string) => Promise<void>
    getLogPath: () => Promise<string | null>
  }
  shell: {
    openExternal: (url: string) => Promise<void>
  }
  menu: {
    onToggleTheme: (callback: (theme: 'light' | 'dark' | 'system') => void) => () => void
    onToggleSplitView: (callback: () => void) => () => void
    onOpenCommandPalette: (callback: () => void) => () => void
    onToggleWorkspace: (callback: () => void) => () => void
    onAddComment: (callback: () => void) => () => void
    onToggleComments: (callback: () => void) => () => void
    onToggleShowEdits: (callback: () => void) => () => void
    onOpenSettings: (callback: () => void) => () => void
    onToggleTerminal: (callback: () => void) => () => void
    onToggleCollaborator: (callback: () => void) => () => void
  }
  explorer: {
    readDirectory: (path: string) => Promise<{ success: boolean; entries?: FileEntry[]; error?: string }>
    openFolder: () => Promise<{ success: boolean; path?: string; error?: string }>
    getGitRoot: (path: string) => Promise<{ success: boolean; gitRoot?: string | null; error?: string }>
    getGitStatus: (gitRoot: string) => Promise<{ success: boolean; files?: GitFileStatus[]; error?: string }>
    getFileDiff: (filePath: string) => Promise<{ success: boolean; hunks?: DiffHunk[]; error?: string }>
    createFile: (filePath: string) => Promise<{ success: boolean; path?: string; error?: string }>
    createDirectory: (dirPath: string) => Promise<{ success: boolean; path?: string; error?: string }>
    saveBinaryFile: (filePath: string, base64Data: string) => Promise<{ success: boolean; path?: string; error?: string }>
    listFiles: (dirPath: string) => Promise<{ success: boolean; files?: string[]; error?: string }>
    copyFile: (sourcePath: string, destPath: string) => Promise<{ success: boolean; path?: string; error?: string }>
    watchDirectory: (path: string) => Promise<{ success: boolean; error?: string }>
    unwatchDirectory: () => Promise<{ success: boolean; error?: string }>
    onDirectoryChanged: (callback: () => void) => () => void
    onOpenFolder: (callback: (data: { path: string }) => void) => () => void
  }
  workspace: {
    save: (name: string, folders: Array<{ path: string; isGitRepo: boolean }>) => Promise<{ success: boolean; path?: string; error?: string }>
    list: () => Promise<{ success: boolean; workspaces: Array<{ name: string; fileName: string; folderCount: number }>; error?: string }>
    load: (fileName: string) => Promise<{ success: boolean; folders?: Array<{ path: string; isGitRepo: boolean }>; error?: string }>
    delete: (fileName: string) => Promise<{ success: boolean; error?: string }>
  }
  converter: {
    importFile: (sourcePath: string, targetDir?: string) => Promise<{ success: boolean; filePath?: string; error?: string }>
    importWithDialog: () => Promise<{ success: boolean; filePath?: string; error?: string }>
    exportFile: (content: string, format: ExportFormat) => Promise<{ success: boolean; error?: string }>
    importUrl: (url: string, targetDir?: string) => Promise<{ success: boolean; markdown?: string; title?: string; filePath?: string; error?: string }>
    onImport: (callback: () => void) => () => void
    onImportUrl: (callback: () => void) => () => void
    onExportDocx: (callback: () => void) => () => void
    onExportOdt: (callback: () => void) => () => void
    onExportHtml: (callback: () => void) => () => void
  }
  dsh: {
    getStatus: () => Promise<DshStatus>
    getSettings: () => Promise<DshSettings>
    setSettings: (patch: Partial<DshSettings>) => Promise<DshSettings>
    discoverMcpServers: () => Promise<McpServerConfig[]>
    getRuntimeInfo: () => Promise<DshRuntimeInfo>
    installBundled: () => Promise<{ success: boolean; info: DshRuntimeInfo; error?: string }>
    connect: (cwd: string) => Promise<DshStatus>
    newSession: (cwd: string) => Promise<DshStatus>
    setConfigOption: (configId: string, value: string) => Promise<{ success: boolean; configOptions?: DshConfigOption[]; error?: string }>
    prompt: (req: CollaboratorTurnRequest) => Promise<{ success: boolean; error?: string }>
    verifyNow: (params: { cwd: string; activeFilePath?: string | null; comments?: CollaboratorTurnRequest['comments'] }) => Promise<{ success: boolean; error?: string }>
    cancel: () => Promise<{ success: boolean }>
    resolvePermission: (requestId: string, optionId: 'allow-once' | 'reject-once' | 'cancel') => Promise<{ success: boolean }>
    onEvent: (callback: (event: DshStreamEvent) => void) => () => void
  }
}

const api: ElectronAPI = {
  terminal: {
    create: (cwd, cols, rows) => ipcRenderer.invoke('terminal:create', cwd, cols, rows),
    write: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
    destroy: (id) => ipcRenderer.invoke('terminal:destroy', id),
    onData: (callback) => {
      const handler = (_: unknown, data: { id: string; data: string }) => callback(data)
      ipcRenderer.on('terminal:data', handler)
      return () => ipcRenderer.removeListener('terminal:data', handler)
    },
    onExit: (callback) => {
      const handler = (_: unknown, data: { id: string; exitCode: number }) => callback(data)
      ipcRenderer.on('terminal:exit', handler)
      return () => ipcRenderer.removeListener('terminal:exit', handler)
    }
  },
  file: {
    save: (content, filePath) => ipcRenderer.invoke('file:save', content, filePath),
    saveBinary: (base64Data, filePath) => ipcRenderer.invoke('file:saveBinary', base64Data, filePath),
    saveAs: (content) => ipcRenderer.invoke('file:saveAs', content),
    open: () => ipcRenderer.invoke('file:open'),
    openPath: (path) => ipcRenderer.invoke('file:openPath', path),
    readBinary: (path) => ipcRenderer.invoke('file:readBinary', path),
    getCurrentPath: () => ipcRenderer.invoke('file:getCurrentPath'),
    watch: (filePath) => ipcRenderer.invoke('file:watch', filePath),
    unwatch: (filePath) => ipcRenderer.invoke('file:unwatch', filePath),
    onNew: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('file:new', handler)
      return () => ipcRenderer.removeListener('file:new', handler)
    },
    onOpened: (callback) => {
      const handler = (_: unknown, data: { content: string; filePath: string }) => callback(data)
      ipcRenderer.on('file:opened', handler)
      return () => ipcRenderer.removeListener('file:opened', handler)
    },
    onBinaryOpened: (callback) => {
      const handler = (_: unknown, data: { data: string; filePath: string }) => callback(data)
      ipcRenderer.on('file:binaryOpened', handler)
      return () => ipcRenderer.removeListener('file:binaryOpened', handler)
    },
    onRequestContent: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('file:requestContent', handler)
      return () => ipcRenderer.removeListener('file:requestContent', handler)
    },
    onExternalChange: (callback) => {
      const handler = (_: unknown, data: { filePath: string; content?: string; data?: string; isBinary?: boolean }) => callback(data)
      ipcRenderer.on('file:externalChange', handler)
      return () => ipcRenderer.removeListener('file:externalChange', handler)
    }
  },
  dialog: {
    showMessage: (options) => ipcRenderer.invoke('dialog:showMessage', options)
  },
  store: {
    get: (key) => ipcRenderer.invoke('store:get', key),
    set: (key, value) => ipcRenderer.invoke('store:set', key, value)
  },
  git: {
    isRepo: () => ipcRenderer.invoke('git:isRepo'),
    isRepoAtPath: (folderPath) => ipcRenderer.invoke('git:isRepoAtPath', folderPath),
    status: () => ipcRenderer.invoke('git:status'),
    branches: () => ipcRenderer.invoke('git:branches'),
    checkout: (branch) => ipcRenderer.invoke('git:checkout', branch),
    pull: () => ipcRenderer.invoke('git:pull'),
    commit: (message) => ipcRenderer.invoke('git:commit', message),
    push: () => ipcRenderer.invoke('git:push'),
    add: (files) => ipcRenderer.invoke('git:add', files),
    addAll: () => ipcRenderer.invoke('git:addAll'),
    stash: () => ipcRenderer.invoke('git:stash'),
    stashPop: () => ipcRenderer.invoke('git:stashPop'),
    fetch: () => ipcRenderer.invoke('git:fetch'),
    pushWithConflictHandling: () => ipcRenderer.invoke('git:pushWithConflictHandling'),
    pullWithConflictDetection: () => ipcRenderer.invoke('git:pullWithConflictDetection'),
    readCurrentFile: () => ipcRenderer.invoke('git:readCurrentFile'),
    writeResolution: (content) => ipcRenderer.invoke('git:writeResolution', content),
    abortMerge: () => ipcRenderer.invoke('git:abortMerge'),
    showFile: (filePath) => ipcRenderer.invoke('git:showFile', filePath),
    getConfig: (key) => ipcRenderer.invoke('git:getConfig', key),
    getCollaborators: () => ipcRenderer.invoke('git:getCollaborators')
  },
  ai: {
    getSettings: () => ipcRenderer.invoke('ai:getSettings'),
    setSettings: (settings) => ipcRenderer.invoke('ai:setSettings', settings),
    testConnection: () => ipcRenderer.invoke('ai:testConnection'),
    merge: (localContent, remoteContent) => ipcRenderer.invoke('ai:merge', localContent, remoteContent)
  },
  logger: {
    log: (level, message) => ipcRenderer.invoke('logger:log', level, message),
    getLogPath: () => ipcRenderer.invoke('logger:getLogPath')
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url)
  },
  menu: {
    onToggleTheme: (callback) => {
      const handler = (_: unknown, theme: 'light' | 'dark' | 'system') => callback(theme)
      ipcRenderer.on('menu:toggleTheme', handler)
      return () => ipcRenderer.removeListener('menu:toggleTheme', handler)
    },
    onToggleSplitView: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:toggleSplitView', handler)
      return () => ipcRenderer.removeListener('menu:toggleSplitView', handler)
    },
    onOpenCommandPalette: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:openCommandPalette', handler)
      return () => ipcRenderer.removeListener('menu:openCommandPalette', handler)
    },
    onToggleWorkspace: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:toggleWorkspace', handler)
      return () => ipcRenderer.removeListener('menu:toggleWorkspace', handler)
    },
    onAddComment: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:addComment', handler)
      return () => ipcRenderer.removeListener('menu:addComment', handler)
    },
    onToggleComments: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:toggleComments', handler)
      return () => ipcRenderer.removeListener('menu:toggleComments', handler)
    },
    onToggleShowEdits: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:toggleShowEdits', handler)
      return () => ipcRenderer.removeListener('menu:toggleShowEdits', handler)
    },
    onOpenSettings: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:openSettings', handler)
      return () => ipcRenderer.removeListener('menu:openSettings', handler)
    },
    onToggleTerminal: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:toggleTerminal', handler)
      return () => ipcRenderer.removeListener('menu:toggleTerminal', handler)
    },
    onToggleCollaborator: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:toggleCollaborator', handler)
      return () => ipcRenderer.removeListener('menu:toggleCollaborator', handler)
    }
  },
  explorer: {
    readDirectory: (path) => ipcRenderer.invoke('explorer:readDirectory', path),
    openFolder: () => ipcRenderer.invoke('explorer:openFolder'),
    getGitRoot: (path) => ipcRenderer.invoke('explorer:getGitRoot', path),
    getGitStatus: (gitRoot) => ipcRenderer.invoke('explorer:getGitStatus', gitRoot),
    getFileDiff: (filePath) => ipcRenderer.invoke('explorer:getFileDiff', filePath),
    createFile: (filePath) => ipcRenderer.invoke('explorer:createFile', filePath),
    createDirectory: (dirPath) => ipcRenderer.invoke('explorer:createDirectory', dirPath),
    saveBinaryFile: (filePath, base64Data) => ipcRenderer.invoke('explorer:saveBinaryFile', filePath, base64Data),
    listFiles: (dirPath) => ipcRenderer.invoke('explorer:listFiles', dirPath),
    copyFile: (sourcePath, destPath) => ipcRenderer.invoke('explorer:copyFile', sourcePath, destPath),
    watchDirectory: (path) => ipcRenderer.invoke('explorer:watchDirectory', path),
    unwatchDirectory: () => ipcRenderer.invoke('explorer:unwatchDirectory'),
    onDirectoryChanged: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('explorer:directoryChanged', handler)
      return () => ipcRenderer.removeListener('explorer:directoryChanged', handler)
    },
    onOpenFolder: (callback) => {
      const handler = (_: unknown, data: { path: string }) => callback(data)
      ipcRenderer.on('explorer:openFolder', handler)
      return () => ipcRenderer.removeListener('explorer:openFolder', handler)
    }
  },
  workspace: {
    save: (name, folders) => ipcRenderer.invoke('workspace:save', name, folders),
    list: () => ipcRenderer.invoke('workspace:list'),
    load: (fileName) => ipcRenderer.invoke('workspace:load', fileName),
    delete: (fileName) => ipcRenderer.invoke('workspace:delete', fileName)
  },
  converter: {
    importFile: (sourcePath, targetDir) => ipcRenderer.invoke('converter:importFile', sourcePath, targetDir),
    importWithDialog: () => ipcRenderer.invoke('converter:importWithDialog'),
    exportFile: (content, format) => ipcRenderer.invoke('converter:exportFile', { content, format }),
    importUrl: (url, targetDir) => ipcRenderer.invoke('converter:importUrl', url, targetDir),
    onImport: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:import', handler)
      return () => ipcRenderer.removeListener('menu:import', handler)
    },
    onImportUrl: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:importUrl', handler)
      return () => ipcRenderer.removeListener('menu:importUrl', handler)
    },
    onExportDocx: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:exportDocx', handler)
      return () => ipcRenderer.removeListener('menu:exportDocx', handler)
    },
    onExportOdt: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:exportOdt', handler)
      return () => ipcRenderer.removeListener('menu:exportOdt', handler)
    },
    onExportHtml: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('menu:exportHtml', handler)
      return () => ipcRenderer.removeListener('menu:exportHtml', handler)
    }
  },
  dsh: {
    getStatus: () => ipcRenderer.invoke('dsh:getStatus'),
    getSettings: () => ipcRenderer.invoke('dsh:getSettings'),
    setSettings: (patch) => ipcRenderer.invoke('dsh:setSettings', patch),
    discoverMcpServers: () => ipcRenderer.invoke('dsh:discoverMcpServers'),
    getRuntimeInfo: () => ipcRenderer.invoke('dsh:getRuntimeInfo'),
    installBundled: () => ipcRenderer.invoke('dsh:installBundled'),
    connect: (cwd) => ipcRenderer.invoke('dsh:connect', cwd),
    newSession: (cwd) => ipcRenderer.invoke('dsh:newSession', cwd),
    setConfigOption: (configId, value) => ipcRenderer.invoke('dsh:setConfigOption', configId, value),
    prompt: (req) => ipcRenderer.invoke('dsh:prompt', req),
    verifyNow: (params) => ipcRenderer.invoke('dsh:verifyNow', params),
    cancel: () => ipcRenderer.invoke('dsh:cancel'),
    resolvePermission: (requestId, optionId) => ipcRenderer.invoke('dsh:resolvePermission', requestId, optionId),
    onEvent: (callback) => {
      const handler = (_: unknown, event: DshStreamEvent) => callback(event)
      ipcRenderer.on('dsh:event', handler)
      return () => ipcRenderer.removeListener('dsh:event', handler)
    }
  }
}

contextBridge.exposeInMainWorld('electron', api)
