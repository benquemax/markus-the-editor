/**
 * Web Platform Bridge
 *
 * Implements the `ElectronAPI` interface for standard web browsers so Markus
 * is fully usable during web development (`npm run dev` / `npm run dev:web`)
 * and as a standalone browser app, without affecting Electron builds.
 *
 * Capabilities in web mode:
 * - Persistent key-value store via localStorage
 * - Built-in localStorage-backed browser workspace seeded with sample docs
 * - Optional real local folder & file editing via the File System Access API
 *   (with automatic `<input type="file">` and download fallbacks)
 * - In-app modal dialogs via a custom window event handled by `<WebDialog />`
 * - Client-side HTML export via markdown-it
 */

import MarkdownIt from 'markdown-it'
import { getFileType, isBinaryFile } from './fileTypes'
import { decodeBase64Bytes } from './imageMetadata'
import {
  CollaboratorTurnRequest,
  DEFAULT_DSH_SETTINGS,
  DEFAULT_EXTRA_EFFORT_ASPECTS,
  DshRuntimeInfo,
  DshSettings,
  DshStatus,
  DshStreamEvent,
  McpServerConfig
} from './dshTypes'

type ElectronAPI = Window['electron']
type ExportFormat = 'docx' | 'odt' | 'html'
interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

const STORE_PREFIX = 'markus:store:v2:'
const VFS_STORAGE_KEY = 'markus:vfs:v1'
const WORKSPACES_STORAGE_KEY = 'markus:workspaces:v1'
const VIRTUAL_ROOT = '/workspace'

export interface WebDialogRequest {
  id: string
  type: string
  title: string
  message: string
  buttons: string[]
  resolve: (result: { response: number }) => void
}

const dialogListeners = new Set<(req: WebDialogRequest) => void>()

let activePathSetter: ((filePath: string | null) => void) | null = null

/**
 * Updates the web bridge's active file path when the user switches tabs
 * so subsequent `file.save()` calls write to the currently focused tab.
 */
export function setWebActiveFilePath(filePath: string | null): void {
  activePathSetter?.(filePath)
}

/**
 * Subscribes `<WebDialog />` to receive in-app dialog requests from the web bridge.
 */
export function subscribeWebDialogs(listener: (req: WebDialogRequest) => void): () => void {
  dialogListeners.add(listener)
  return () => {
    dialogListeners.delete(listener)
  }
}

interface VfsNode {
  type: 'file' | 'directory'
  content?: string
  binary?: boolean
}

type VfsMap = Record<string, VfsNode>

interface SavedWorkspace {
  name: string
  fileName: string
  folders: Array<{ path: string; isGitRepo: boolean }>
}

// Browser File System Access API minimal types (not in all TS DOM libs)
interface FsWritableStream {
  write(data: string | Blob | ArrayBuffer): Promise<void>
  close(): Promise<void>
}
interface FsFileHandle {
  kind: 'file'
  name: string
  getFile(): Promise<File>
  createWritable(): Promise<FsWritableStream>
}
interface FsDirectoryHandle {
  kind: 'directory'
  name: string
  entries(): AsyncIterableIterator<[string, FsFileHandle | FsDirectoryHandle]>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirectoryHandle>
}

interface WindowWithFsAccess extends Window {
  __markusWebBridge?: boolean
  showOpenFilePicker?: (options?: Record<string, unknown>) => Promise<FsFileHandle[]>
  showSaveFilePicker?: (options?: Record<string, unknown>) => Promise<FsFileHandle>
  showDirectoryPicker?: (options?: Record<string, unknown>) => Promise<FsDirectoryHandle>
}

const DEFAULT_WELCOME_MD = `---
title: Welcome to Markus
tags: markdown, writing, workspace
---

# Welcome to Markus

Markus is a calm, distraction-free **WYSIWYG Markdown editor** built with ProseMirror, React, and Electron — and it also runs right in your browser.

## Highlights

- **Rich editing** — type Markdown shortcuts like \`# \`, \`> \`, \`- \`, or press \`/\` to open the slash command menu.
- **Canvas sidepanel** — click **Source** (\`Ctrl+\\\`) or **Comments** in the toolbar to inspect raw Markdown or margin threads beside the rendered document.
- **Frontmatter metadata** — click **Metadata** above the document to inspect or edit YAML frontmatter fields.
- **Comments** — select any text and press \`Ctrl+Alt+M\` (or right-click) to add margin comments.
- **Multi-format workspace** — open Markdown, JSON, HTML, code files, images, and videos side by side.

## Quick Reference

| Shortcut | Action |
| --- | --- |
| \`Ctrl+P\` | Open Command Palette |
| \`Ctrl+B\` | Toggle Workspace Sidebar |
| \`Ctrl+\\\` | Toggle Split Markdown View |
| \`Ctrl+S\` | Save Current File |
| \`Ctrl+T\` | New Tab |

> Tip: In browser mode, edits inside this workspace are automatically saved to your browser's local storage, and you can also open local files or folders from disk.

\`\`\`mermaid
flowchart LR
  Write["Write in WYSIWYG"] --> Sync["Live Markdown Sync"]
  Sync --> Export["Save or Export"]
\`\`\`
`

const DEFAULT_NOTES_MD = `# Scratchpad Notes

Use this file to test editing, formatting, and saving.

## Checklist

- Try typing \`/\` on an empty line to insert headings, lists, or diagrams
- Switch between Light, Dark, and System themes from the top bar
- Open \`config.json\` or \`preview.html\` from the sidebar to try the split editors
`

const DEFAULT_SAMPLE_JSON = JSON.stringify(
  {
    name: 'markus-workspace',
    version: '1.0.0',
    editor: {
      wysiwyg: true,
      splitView: true,
      mermaidDiagrams: true
    },
    formats: ['markdown', 'json', 'html', 'code', 'images']
  },
  null,
  2
)

const DEFAULT_SAMPLE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: system-ui, sans-serif; padding: 2rem; color: #1e293b; }
    .card { border: 1px solid #e2e8f0; border-radius: 12px; padding: 1.5rem; max-width: 420px; }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    p { margin: 0; color: #475569; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Live HTML Preview</h1>
    <p>Rendered HTML is shown by default. Click <strong>Source</strong> in the toolbar (or press <code>Ctrl+\\</code>) to inspect and edit the raw HTML markup.</p>
  </div>
</body>
</html>
`

const DEFAULT_SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <title>Markus Architecture Overview</title>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" rx="16" fill="url(#bg)"/>
  <text x="40" y="64" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="24" font-weight="700">Markus Collaborator Architecture</text>
  <text x="40" y="92" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="13">Rendered document canvas, unified Source / Comments sidepanel, and DSH ACP verifier</text>
  <rect x="40" y="130" width="160" height="140" rx="12" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="120" y="188" text-anchor="middle" fill="#e2e8f0" font-family="system-ui, sans-serif" font-size="15" font-weight="600">Document View</text>
  <text x="120" y="212" text-anchor="middle" fill="#94a3b8" font-family="system-ui, sans-serif" font-size="12">Markdown · HTML · Image</text>
  <rect x="240" y="130" width="160" height="140" rx="12" fill="#1e293b" stroke="url(#accent)" stroke-width="2"/>
  <text x="320" y="188" text-anchor="middle" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="15" font-weight="600">Canvas Panel</text>
  <text x="320" y="212" text-anchor="middle" fill="#93c5fd" font-family="system-ui, sans-serif" font-size="12">Source · Comments</text>
  <rect x="440" y="130" width="160" height="140" rx="12" fill="#1e293b" stroke="#334155" stroke-width="1.5"/>
  <text x="520" y="188" text-anchor="middle" fill="#e2e8f0" font-family="system-ui, sans-serif" font-size="15" font-weight="600">Markus (DSH)</text>
  <text x="520" y="212" text-anchor="middle" fill="#6ee7b7" font-family="system-ui, sans-serif" font-size="12">Collaborator + Verifier</text>
</svg>`

function encodeUtf8ToBase64(text: string): string {
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(text)
    let bin = ''
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i])
    }
    return btoa(bin)
  }
  return Buffer.from(text, 'utf-8').toString('base64')
}

function createDefaultVfs(): VfsMap {
  return {
    [VIRTUAL_ROOT]: { type: 'directory' },
    [`${VIRTUAL_ROOT}/Welcome.md`]: { type: 'file', content: DEFAULT_WELCOME_MD },
    [`${VIRTUAL_ROOT}/Notes.md`]: { type: 'file', content: DEFAULT_NOTES_MD },
    [`${VIRTUAL_ROOT}/config.json`]: { type: 'file', content: DEFAULT_SAMPLE_JSON },
    [`${VIRTUAL_ROOT}/preview.html`]: { type: 'file', content: DEFAULT_SAMPLE_HTML },
    [`${VIRTUAL_ROOT}/architecture.svg`]: {
      type: 'file',
      content: encodeUtf8ToBase64(DEFAULT_SAMPLE_SVG),
      binary: true
    }
  }
}

function normalizePath(p: string): string {
  const normalized = p.replace(/\\/g, '/').replace(/\/+/g, '/')
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function getParentDir(p: string): string {
  const norm = normalizePath(p)
  const idx = norm.lastIndexOf('/')
  return idx <= 0 ? '/' : norm.slice(0, idx)
}

function getBaseName(p: string): string {
  const norm = normalizePath(p)
  const idx = norm.lastIndexOf('/')
  return idx === -1 ? norm : norm.slice(idx + 1)
}

const VFS_SVG_SEED_KEY = 'markus:vfs:v1:seeded-svg'

function loadVfs(): VfsMap {
  try {
    const raw = localStorage.getItem(VFS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as VfsMap
      if (parsed && typeof parsed === 'object') {
        // One-time non-destructive backfill of sample SVG into existing /workspace
        const svgPath = `${VIRTUAL_ROOT}/architecture.svg`
        if (parsed[VIRTUAL_ROOT] && !parsed[svgPath] && !localStorage.getItem(VFS_SVG_SEED_KEY)) {
          parsed[svgPath] = {
            type: 'file',
            content: encodeUtf8ToBase64(DEFAULT_SAMPLE_SVG),
            binary: true
          }
          localStorage.setItem(VFS_SVG_SEED_KEY, '1')
          localStorage.setItem(VFS_STORAGE_KEY, JSON.stringify(parsed))
        }
        return parsed
      }
    }
  } catch {
    // Fall back to default workspace
  }
  const initial = createDefaultVfs()
  try {
    localStorage.setItem(VFS_SVG_SEED_KEY, '1')
  } catch {
    // Ignore storage quota errors
  }
  saveVfs(initial)
  return initial
}

function saveVfs(vfs: VfsMap): void {
  try {
    localStorage.setItem(VFS_STORAGE_KEY, JSON.stringify(vfs))
  } catch {
    // Ignore quota errors
  }
}

function loadSavedWorkspaces(): SavedWorkspace[] {
  try {
    const raw = localStorage.getItem(WORKSPACES_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed
    }
  } catch {
    // Ignore parse errors
  }
  return []
}

function persistSavedWorkspaces(workspaces: SavedWorkspace[]): void {
  try {
    localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(workspaces))
  } catch {
    // Ignore quota errors
  }
}

function triggerDownload(filename: string, content: string, mimeType = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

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

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes
}

function buildExportHtmlDocument(markdown: string, title: string): string {
  const md = new MarkdownIt({ html: true, linkify: true, typographer: true })
  const body = md.render(markdown)
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    body {
      max-width: 760px;
      margin: 3rem auto;
      padding: 0 1.5rem;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      line-height: 1.7;
      color: #0f172a;
    }
    pre { background: #f1f5f9; padding: 1rem; border-radius: 8px; overflow-x: auto; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; }
    blockquote { border-left: 3px solid #cbd5e1; margin-left: 0; padding-left: 1rem; color: #475569; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #e2e8f0; padding: 0.5rem 0.75rem; text-align: left; }
    th { background: #f8fafc; }
    img { max-width: 100%; height: auto; border-radius: 8px; }
  </style>
</head>
<body>
${body}
</body>
</html>`
}

/**
 * Creates a full `ElectronAPI` implementation backed by browser APIs.
 */
export interface ExternalChangeEvent {
  filePath: string
  content?: string
  data?: string
  isBinary?: boolean
}

export function createWebBridge(): ElectronAPI {
  let vfs = loadVfs()
  let currentFilePath: string | null = null
  activePathSetter = (fp: string | null) => {
    currentFilePath = fp ? normalizePath(fp) : null
  }

  // Mounted local directory & file handles from the File System Access API
  const mountedDirs = new Map<string, FsDirectoryHandle>()
  const fileHandles = new Map<string, FsFileHandle>()

  // Real-time external change tracking for watched files
  const watchedPaths = new Set<string>()
  const handleMeta = new Map<string, { lastModified: number; size: number }>()
  const lastSaveTimestamps = new Map<string, number>()
  const SAVE_SUPPRESS_MS = 800
  let pollTimer: ReturnType<typeof setInterval> | null = null

  // Event registries
  const openedListeners = new Set<(data: { content: string; filePath: string }) => void>()
  const binaryOpenedListeners = new Set<(data: { data: string; filePath: string }) => void>()
  const newListeners = new Set<() => void>()
  const externalChangeListeners = new Set<(data: ExternalChangeEvent) => void>()
  const dirChangedListeners = new Set<(data?: { dirPath?: string }) => void>()
  const openFolderListeners = new Set<(data: { path: string }) => void>()

  const noopUnsub = () => () => {}

  const emitDirChanged = (dirPath?: string) => {
    dirChangedListeners.forEach(fn => fn(dirPath ? { dirPath } : undefined))
  }

  const emitExternalChange = (event: ExternalChangeEvent) => {
    externalChangeListeners.forEach(fn => fn(event))
  }

  const pollWatchedHandles = async () => {
    for (const filePath of watchedPaths) {
      const handle = fileHandles.get(filePath)
      if (!handle) continue

      const lastSave = lastSaveTimestamps.get(filePath) || 0
      if (Date.now() - lastSave < SAVE_SUPPRESS_MS) continue

      try {
        const file = await handle.getFile()
        const prev = handleMeta.get(filePath)
        if (!prev) {
          handleMeta.set(filePath, { lastModified: file.lastModified, size: file.size })
          continue
        }
        if (file.lastModified !== prev.lastModified || file.size !== prev.size) {
          handleMeta.set(filePath, { lastModified: file.lastModified, size: file.size })
          if (isBinaryFile(getFileType(filePath))) {
            const data = await readFileAsBase64(file)
            emitExternalChange({ filePath, data, isBinary: true })
          } else {
            const content = await file.text()
            emitExternalChange({ filePath, content, isBinary: false })
          }
        }
      } catch {
        // Ignore transient permission or missing-file errors during external atomic saves
      }
    }
  }

  const ensurePolling = () => {
    if (pollTimer || watchedPaths.size === 0) return
    pollTimer = setInterval(() => {
      void pollWatchedHandles()
    }, 1000)
  }

  const stopPollingIfIdle = () => {
    if (pollTimer && watchedPaths.size === 0) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  // Sync virtual workspace edits made in other browser tabs in real time
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e: StorageEvent) => {
      if (e.key !== VFS_STORAGE_KEY || !e.newValue) return
      try {
        const nextVfs = JSON.parse(e.newValue) as VfsMap
        for (const filePath of watchedPaths) {
          const prevNode = vfs[filePath]
          const nextNode = nextVfs[filePath]
          if (nextNode && nextNode.type === 'file' && nextNode.content !== prevNode?.content) {
            if (nextNode.binary || isBinaryFile(getFileType(filePath))) {
              emitExternalChange({ filePath, data: nextNode.content || '', isBinary: true })
            } else {
              emitExternalChange({ filePath, content: nextNode.content || '', isBinary: false })
            }
          }
        }
        vfs = nextVfs
        emitDirChanged()
      } catch {
        // Ignore malformed storage payload
      }
    })
  }

  /**
   * Resolves a mounted local File System Access directory handle and relative segments
   * for a path like `/local/my-project/docs/readme.md`.
   */
  function findMountedDir(targetPath: string): { root: string; handle: FsDirectoryHandle; segments: string[] } | null {
    const norm = normalizePath(targetPath)
    for (const [root, handle] of mountedDirs.entries()) {
      if (norm === root) {
        return { root, handle, segments: [] }
      }
      if (norm.startsWith(root + '/')) {
        const rel = norm.slice(root.length + 1)
        return { root, handle, segments: rel.split('/').filter(Boolean) }
      }
    }
    return null
  }

  async function resolveDirHandle(rootHandle: FsDirectoryHandle, segments: string[], create = false): Promise<FsDirectoryHandle> {
    let current = rootHandle
    for (const seg of segments) {
      current = await current.getDirectoryHandle(seg, { create })
    }
    return current
  }

  async function showInAppDialog(options: {
    type: string
    title: string
    message: string
    buttons: string[]
  }): Promise<{ response: number }> {
    if (dialogListeners.size === 0) {
      return { response: 0 }
    }
    return new Promise((resolve) => {
      const request: WebDialogRequest = {
        id: `dlg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        ...options,
        resolve
      }
      dialogListeners.forEach(fn => fn(request))
    })
  }

  const openPath = async (rawPath: string): Promise<{ success: boolean; error?: string }> => {
    const filePath = normalizePath(rawPath)

    // 1. Check mounted File System Access directory
    const mounted = findMountedDir(filePath)
    if (mounted && mounted.segments.length > 0) {
      try {
        const dirSegments = mounted.segments.slice(0, -1)
        const fileName = mounted.segments[mounted.segments.length - 1]
        const dirHandle = await resolveDirHandle(mounted.handle, dirSegments)
        const fileHandle = await dirHandle.getFileHandle(fileName)
        fileHandles.set(filePath, fileHandle)
        const file = await fileHandle.getFile()
        handleMeta.set(filePath, { lastModified: file.lastModified, size: file.size })
        watchedPaths.add(filePath)
        ensurePolling()
        currentFilePath = filePath
        if (isBinaryFile(getFileType(filePath))) {
          const data = await readFileAsBase64(file)
          binaryOpenedListeners.forEach(fn => fn({ data, filePath }))
        } else {
          const content = await file.text()
          openedListeners.forEach(fn => fn({ content, filePath }))
        }
        return { success: true }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }

    // 2. Check standalone picked file handle
    const handle = fileHandles.get(filePath)
    if (handle) {
      try {
        const file = await handle.getFile()
        handleMeta.set(filePath, { lastModified: file.lastModified, size: file.size })
        watchedPaths.add(filePath)
        ensurePolling()
        currentFilePath = filePath
        if (isBinaryFile(getFileType(filePath))) {
          const data = await readFileAsBase64(file)
          binaryOpenedListeners.forEach(fn => fn({ data, filePath }))
        } else {
          const content = await file.text()
          openedListeners.forEach(fn => fn({ content, filePath }))
        }
        return { success: true }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }

    // 3. Check virtual browser filesystem
    vfs = loadVfs()
    const node = vfs[filePath]
    if (!node || node.type !== 'file') {
      return { success: false, error: 'File not found' }
    }

    currentFilePath = filePath
    if (node.binary || isBinaryFile(getFileType(filePath))) {
      binaryOpenedListeners.forEach(fn => fn({ data: node.content || '', filePath }))
    } else {
      openedListeners.forEach(fn => fn({ content: node.content || '', filePath }))
    }
    return { success: true }
  }

  const saveContentToPath = async (targetPath: string, content: string): Promise<{ success: boolean; filePath?: string; error?: string }> => {
    const filePath = normalizePath(targetPath)

    // 1. Direct File System Access handle
    const handle = fileHandles.get(filePath)
    if (handle) {
      try {
        lastSaveTimestamps.set(filePath, Date.now())
        const writable = await handle.createWritable()
        await writable.write(content)
        await writable.close()
        const updatedFile = await handle.getFile()
        handleMeta.set(filePath, { lastModified: updatedFile.lastModified, size: updatedFile.size })
        currentFilePath = filePath
        return { success: true, filePath }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }

    // 2. Mounted local directory
    const mounted = findMountedDir(filePath)
    if (mounted && mounted.segments.length > 0) {
      try {
        lastSaveTimestamps.set(filePath, Date.now())
        const dirHandle = await resolveDirHandle(mounted.handle, mounted.segments.slice(0, -1), true)
        const fileHandle = await dirHandle.getFileHandle(mounted.segments[mounted.segments.length - 1], { create: true })
        fileHandles.set(filePath, fileHandle)
        const writable = await fileHandle.createWritable()
        await writable.write(content)
        await writable.close()
        const updatedFile = await fileHandle.getFile()
        handleMeta.set(filePath, { lastModified: updatedFile.lastModified, size: updatedFile.size })
        currentFilePath = filePath
        return { success: true, filePath }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }

    // 3. Virtual filesystem
    vfs = loadVfs()
    // Ensure ancestor directories exist
    const parts = filePath.split('/').filter(Boolean)
    let acc = ''
    for (let i = 0; i < parts.length - 1; i++) {
      acc += '/' + parts[i]
      if (!vfs[acc]) {
        vfs[acc] = { type: 'directory' }
      }
    }
    vfs[filePath] = { type: 'file', content }
    saveVfs(vfs)
    currentFilePath = filePath
    emitDirChanged()
    return { success: true, filePath }
  }

  const saveBinaryToPath = async (rawPath: string, base64Data: string): Promise<{ success: boolean; filePath?: string; error?: string }> => {
    const filePath = normalizePath(rawPath)
    const bytes = decodeBase64Bytes(base64Data)
    const binaryBlob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer])

    // 1. Direct File System Access handle
    const handle = fileHandles.get(filePath)
    if (handle) {
      try {
        lastSaveTimestamps.set(filePath, Date.now())
        const writable = await handle.createWritable()
        await writable.write(binaryBlob)
        await writable.close()
        const updatedFile = await handle.getFile()
        handleMeta.set(filePath, { lastModified: updatedFile.lastModified, size: updatedFile.size })
        currentFilePath = filePath
        return { success: true, filePath }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }

    // 2. Mounted local directory
    const mounted = findMountedDir(filePath)
    if (mounted && mounted.segments.length > 0) {
      try {
        lastSaveTimestamps.set(filePath, Date.now())
        const dirHandle = await resolveDirHandle(mounted.handle, mounted.segments.slice(0, -1), true)
        const fileHandle = await dirHandle.getFileHandle(mounted.segments[mounted.segments.length - 1], { create: true })
        fileHandles.set(filePath, fileHandle)
        const writable = await fileHandle.createWritable()
        await writable.write(binaryBlob)
        await writable.close()
        const updatedFile = await fileHandle.getFile()
        handleMeta.set(filePath, { lastModified: updatedFile.lastModified, size: updatedFile.size })
        currentFilePath = filePath
        return { success: true, filePath }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    }

    // 3. Virtual filesystem
    vfs = loadVfs()
    const parts = filePath.split('/').filter(Boolean)
    let acc = ''
    for (let i = 0; i < parts.length - 1; i++) {
      acc += '/' + parts[i]
      if (!vfs[acc]) {
        vfs[acc] = { type: 'directory' }
      }
    }
    vfs[filePath] = { type: 'file', content: base64Data, binary: true }
    saveVfs(vfs)
    currentFilePath = filePath
    emitDirChanged()
    return { success: true, filePath }
  }

  const api: ElectronAPI = {
    terminal: {
      create: async () => null,
      write: async () => {},
      resize: async () => {},
      destroy: async () => {},
      onData: noopUnsub,
      onExit: noopUnsub
    },

    file: {
      save: async (content: string, targetPath?: string) => {
        const fileToSave = targetPath || currentFilePath
        if (!fileToSave) {
          return api.file.saveAs(content)
        }
        return saveContentToPath(fileToSave, content)
      },

      saveBinary: async (base64Data: string, targetPath?: string) => {
        const fileToSave = targetPath || currentFilePath
        if (!fileToSave) {
          return { success: false, error: 'No file path' }
        }
        return saveBinaryToPath(fileToSave, base64Data)
      },

      saveAs: async (content: string) => {
        const win = window as WindowWithFsAccess
        const suggestedName = currentFilePath ? getBaseName(currentFilePath) : 'untitled.md'

        if (win.showSaveFilePicker) {
          try {
            const handle = await win.showSaveFilePicker({
              suggestedName,
              types: [
                {
                  description: 'Markdown',
                  accept: { 'text/markdown': ['.md', '.markdown', '.mdx'] }
                }
              ]
            })
            const writable = await handle.createWritable()
            await writable.write(content)
            await writable.close()
            const filePath = `/picked/${handle.name}`
            fileHandles.set(filePath, handle)
            currentFilePath = filePath
            return { success: true, filePath }
          } catch (error) {
            if ((error as Error)?.name === 'AbortError') {
              return { success: false, error: 'Cancelled' }
            }
          }
        }

        // Fallback: save inside virtual workspace AND trigger browser download
        const fallbackName = suggestedName.includes('.') ? suggestedName : `${suggestedName}.md`
        triggerDownload(fallbackName, content)
        const virtualPath = `${VIRTUAL_ROOT}/${fallbackName}`
        return saveContentToPath(virtualPath, content)
      },

      open: async () => {
        const win = window as WindowWithFsAccess
        if (win.showOpenFilePicker) {
          try {
            const [handle] = await win.showOpenFilePicker({ multiple: false })
            if (!handle) return
            const filePath = `/picked/${handle.name}`
            fileHandles.set(filePath, handle)
            await openPath(filePath)
            return
          } catch (error) {
            if ((error as Error)?.name === 'AbortError') return
          }
        }

        // Fallback to hidden file input
        await new Promise<void>((resolve) => {
          const input = document.createElement('input')
          input.type = 'file'
          input.accept = '.md,.markdown,.mdx,.json,.html,.htm,.txt,.ts,.tsx,.js,.jsx,.css,.yml,.yaml,.png,.jpg,.jpeg,.gif,.svg,.webp'
          input.onchange = async () => {
            const file = input.files?.[0]
            if (!file) {
              resolve()
              return
            }
            const filePath = `${VIRTUAL_ROOT}/${file.name}`
            if (isBinaryFile(getFileType(file.name))) {
              const data = await readFileAsBase64(file)
              vfs = loadVfs()
              vfs[filePath] = { type: 'file', content: data, binary: true }
              saveVfs(vfs)
              currentFilePath = filePath
              binaryOpenedListeners.forEach(fn => fn({ data, filePath }))
            } else {
              const content = await file.text()
              await saveContentToPath(filePath, content)
              openedListeners.forEach(fn => fn({ content, filePath }))
            }
            emitDirChanged()
            resolve()
          }
          input.click()
        })
      },

      openPath,

      readBinary: async (rawPath: string) => {
        const filePath = normalizePath(rawPath)
        const mounted = findMountedDir(filePath)
        if (mounted && mounted.segments.length > 0) {
          try {
            const dirHandle = await resolveDirHandle(mounted.handle, mounted.segments.slice(0, -1))
            const fileHandle = await dirHandle.getFileHandle(mounted.segments[mounted.segments.length - 1])
            const file = await fileHandle.getFile()
            return { success: true, data: await readFileAsBase64(file) }
          } catch (error) {
            return { success: false, error: String(error) }
          }
        }
        vfs = loadVfs()
        const node = vfs[filePath]
        if (node && node.type === 'file') {
          return { success: true, data: node.content || '' }
        }
        return { success: false, error: 'File not found' }
      },

      getCurrentPath: async () => currentFilePath,
      setCurrentPath: async (rawPath: string | null) => {
        currentFilePath = rawPath ? normalizePath(rawPath) : null
        return { success: true }
      },

      watch: async (rawPath: string) => {
        const filePath = normalizePath(rawPath)
        watchedPaths.add(filePath)
        const handle = fileHandles.get(filePath)
        if (handle && !handleMeta.has(filePath)) {
          try {
            const file = await handle.getFile()
            handleMeta.set(filePath, { lastModified: file.lastModified, size: file.size })
          } catch {
            // Ignore
          }
        }
        ensurePolling()
        return { success: true }
      },

      unwatch: async (rawPath: string) => {
        const filePath = normalizePath(rawPath)
        watchedPaths.delete(filePath)
        handleMeta.delete(filePath)
        stopPollingIfIdle()
        return { success: true }
      },

      onNew: (cb: () => void) => {
        newListeners.add(cb)
        return () => { newListeners.delete(cb) }
      },
      onOpened: (cb: (data: { content: string; filePath: string }) => void) => {
        openedListeners.add(cb)
        return () => { openedListeners.delete(cb) }
      },
      onBinaryOpened: (cb: (data: { data: string; filePath: string }) => void) => {
        binaryOpenedListeners.add(cb)
        return () => { binaryOpenedListeners.delete(cb) }
      },
      onRequestContent: noopUnsub,
      onExternalChange: (cb: (data: ExternalChangeEvent) => void) => {
        externalChangeListeners.add(cb)
        return () => { externalChangeListeners.delete(cb) }
      }
    },

    dialog: {
      showMessage: showInAppDialog
    },

    store: {
      get: async (key: string) => {
        if (key === '_launchedWithFile') return false
        try {
          const raw = localStorage.getItem(STORE_PREFIX + key)
          if (raw === null) {
            // Seed the built-in browser workspace on first visit so the web UI is immediately usable
            if (key === 'workspaceFolders') {
              return [{ path: VIRTUAL_ROOT, isGitRepo: false }]
            }
            return null
          }
          return JSON.parse(raw)
        } catch {
          return null
        }
      },
      set: async (key: string, value: unknown) => {
        try {
          localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value))
        } catch {
          // Ignore storage quota errors
        }
      }
    },

    git: {
      isRepo: async () => false,
      isRepoAtPath: async () => false,
      status: async () => ({ current: null, tracking: null, files: [], ahead: 0, behind: 0 }),
      branches: async () => ({ all: [], current: '' }),
      checkout: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      pull: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      commit: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      push: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      add: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      addAll: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      stash: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      stashPop: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      fetch: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      pushWithConflictHandling: async () => ({ success: false, hasConflicts: false, error: 'Git is only available in the desktop app' }),
      showFile: async (targetPath: string) => {
        const defaults = createDefaultVfs()
        const norm = normalizePath(targetPath)
        const baseline = defaults[norm]
        if (baseline && baseline.type === 'file' && !baseline.binary) {
          return { success: true, content: baseline.content ?? '' }
        }
        return { success: true, content: null }
      },
      getConfig: async () => null,
      getCollaborators: async () => [],
      pullWithConflictDetection: async () => ({ success: false, hasConflicts: false, error: 'Git is only available in the desktop app' }),
      readCurrentFile: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      writeResolution: async () => ({ success: false, error: 'Git is only available in the desktop app' }),
      abortMerge: async () => ({ success: false, error: 'Git is only available in the desktop app' })
    },

    ssh: {
      listHosts: async () => {
        try {
          const res = await fetch('/api/ssh/hosts')
          if (res.ok) return await res.json()
        } catch {
          // Pure static web build without local dev middleware
        }
        return { success: true, hosts: [] }
      },
      connectFolder: async (input: { spec?: string; host?: string; user?: string; port?: number; path?: string }) => {
        try {
          const res = await fetch('/api/ssh/connect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input)
          })
          const payload = await res.json().catch(() => null)
          if (payload && typeof payload === 'object') return payload
        } catch {
          // Pure static web build without local dev middleware
        }
        return {
          success: false,
          error: 'Remote SSH folders require the Markus desktop app (Electron).'
        }
      }
    },

    ai: {
      getSettings: async () => ({ enabled: false, apiEndpoint: '', apiKey: '', model: '' }),
      setSettings: async (s: Partial<{ enabled: boolean; apiEndpoint: string; apiKey: string; model: string }>) =>
        ({ enabled: false, apiEndpoint: '', apiKey: '', model: '', ...s }),
      testConnection: async () => ({ success: false, error: 'Unavailable in web mode' }),
      merge: async () => ({ success: false, error: 'Unavailable in web mode' })
    },

    logger: {
      log: async (level: 'info' | 'warn' | 'error', message: string) => {
        if (level === 'error') console.error('[Markus]', message)
        else if (level === 'warn') console.warn('[Markus]', message)
        else console.info('[Markus]', message)
      },
      getLogPath: async () => null
    },

    shell: {
      openExternal: async (url: string) => {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    },

    menu: {
      onToggleTheme: noopUnsub,
      onToggleSplitView: noopUnsub,
      onOpenCommandPalette: noopUnsub,
      onToggleWorkspace: noopUnsub,
      onAddComment: noopUnsub,
      onToggleComments: noopUnsub,
      onToggleShowEdits: noopUnsub,
      onOpenSettings: noopUnsub,
      onToggleTerminal: noopUnsub,
      onToggleCollaborator: noopUnsub
    },

    explorer: {
      readDirectory: async (rawPath: string) => {
        const dirPath = normalizePath(rawPath)

        // 1. Mounted local directory via File System Access API
        const mounted = findMountedDir(dirPath)
        if (mounted) {
          try {
            const dirHandle = await resolveDirHandle(mounted.handle, mounted.segments)
            const entries: FileEntry[] = []
            for await (const [name, entry] of dirHandle.entries()) {
              if (name.startsWith('.') || name === 'node_modules') continue
              entries.push({
                name,
                path: `${dirPath}/${name}`,
                type: entry.kind === 'directory' ? 'directory' : 'file'
              })
            }
            return { success: true, entries }
          } catch (error) {
            return { success: false, error: String(error) }
          }
        }

        // 2. Virtual browser filesystem
        vfs = loadVfs()
        const entries: FileEntry[] = []
        for (const [entryPath, node] of Object.entries(vfs)) {
          if (entryPath === dirPath) continue
          if (getParentDir(entryPath) === dirPath) {
            entries.push({
              name: getBaseName(entryPath),
              path: entryPath,
              type: node.type
            })
          }
        }
        return { success: true, entries }
      },

      openFolder: async () => {
        const win = window as WindowWithFsAccess
        if (win.showDirectoryPicker) {
          try {
            const dirHandle = await win.showDirectoryPicker()
            const mountPath = `/local/${dirHandle.name}`
            mountedDirs.set(mountPath, dirHandle)
            openFolderListeners.forEach(fn => fn({ path: mountPath }))
            return { success: true, path: mountPath }
          } catch (error) {
            if ((error as Error)?.name === 'AbortError') {
              return { success: false, error: 'Cancelled' }
            }
          }
        }

        // Fallback: open the browser virtual workspace
        vfs = loadVfs()
        if (!vfs[VIRTUAL_ROOT]) {
          vfs = { ...createDefaultVfs(), ...vfs }
          saveVfs(vfs)
        }
        return { success: true, path: VIRTUAL_ROOT }
      },

      getGitRoot: async () => ({ success: true, gitRoot: null }),
      getGitStatus: async () => ({ success: true, files: [] }),
      getFileDiff: async () => ({ success: true, hunks: [] }),

      createFile: async (rawPath: string) => {
        const filePath = normalizePath(rawPath)
        const result = await saveContentToPath(filePath, '')
        return result.success ? { success: true, path: filePath } : { success: false, error: result.error }
      },

      createDirectory: async (rawPath: string) => {
        const dirPath = normalizePath(rawPath)
        const mounted = findMountedDir(dirPath)
        if (mounted && mounted.segments.length > 0) {
          try {
            await resolveDirHandle(mounted.handle, mounted.segments, true)
            emitDirChanged()
            return { success: true, path: dirPath }
          } catch (error) {
            return { success: false, error: String(error) }
          }
        }
        vfs = loadVfs()
        vfs[dirPath] = { type: 'directory' }
        saveVfs(vfs)
        emitDirChanged()
        return { success: true, path: dirPath }
      },

      saveBinaryFile: async (rawPath: string, base64Data: string) => {
        const filePath = normalizePath(rawPath)
        const mounted = findMountedDir(filePath)
        if (mounted && mounted.segments.length > 0) {
          try {
            const dirHandle = await resolveDirHandle(mounted.handle, mounted.segments.slice(0, -1), true)
            const fileHandle = await dirHandle.getFileHandle(mounted.segments[mounted.segments.length - 1], { create: true })
            const writable = await fileHandle.createWritable()
            const bytes = base64ToUint8Array(base64Data)
            await writable.write(bytes.buffer as ArrayBuffer)
            await writable.close()
            emitDirChanged()
            return { success: true, path: filePath }
          } catch (error) {
            return { success: false, error: String(error) }
          }
        }
        vfs = loadVfs()
        vfs[filePath] = { type: 'file', content: base64Data, binary: true }
        saveVfs(vfs)
        emitDirChanged()
        return { success: true, path: filePath }
      },

      listFiles: async (rawDir: string) => {
        const res = await api.explorer.readDirectory(rawDir)
        if (!res.success || !res.entries) return { success: true, files: [] }
        return {
          success: true,
          files: res.entries
            .filter((e: FileEntry) => e.type === 'file')
            .map((e: FileEntry) => e.name)
        }
      },

      copyFile: async () => ({ success: false, error: 'File copy is only available in the desktop app' }),
      watchDirectory: async () => ({ success: true }),
      unwatchDirectory: async () => ({ success: true }),
      onDirectoryChanged: (cb: (data?: { dirPath?: string }) => void) => {
        dirChangedListeners.add(cb)
        return () => { dirChangedListeners.delete(cb) }
      },
      onOpenFolder: (cb: (data: { path: string }) => void) => {
        openFolderListeners.add(cb)
        return () => { openFolderListeners.delete(cb) }
      }
    },

    workspace: {
      save: async (name: string, folders: Array<{ path: string; isGitRepo: boolean }>) => {
        const list = loadSavedWorkspaces()
        const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, '_')
        const fileName = `${sanitized}.json`
        const next = list.filter(w => w.fileName !== fileName)
        next.unshift({ name, fileName, folders })
        persistSavedWorkspaces(next)
        return { success: true, path: fileName }
      },
      list: async () => {
        const list = loadSavedWorkspaces()
        return {
          success: true,
          workspaces: list.map(w => ({
            name: w.name,
            fileName: w.fileName,
            folderCount: w.folders.length
          }))
        }
      },
      load: async (fileName: string) => {
        const list = loadSavedWorkspaces()
        const found = list.find(w => w.fileName === fileName)
        if (!found) return { success: false, error: 'Workspace not found' }
        return { success: true, folders: found.folders }
      },
      delete: async (fileName: string) => {
        const list = loadSavedWorkspaces()
        persistSavedWorkspaces(list.filter(w => w.fileName !== fileName))
        return { success: true }
      }
    },

    converter: {
      importFile: async () => {
        await showInAppDialog({
          type: 'info',
          title: 'Desktop Feature',
          message: 'Document conversion (DOCX, ODT, PDF) is available in the desktop Electron app.',
          buttons: ['OK']
        })
        return { success: false, error: 'Desktop only' }
      },
      importWithDialog: async () => {
        await showInAppDialog({
          type: 'info',
          title: 'Desktop Feature',
          message: 'Document conversion (DOCX, ODT, PDF) is available in the desktop Electron app. You can open Markdown, JSON, HTML, and text files directly in the browser.',
          buttons: ['OK']
        })
        return { success: false, error: 'Desktop only' }
      },
      exportFile: async (content: string, format: ExportFormat) => {
        if (format === 'html') {
          const baseName = currentFilePath
            ? getBaseName(currentFilePath).replace(/\.(md|markdown|mdx)$/i, '')
            : 'document'
          const html = buildExportHtmlDocument(content, baseName)
          triggerDownload(`${baseName}.html`, html, 'text/html;charset=utf-8')
          return { success: true }
        }
        await showInAppDialog({
          type: 'info',
          title: 'Desktop Feature',
          message: `Exporting to ${format.toUpperCase()} is available in the desktop Electron app. HTML export works directly in the browser.`,
          buttons: ['OK']
        })
        return { success: false, error: 'Desktop only' }
      },
      importUrl: async () => {
        await showInAppDialog({
          type: 'info',
          title: 'Desktop Feature',
          message: 'Importing web pages from URL requires the desktop Electron app (browsers restrict cross-origin page fetching).',
          buttons: ['OK']
        })
        return { success: false, error: 'Desktop only' }
      },
      onImport: noopUnsub,
      onImportUrl: noopUnsub,
      onExportDocx: noopUnsub,
      onExportOdt: noopUnsub,
      onExportHtml: noopUnsub
    },

    dsh: (() => {
      const eventListeners = new Set<(event: DshStreamEvent) => void>()
      let eventSource: EventSource | null = null

      const unavailableStatus = (error?: string): DshStatus => ({
        state: 'unavailable',
        command: DEFAULT_DSH_SETTINGS.command,
        sessionId: null,
        cwd: null,
        error: error || 'DSH backend requires the Electron desktop app or Vite dev server (`npm run dev:web`).',
        configOptions: []
      })

      const ensureEventSource = () => {
        if (eventSource || typeof EventSource === 'undefined') return
        try {
          eventSource = new EventSource('/api/dsh/events')
          eventSource.onmessage = (msg) => {
            try {
              const event = JSON.parse(msg.data) as DshStreamEvent
              eventListeners.forEach(fn => fn(event))
            } catch {
              // Ignore malformed SSE frames
            }
          }
          eventSource.onerror = () => {
            // Leave closed if running on a static server without /api/dsh
            if (eventSource && eventSource.readyState === EventSource.CLOSED) {
              eventSource = null
            }
          }
        } catch {
          eventSource = null
        }
      }

      const fetchJson = async <T>(url: string, init?: RequestInit): Promise<T> => {
        const res = await fetch(url, {
          headers: { 'Content-Type': 'application/json' },
          ...init
        })
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`)
        }
        return (await res.json()) as T
      }

      const DSH_SETTINGS_STORAGE_KEY = 'markus:dsh:settings:v1'
      let settingsSyncedToServer = false

      const loadStoredDshSettings = (): DshSettings | null => {
        try {
          const raw = localStorage.getItem(DSH_SETTINGS_STORAGE_KEY)
          if (!raw) return null
          const parsed = JSON.parse(raw) as Partial<DshSettings>
          return {
            ...DEFAULT_DSH_SETTINGS,
            ...parsed,
            dshSource: parsed.dshSource ?? 'auto',
            extraEffortAspects: Array.isArray(parsed.extraEffortAspects) && parsed.extraEffortAspects.length > 0
              ? parsed.extraEffortAspects
              : DEFAULT_EXTRA_EFFORT_ASPECTS,
            mcpServers: Array.isArray(parsed.mcpServers) ? parsed.mcpServers : []
          }
        } catch {
          return null
        }
      }

      const persistDshSettings = (settings: DshSettings) => {
        try {
          localStorage.setItem(DSH_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
        } catch {
          // Ignore storage quota errors
        }
      }

      const syncStoredSettingsOnce = async () => {
        if (settingsSyncedToServer) return
        settingsSyncedToServer = true
        const stored = loadStoredDshSettings()
        if (!stored) return
        try {
          await fetchJson<DshSettings>('/api/dsh/settings', {
            method: 'POST',
            body: JSON.stringify(stored)
          })
        } catch {
          // Ignore if dev middleware is unavailable
        }
      }

      return {
        getStatus: async () => {
          try {
            return await fetchJson<DshStatus>('/api/dsh/status')
          } catch {
            return unavailableStatus()
          }
        },
        getSettings: async () => {
          try {
            await syncStoredSettingsOnce()
            const serverSettings = await fetchJson<DshSettings>('/api/dsh/settings')
            return {
              ...DEFAULT_DSH_SETTINGS,
              ...serverSettings,
              mcpServers: Array.isArray(serverSettings.mcpServers) ? serverSettings.mcpServers : []
            }
          } catch {
            return loadStoredDshSettings() ?? { ...DEFAULT_DSH_SETTINGS }
          }
        },
        setSettings: async (patch: Partial<DshSettings>) => {
          const current = loadStoredDshSettings() ?? { ...DEFAULT_DSH_SETTINGS }
          const merged: DshSettings = {
            ...current,
            ...patch,
            mcpServers: patch.mcpServers ?? current.mcpServers ?? []
          }
          persistDshSettings(merged)
          settingsSyncedToServer = true
          try {
            const updated = await fetchJson<DshSettings>('/api/dsh/settings', {
              method: 'POST',
              body: JSON.stringify(patch)
            })
            persistDshSettings(updated)
            return updated
          } catch {
            return merged
          }
        },
        discoverMcpServers: async () => {
          try {
            return await fetchJson<McpServerConfig[]>('/api/dsh/mcp/discover')
          } catch {
            return []
          }
        },
        getRuntimeInfo: async () => {
          const fallback: DshRuntimeInfo = {
            systemAvailable: false,
            systemPath: null,
            systemVersion: null,
            bundledAvailable: false,
            bundledPath: null,
            bundledVersion: null,
            bundledKind: null,
            nodeVersion: 'unknown',
            nodeCompatible: false
          }
          try {
            return await fetchJson<DshRuntimeInfo>('/api/dsh/runtime')
          } catch {
            return fallback
          }
        },
        installBundled: async () => {
          try {
            return await fetchJson<{ success: boolean; info: DshRuntimeInfo; error?: string }>(
              '/api/dsh/runtime/install-bundled',
              { method: 'POST' }
            )
          } catch (err) {
            return {
              success: false,
              info: {
                systemAvailable: false,
                systemPath: null,
                systemVersion: null,
                bundledAvailable: false,
                bundledPath: null,
                bundledVersion: null,
                bundledKind: null,
                nodeVersion: 'unknown',
                nodeCompatible: false
              },
              error: err instanceof Error ? err.message : String(err)
            }
          }
        },
        connect: async (cwd: string) => {
          try {
            await syncStoredSettingsOnce()
            ensureEventSource()
            return await fetchJson<DshStatus>('/api/dsh/connect', {
              method: 'POST',
              body: JSON.stringify({ cwd })
            })
          } catch (err) {
            return unavailableStatus(err instanceof Error ? err.message : undefined)
          }
        },
        newSession: async (cwd: string) => {
          try {
            await syncStoredSettingsOnce()
            ensureEventSource()
            return await fetchJson<DshStatus>('/api/dsh/session/new', {
              method: 'POST',
              body: JSON.stringify({ cwd })
            })
          } catch (err) {
            return unavailableStatus(err instanceof Error ? err.message : undefined)
          }
        },
        setConfigOption: async (configId: string, value: string) => {
          try {
            return await fetchJson('/api/dsh/session/config', {
              method: 'POST',
              body: JSON.stringify({ configId, value })
            })
          } catch (err) {
            return { success: false, error: err instanceof Error ? err.message : String(err) }
          }
        },
        prompt: async (req: CollaboratorTurnRequest) => {
          try {
            ensureEventSource()
            return await fetchJson('/api/dsh/prompt', {
              method: 'POST',
              body: JSON.stringify(req)
            })
          } catch (err) {
            return { success: false, error: err instanceof Error ? err.message : String(err) }
          }
        },
        verifyNow: async (params: { cwd: string; activeFilePath?: string | null; comments?: CollaboratorTurnRequest['comments'] }) => {
          try {
            ensureEventSource()
            return await fetchJson('/api/dsh/verify', {
              method: 'POST',
              body: JSON.stringify(params)
            })
          } catch (err) {
            return { success: false, error: err instanceof Error ? err.message : String(err) }
          }
        },
        cancel: async () => {
          try {
            return await fetchJson('/api/dsh/cancel', { method: 'POST' })
          } catch {
            return { success: false }
          }
        },
        resolvePermission: async (requestId: string, optionId: 'allow-once' | 'reject-once' | 'cancel') => {
          try {
            return await fetchJson('/api/dsh/permission', {
              method: 'POST',
              body: JSON.stringify({ requestId, optionId })
            })
          } catch {
            return { success: false }
          }
        },
        onEvent: (cb: (event: DshStreamEvent) => void) => {
          eventListeners.add(cb)
          ensureEventSource()
          return () => {
            eventListeners.delete(cb)
            if (eventListeners.size === 0 && eventSource) {
              eventSource.close()
              eventSource = null
            }
          }
        }
      }
    })()
  }

  return api
}

/**
 * Installs the web compatibility bridge onto `window.electron`.
 */
export function installWebBridge(): void {
  const win = window as WindowWithFsAccess
  win.__markusWebBridge = true
  window.electron = createWebBridge()
}
