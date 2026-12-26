/**
 * Remote SSH Path Utilities (Renderer)
 *
 * Lightweight pure helpers for detecting, parsing, normalizing, and displaying
 * canonical `ssh://[user@]host[:port]/path` URIs across Workspace, FolderPanel,
 * EditsPanel, TabBar, StatusBar, CollaboratorPanel, and RemoteFolderDialog.
 */

export interface RemotePathDisplay {
  authority: string
  hostLabel: string
  remotePath: string
  name: string
}

export interface ParsedSshInput {
  user?: string
  host: string
  port?: number
  path: string
}

const VALID_USER_RE = /^[A-Za-z0-9._-]+$/
const VALID_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const VALID_IPV6_RE = /^\[[0-9A-Fa-f:]+(?:%[A-Za-z0-9._-]+)?\]$/

export function isRemotePath(p: string | null | undefined): boolean {
  return typeof p === 'string' && p.startsWith('ssh://')
}

function normalizePosix(rawPath: string): string {
  const rooted = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  const stack: string[] = []
  for (const seg of rooted.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') stack.pop()
    else stack.push(seg)
  }
  return '/' + stack.join('/')
}

export function parseRemoteUri(uri: string | null | undefined): RemotePathDisplay | null {
  if (!uri || !isRemotePath(uri)) return null
  const withoutScheme = uri.slice('ssh://'.length)
  const slashIdx = withoutScheme.indexOf('/')
  if (slashIdx <= 0) return null

  const authority = withoutScheme.slice(0, slashIdx)
  const remotePath = normalizePosix(withoutScheme.slice(slashIdx))
  const name = remotePath.split('/').filter(Boolean).pop() || '/'

  return {
    authority,
    hostLabel: authority,
    remotePath,
    name
  }
}

/**
 * Returns a clean short display name for either a local path or an `ssh://` URI.
 */
export function getPathDisplayName(p: string): string {
  const remote = parseRemoteUri(p)
  if (remote) {
    return remote.remotePath === '/' ? remote.hostLabel : remote.name
  }
  return p.split('/').filter(Boolean).pop() || p
}

/**
 * Returns the parent directory of a local path or canonical `ssh://` URI,
 * preserving the root slash (`ssh://authority/`) for files at remote root.
 */
export function getParentWorkspacePath(filePath: string): string | null {
  if (!filePath || filePath === '/') return null
  const remote = parseRemoteUri(filePath)
  if (remote) {
    if (remote.remotePath === '/') return null
    const idx = remote.remotePath.lastIndexOf('/')
    const parent = idx <= 0 ? '/' : remote.remotePath.slice(0, idx)
    return `ssh://${remote.authority}${parent}`
  }
  const idx = filePath.lastIndexOf('/')
  if (idx < 0) return null
  return idx === 0 ? '/' : filePath.slice(0, idx)
}

/**
 * Returns true if `targetPath` equals `folderPath` or sits directly/nested inside it,
 * handling both root directories (`/` and `ssh://host/`) and normal directories cleanly.
 */
export function isPathInsideFolder(targetPath: string, folderPath: string): boolean {
  if (!targetPath || !folderPath) return false
  if (targetPath === folderPath) return true
  const prefix = folderPath.endsWith('/') ? folderPath : `${folderPath}/`
  return targetPath.startsWith(prefix)
}

/**
 * Finds the most specific (longest-matching) workspace folder enclosing `filePath`.
 */
export function findEnclosingFolder<T extends string>(filePath: string | null | undefined, folders: T[]): T | null {
  if (!filePath || folders.length === 0) return null
  let best: T | null = null
  for (const folder of folders) {
    if (isPathInsideFolder(filePath, folder)) {
      if (!best || folder.length > best.length) {
        best = folder
      }
    }
  }
  return best
}

/**
 * Joins a child name onto a folder path (works for both local POSIX paths and `ssh://` URIs).
 */
export function joinWorkspacePath(parentPath: string, childName: string): string {
  const cleanChild = childName.replace(/^\/+/, '')
  const remote = parseRemoteUri(parentPath)
  if (remote) {
    return `ssh://${remote.authority}${normalizePosix(`${remote.remotePath}/${cleanChild}`)}`
  }
  if (parentPath.endsWith('/')) {
    return `${parentPath}${cleanChild}`
  }
  return `${parentPath}/${cleanChild}`
}

/**
 * Resolves a file path reported by a remote DSH agent (e.g. `/home/lab/repo/doc.md`
 * or `../docs/guide.md`) back into a canonical `ssh://` URI when the workspace
 * is a remote SSH folder.
 */
export function resolvePathAgainstWorkspace(reportedPath: string, workspaceRoot?: string | null): string {
  if (!reportedPath) return reportedPath
  if (isRemotePath(reportedPath)) return reportedPath
  if (!workspaceRoot || !isRemotePath(workspaceRoot)) return reportedPath

  const remoteRoot = parseRemoteUri(workspaceRoot)
  if (!remoteRoot) return reportedPath

  if (reportedPath.startsWith('/')) {
    return `ssh://${remoteRoot.authority}${normalizePosix(reportedPath)}`
  }
  const combined = `${remoteRoot.remotePath}/${reportedPath}`
  return `ssh://${remoteRoot.authority}${normalizePosix(combined)}`
}

/**
 * Parses flexible user input like `lab@ferocitee:~/Git/repo`, `ferocitee:/srv/app`,
 * `lab@[::1]:~/repo`, or `ssh://lab@ferocitee:2222/home/lab/repo` for RemoteFolderDialog.
 */
export function parseSshQuickSpec(raw: string): ParsedSshInput | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const parseAuth = (auth: string): { user?: string; host: string; port?: number } | null => {
    let rest = auth
    let user: string | undefined
    const atIdx = rest.lastIndexOf('@')
    if (atIdx !== -1) {
      user = rest.slice(0, atIdx)
      rest = rest.slice(atIdx + 1)
      if (!user || user.startsWith('-') || !VALID_USER_RE.test(user)) return null
    }
    let host = rest
    let port: number | undefined
    if (rest.startsWith('[')) {
      const closeIdx = rest.indexOf(']')
      if (closeIdx === -1) return null
      host = rest.slice(0, closeIdx + 1)
      const tail = rest.slice(closeIdx + 1)
      if (tail) {
        if (!tail.startsWith(':') || !/^\d+$/.test(tail.slice(1))) return null
        port = Number(tail.slice(1))
      }
    } else {
      const colonIdx = rest.lastIndexOf(':')
      if (colonIdx !== -1) {
        const portStr = rest.slice(colonIdx + 1)
        if (!/^\d+$/.test(portStr)) return null
        port = Number(portStr)
        host = rest.slice(0, colonIdx)
      }
    }
    if (!host || host.startsWith('-') || (!VALID_HOST_RE.test(host) && !VALID_IPV6_RE.test(host))) {
      return null
    }
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      return null
    }
    return { user, host, port }
  }

  if (trimmed.startsWith('ssh://')) {
    const rest = trimmed.slice('ssh://'.length)
    const slashIdx = rest.indexOf('/')
    const authStr = slashIdx === -1 ? rest : rest.slice(0, slashIdx)
    const auth = parseAuth(authStr)
    if (!auth) return null
    let p = slashIdx === -1 ? '~' : rest.slice(slashIdx)
    if (p.startsWith('/~')) p = p.slice(1)
    return { ...auth, path: p || '~' }
  }

  // Handle `[user@][ipv6][:port][:path]`
  const ipv6Match = trimmed.match(/^(?:([^@:\s/]+)@)?(\[[^\]]+\])(?::(.*))?$/)
  if (ipv6Match) {
    const [, userPart, hostPart, tail] = ipv6Match
    const auth = parseAuth(`${userPart ? `${userPart}@` : ''}${hostPart}`)
    if (!auth) return null
    if (tail === undefined || tail === '') return { ...auth, path: '~' }
    if (/^\d+$/.test(tail)) {
      const portNum = Number(tail)
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null
      return { ...auth, port: portNum, path: '~' }
    }
    const portAndPath = tail.match(/^(\d+):(.*)$/)
    if (portAndPath) {
      const portNum = Number(portAndPath[1])
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null
      return { ...auth, port: portNum, path: portAndPath[2] || '~' }
    }
    return { ...auth, path: tail || '~' }
  }

  const colonIdx = trimmed.indexOf(':')
  if (colonIdx === -1) {
    const auth = parseAuth(trimmed)
    return auth ? { ...auth, path: '~' } : null
  }

  const auth = parseAuth(trimmed.slice(0, colonIdx))
  if (!auth) return null
  const restAfterHost = trimmed.slice(colonIdx + 1)
  const portPrefixMatch = restAfterHost.match(/^(\d+):(.*)$/)
  if (portPrefixMatch) {
    const portNum = Number(portPrefixMatch[1])
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null
    return { ...auth, port: portNum, path: portPrefixMatch[2] || '~' }
  }
  return { ...auth, path: restAfterHost || '~' }
}
