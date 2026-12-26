/**
 * Remote SSH Path Utilities (Main Process)
 *
 * Canonical URI representation, strict input validation, POSIX path manipulation,
 * and shell-injection-safe quoting for Remote SSH Workspaces:
 *   `ssh://[user@]host[:port]/absolute/remote/path`
 *
 * All SSH hosts, usernames, and ports are validated strictly to prevent OpenSSH
 * option injection (e.g. hosts starting with `-`) or whitespace smuggling.
 */

export interface RemotePathParts {
  /** Full authority portion without scheme, e.g. `lab@ferocitee` or `lab@ferocitee:2222` */
  authority: string
  /** SSH target passed to `ssh -- <target>`, e.g. `lab@ferocitee` or `ferocitee` */
  target: string
  /** Optional username */
  user?: string
  /** Hostname or `~/.ssh/config` alias */
  host: string
  /** Optional non-default TCP port (1..65535) */
  port?: number
  /** Normalized POSIX absolute path on the remote host, always starting with `/` */
  remotePath: string
}

export interface ParsedSshConnectInput {
  user?: string
  host: string
  port?: number
  /** Raw remote path as entered by the user (may start with `~`, `/`, or be relative) */
  path: string
}

const VALID_USER_RE = /^[A-Za-z0-9._-]+$/
const VALID_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const VALID_IPV6_RE = /^\[[0-9A-Fa-f:]+(?:%[A-Za-z0-9._-]+)?\]$/

/**
 * Validates an SSH hostname (or `~/.ssh/config` alias, or bracketed IPv6 with optional zone ID).
 * Rejects leading `-` (OpenSSH option injection), whitespace, slashes, and shell chars.
 */
export function isValidSshHost(host: string): boolean {
  if (!host || host.length > 255) return false
  if (host.startsWith('-')) return false
  return VALID_HOST_RE.test(host) || VALID_IPV6_RE.test(host)
}

/**
 * Validates an optional SSH username.
 */
export function isValidSshUser(user: string): boolean {
  if (!user || user.length > 128) return false
  if (user.startsWith('-')) return false
  return VALID_USER_RE.test(user)
}

/**
 * Validates an optional TCP port number.
 */
export function isValidSshPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

/**
 * Returns true if the given path string starts with Markus's remote SSH URI scheme.
 */
export function isRemotePath(p: string | null | undefined): boolean {
  return typeof p === 'string' && p.startsWith('ssh://')
}

/**
 * Normalizes a POSIX absolute path (collapses duplicate slashes, resolves `.` and `..`,
 * strips trailing slash except root `/`).
 */
export function normalizePosixPath(remotePath: string): string {
  const raw = remotePath.startsWith('/') ? remotePath : `/${remotePath}`
  const segments = raw.split('/')
  const stack: string[] = []
  for (const seg of segments) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      stack.pop()
    } else {
      stack.push(seg)
    }
  }
  return '/' + stack.join('/')
}

/**
 * Parses an authority string (`[user@]host[:port]`) with strict validation.
 */
export function parseAuthority(authority: string): {
  user?: string
  host: string
  port?: number
  target: string
  authority: string
} | null {
  if (!authority) return null

  let rest = authority
  let user: string | undefined

  const atIdx = rest.lastIndexOf('@')
  if (atIdx !== -1) {
    user = rest.slice(0, atIdx)
    rest = rest.slice(atIdx + 1)
    if (!isValidSshUser(user)) return null
  }

  let host = rest
  let port: number | undefined

  if (rest.startsWith('[')) {
    const closeIdx = rest.indexOf(']')
    if (closeIdx === -1) return null
    host = rest.slice(0, closeIdx + 1)
    const afterBracket = rest.slice(closeIdx + 1)
    if (afterBracket) {
      if (!afterBracket.startsWith(':')) return null
      const portStr = afterBracket.slice(1)
      if (!/^\d+$/.test(portStr)) return null
      port = Number(portStr)
      if (!isValidSshPort(port)) return null
    }
  } else {
    const colonIdx = rest.lastIndexOf(':')
    if (colonIdx !== -1) {
      const portStr = rest.slice(colonIdx + 1)
      if (!/^\d+$/.test(portStr)) return null
      port = Number(portStr)
      if (!isValidSshPort(port)) return null
      host = rest.slice(0, colonIdx)
    }
  }

  if (!isValidSshHost(host)) return null

  const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const target = user ? `${user}@${bareHost}` : bareHost
  const canonicalAuthority = `${user ? `${user}@` : ''}${host}${port ? `:${port}` : ''}`

  return { user, host, port, target, authority: canonicalAuthority }
}

/**
 * Parses a canonical `ssh://[user@]host[:port]/path` URI.
 * Returns null if the string is not a valid remote SSH URI.
 */
export function parseRemotePath(uri: string | null | undefined): RemotePathParts | null {
  if (!uri || !isRemotePath(uri)) return null

  const withoutScheme = uri.slice('ssh://'.length)
  const slashIdx = withoutScheme.indexOf('/')
  if (slashIdx <= 0) return null

  const authorityStr = withoutScheme.slice(0, slashIdx)
  const rawPath = withoutScheme.slice(slashIdx)

  const auth = parseAuthority(authorityStr)
  if (!auth) return null

  if (rawPath.includes('\0')) return null

  return {
    authority: auth.authority,
    target: auth.target,
    user: auth.user,
    host: auth.host,
    port: auth.port,
    remotePath: normalizePosixPath(rawPath)
  }
}

/**
 * Strict version of `parseRemotePath` that throws on malformed `ssh://` URIs
 * so callers never silently fall back to local filesystem execution.
 */
export function requireValidRemotePath(uri: string): RemotePathParts {
  const parsed = parseRemotePath(uri)
  if (!parsed) {
    throw new Error(`Invalid SSH URI: ${uri}`)
  }
  return parsed
}

/**
 * Builds a canonical `ssh://authority/path` URI.
 */
export function formatRemotePath(authority: string, remotePath: string): string {
  const auth = parseAuthority(authority)
  if (!auth) {
    throw new Error(`Invalid SSH authority: ${authority}`)
  }
  return `ssh://${auth.authority}${normalizePosixPath(remotePath)}`
}

/**
 * Builds an authority string from user, host, and optional port.
 */
export function buildAuthority(host: string, user?: string, port?: number): string {
  const cleanHost = host.trim()
  const cleanUser = user?.trim() || undefined
  if (!isValidSshHost(cleanHost)) {
    throw new Error(`Invalid SSH host: ${host}`)
  }
  if (cleanUser && !isValidSshUser(cleanUser)) {
    throw new Error(`Invalid SSH username: ${user}`)
  }
  if (port !== undefined && !isValidSshPort(port)) {
    throw new Error(`Invalid SSH port: ${port}`)
  }
  return `${cleanUser ? `${cleanUser}@` : ''}${cleanHost}${port ? `:${port}` : ''}`
}

/**
 * Joins one or more POSIX segments onto a canonical `ssh://` base URI.
 */
export function joinRemotePath(baseUri: string, ...segments: string[]): string {
  const parsed = requireValidRemotePath(baseUri)
  const combined = [parsed.remotePath, ...segments].join('/')
  return `ssh://${parsed.authority}${normalizePosixPath(combined)}`
}

/**
 * Returns the parent directory URI of a remote SSH path.
 */
export function dirnameRemotePath(uri: string): string {
  const parsed = parseRemotePath(uri)
  if (!parsed) return uri
  if (parsed.remotePath === '/') return uri
  const idx = parsed.remotePath.lastIndexOf('/')
  const parent = idx <= 0 ? '/' : parsed.remotePath.slice(0, idx)
  return `ssh://${parsed.authority}${parent}`
}

/**
 * Returns the final path segment (basename) of a remote SSH path.
 */
export function basenameRemotePath(uri: string): string {
  const parsed = parseRemotePath(uri)
  if (!parsed) return uri.split('/').filter(Boolean).pop() || uri
  return parsed.remotePath.split('/').filter(Boolean).pop() || parsed.remotePath
}

/**
 * Computes the POSIX relative path from `remoteRootUri` to `remoteFileUri`
 * (must share the same SSH authority).
 */
export function relativeRemotePath(remoteRootUri: string, remoteFileUri: string): string | null {
  const root = parseRemotePath(remoteRootUri)
  const file = parseRemotePath(remoteFileUri)
  if (!root || !file || root.authority !== file.authority) return null

  const rootPrefix = root.remotePath === '/' ? '/' : `${root.remotePath}/`
  if (file.remotePath === root.remotePath) return '.'
  if (file.remotePath.startsWith(rootPrefix)) {
    return file.remotePath.slice(rootPrefix.length)
  }
  return null
}

/**
 * Parses flexible user input for connecting to an SSH folder:
 * - `lab@ferocitee:~/Git/markus-the-writer`
 * - `ferocitee:/srv/docs`
 * - `lab@[::1]:~/repo` / `[::1]:2222:~/repo` / `[::1]:2222`
 * - `ssh://lab@ferocitee:2222/home/lab/repo`
 * - `ssh://ferocitee/~/repo`
 */
export function parseSshConnectInput(raw: string): ParsedSshConnectInput | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (trimmed.startsWith('ssh://')) {
    const rest = trimmed.slice('ssh://'.length)
    const slashIdx = rest.indexOf('/')
    if (slashIdx <= 0) {
      const auth = parseAuthority(rest)
      if (!auth) return null
      return { user: auth.user, host: auth.host, port: auth.port, path: '~' }
    }
    const auth = parseAuthority(rest.slice(0, slashIdx))
    if (!auth) return null
    let p = rest.slice(slashIdx)
    if (p.startsWith('/~')) {
      p = p.slice(1)
    }
    return { user: auth.user, host: auth.host, port: auth.port, path: p || '~' }
  }

  // Handle bracketed IPv6 with optional `user@` prefix (e.g. `lab@[::1]:~/repo`, `[::1]:2222`, `[::1]:2222:~/repo`)
  const ipv6Match = trimmed.match(/^(?:([^@:\s/]+)@)?(\[[^\]]+\])(?::(.*))?$/)
  if (ipv6Match) {
    const [, userPart, hostPart, tail] = ipv6Match
    const auth = parseAuthority(`${userPart ? `${userPart}@` : ''}${hostPart}`)
    if (!auth) return null
    if (tail === undefined || tail === '') {
      return { user: auth.user, host: auth.host, port: undefined, path: '~' }
    }
    if (/^\d+$/.test(tail)) {
      const portNum = Number(tail)
      if (!isValidSshPort(portNum)) return null
      return { user: auth.user, host: auth.host, port: portNum, path: '~' }
    }
    const portAndPath = tail.match(/^(\d+):(.*)$/)
    if (portAndPath) {
      const portNum = Number(portAndPath[1])
      if (!isValidSshPort(portNum)) return null
      return { user: auth.user, host: auth.host, port: portNum, path: portAndPath[2] || '~' }
    }
    return { user: auth.user, host: auth.host, port: undefined, path: tail || '~' }
  }

  // SCP-style `[user@]host[:port]:path` (or `[user@]host` defaulting to `~`)
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx === -1) {
    const auth = parseAuthority(trimmed)
    if (!auth) return null
    return { user: auth.user, host: auth.host, port: auth.port, path: '~' }
  }

  const authPart = trimmed.slice(0, colonIdx)
  const pathPart = trimmed.slice(colonIdx + 1)

  const auth = parseAuthority(authPart)
  if (!auth) return null

  const portPrefixMatch = pathPart.match(/^(\d+):(.*)$/)
  if (portPrefixMatch) {
    const portNum = Number(portPrefixMatch[1])
    if (!isValidSshPort(portNum)) return null
    return {
      user: auth.user,
      host: auth.host,
      port: portNum,
      path: portPrefixMatch[2] || '~'
    }
  }

  return {
    user: auth.user,
    host: auth.host,
    port: auth.port,
    path: pathPart || '~'
  }
}

/**
 * Strictly POSIX-single-quotes a string for safe inclusion inside a `/bin/sh` script.
 * Must always be executed inside a POSIX `/bin/sh` wrapper (`wrapPosixCommand`) so
 * non-POSIX remote login shells like `fish` or `csh` never interpret the quoting.
 */
export function shellQuote(value: string): string {
  if (value.includes('\0')) {
    throw new Error('Refusing to shell-quote string containing NUL byte')
  }
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Converts a user-supplied remote path (which may begin with `~` or `~/...`)
 * into a safe POSIX `/bin/sh` expression that expands `$HOME` on the remote host
 * without allowing shell injection in the remainder of the path.
 */
export function shellQuoteRemotePath(remotePath: string): string {
  if (remotePath === '' || remotePath === '~') {
    return '"$HOME"'
  }
  if (remotePath.startsWith('~/')) {
    return `"$HOME/"${shellQuote(remotePath.slice(2))}`
  }
  return shellQuote(remotePath)
}
