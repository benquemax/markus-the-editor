/**
 * Native OpenSSH Transport Client
 *
 * Executes remote filesystem and command operations over the host's native `ssh`
 * binary using OpenSSH ControlMaster multiplexing (on POSIX), automatically
 * honoring `~/.ssh/config` aliases, ProxyJump, `ssh-agent`, and hardware keys
 * with zero extra npm dependencies.
 *
 * Security & Shell Portability:
 * - Every remote script is base64-wrapped through `/bin/sh -c` (`wrapPosixCommand`)
 *   so non-POSIX remote login shells (`fish`, `csh`, `tcsh`) and `zsh` `NOMATCH`
 *   cannot misparse quoting, cause injection, or fail on empty globs.
 * - ControlMaster sockets live inside an unpredictable `0700` per-process temp
 *   directory (`/tmp/mkssh-XXXXXX`) short enough to stay well below macOS's
 *   104-byte `sockaddr_un.sun_path` limit.
 * - `proc.stdin` always handles `EPIPE`, stdout is bounded against OOM, and
 *   timeouts escalate `SIGTERM` -> `SIGKILL`.
 */

import { spawn } from 'child_process'
import fs from 'fs'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import {
  RemotePathParts,
  buildAuthority,
  dirnameRemotePath,
  formatRemotePath,
  isValidSshHost,
  joinRemotePath,
  requireValidRemotePath,
  shellQuote,
  shellQuoteRemotePath
} from './remotePath'

export interface SshExecOptions {
  /** Raw bytes or UTF-8 string piped to the remote command's stdin */
  stdin?: Buffer | string
  /** Command timeout in milliseconds (default: 20_000) */
  timeoutMs?: number
  /** Maximum bytes buffered from stdout before aborting (default: 64 MiB) */
  maxStdoutBytes?: number
  /** When true, non-zero exit codes resolve instead of rejecting */
  allowNonZero?: boolean
  /** Disable ControlMaster multiplexing (useful for isolated tests) */
  disableControlMaster?: boolean
  /** Additional OpenSSH CLI arguments (used by automated integration tests) */
  extraArgs?: string[]
}

export interface SshExecResult {
  stdout: Buffer
  stderr: string
  exitCode: number
}

export interface RemoteFileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

export interface SshConfigHostEntry {
  alias: string
  hostName?: string
  user?: string
  port?: number
}

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_STDOUT_BYTES = 64 * 1024 * 1024 // 64 MiB
const activeAuthorities = new Map<string, Pick<RemotePathParts, 'authority' | 'target' | 'port'>>()
let processControlDir: string | null = null

/**
 * Wraps a POSIX `/bin/sh` script in a base64-decoded `/bin/sh -c` invocation whose
 * outer single-quoted payload contains ONLY `[A-Za-z0-9+/= %$()|->/.]` — zero `'`,
 * `\`, `!`, or newlines. Parsed identically by `sh`, `dash`, `bash`, `zsh`, `fish`,
 * `csh`, and `tcsh`, while preserving stdin (binary writes / ACP stdio) and TTYs.
 */
export function wrapPosixCommand(posixScript: string): string {
  const b64 = Buffer.from(posixScript, 'utf-8').toString('base64')
  return `/bin/sh -c 'eval "$(printf %s ${b64} | (base64 -d 2>/dev/null || base64 -D))"'`
}

function getControlSocketDir(): string | null {
  if (process.platform === 'win32') return null
  if (processControlDir && fs.existsSync(processControlDir)) {
    return processControlDir
  }
  // Use `/tmp` on POSIX so ControlPath stays < 70 bytes even on macOS (104-byte sun_path limit)
  // while `mkdtempSync` guarantees an unpredictable 0700 directory owned by this user.
  const baseTmp = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir()
  try {
    processControlDir = fs.mkdtempSync(path.join(baseTmp, 'mkssh-'))
    fs.chmodSync(processControlDir, 0o700)
    return processControlDir
  } catch {
    return null
  }
}

/**
 * Builds hardened OpenSSH CLI arguments for command or interactive TTY execution.
 * Registers the authority for clean ControlMaster teardown on shutdown.
 */
export function buildSshArgs(
  parts: Pick<RemotePathParts, 'target' | 'port'> & { authority?: string },
  options: { disableControlMaster?: boolean; extraArgs?: string[]; tty?: boolean } = {}
): string[] {
  const args: string[] = []

  if (options.tty) {
    args.push('-t')
  } else {
    args.push('-T')
    args.push('-o', 'BatchMode=yes')
  }

  args.push(
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3'
  )

  if (!options.disableControlMaster) {
    const controlDir = getControlSocketDir()
    if (controlDir) {
      args.push(
        '-o', 'ControlMaster=auto',
        '-o', `ControlPath=${path.join(controlDir, 'cm-%C')}`,
        '-o', 'ControlPersist=10m'
      )
      const authorityKey = parts.authority || `${parts.target}${parts.port ? `:${parts.port}` : ''}`
      activeAuthorities.set(authorityKey, {
        authority: authorityKey,
        target: parts.target,
        port: parts.port
      })
    }
  }

  if (parts.port) {
    args.push('-p', String(parts.port))
  }

  if (options.extraArgs && options.extraArgs.length > 0) {
    args.push(...options.extraArgs)
  }

  args.push('--', parts.target)
  return args
}

/**
 * Runs a POSIX `/bin/sh` script on a remote SSH host via `wrapPosixCommand` and
 * captures raw stdout bytes, stderr text, and exit code.
 */
export function execRemote(
  parts: RemotePathParts,
  posixScript: string,
  options: SshExecOptions = {}
): Promise<SshExecResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES
  const args = [
    ...buildSshArgs(parts, {
      disableControlMaster: options.disableControlMaster,
      extraArgs: options.extraArgs
    }),
    wrapPosixCommand(posixScript)
  ]

  return new Promise((resolve, reject) => {
    const proc = spawn('ssh', args, {
      stdio: ['pipe', 'pipe', 'pipe']
    })

    // Prevent unhandled EPIPE crashes if ssh exits while stdin is still writing
    proc.stdin.on('error', () => {})

    const stdoutChunks: Buffer[] = []
    let stdoutBytes = 0
    const stderrChunks: Buffer[] = []
    let settled = false
    let killEscalation: NodeJS.Timeout | null = null

    const abortProcess = (reason: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
      killEscalation = setTimeout(() => {
        if (proc.exitCode === null) {
          try { proc.kill('SIGKILL') } catch { /* ignore */ }
        }
      }, 1000)
      reject(reason)
    }

    const timer = setTimeout(() => {
      abortProcess(new Error(`SSH command timed out after ${timeoutMs}ms on ${parts.authority}`))
    }, timeoutMs)

    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > maxStdoutBytes) {
        abortProcess(new Error(`Remote output exceeded ${Math.round(maxStdoutBytes / (1024 * 1024))} MB limit on ${parts.authority}`))
        return
      }
      stdoutChunks.push(chunk)
    })

    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk))

    proc.once('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killEscalation) clearTimeout(killEscalation)
      const enoent = (err as NodeJS.ErrnoException).code === 'ENOENT'
      reject(new Error(enoent ? 'OpenSSH client (`ssh`) not found in PATH.' : `SSH failed: ${err.message}`))
    })

    proc.once('close', (code) => {
      if (killEscalation) clearTimeout(killEscalation)
      if (settled) return
      settled = true
      clearTimeout(timer)
      const exitCode = code ?? 1
      const stdout = Buffer.concat(stdoutChunks)
      const stderr = Buffer.concat(stderrChunks).toString('utf-8').trim()

      if (exitCode !== 0 && !options.allowNonZero) {
        const stdoutPreview = stdout.toString('utf-8').trim()
        const detail = stderr || stdoutPreview || `SSH command exited with code ${exitCode} on ${parts.authority}`
        reject(new Error(detail))
        return
      }

      resolve({ stdout, stderr, exitCode })
    })

    if (options.stdin !== undefined) {
      proc.stdin.end(options.stdin)
    } else {
      proc.stdin.end()
    }
  })
}

/**
 * Verifies SSH connectivity, resolves `~` or relative paths to an absolute
 * canonical path on the remote host, confirms the target is a directory, and
 * detects whether it sits inside a Git repository.
 */
export async function resolveRemoteDirectory(
  input: { host: string; user?: string; port?: number; path: string },
  options: SshExecOptions = {}
): Promise<{
  canonicalPath: string
  resolvedRemotePath: string
  isGitRepo: boolean
  gitRoot: string | null
}> {
  const authority = buildAuthority(input.host, input.user, input.port)
  const probeParts = requireValidRemotePath(formatRemotePath(authority, '/'))
  const quotedTarget = shellQuoteRemotePath(input.path)

  const script = [
    `target=${quotedTarget}`,
    'if [ ! -d "$target" ]; then printf "Directory does not exist: %s\\n" "$target" >&2; exit 2; fi',
    'resolved=$(cd -- "$target" && pwd -P) || exit 2',
    'git_root=$(GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 git --no-optional-locks -C "$resolved" rev-parse --show-toplevel 2>/dev/null || true)',
    'printf "%s\\0%s\\0" "$resolved" "$git_root"'
  ].join('\n')

  const res = await execRemote(probeParts, script, { ...options, timeoutMs: options.timeoutMs ?? 15_000 })
  const partsOut = res.stdout.toString('utf-8').split('\0')
  const resolvedRemotePath = partsOut[0] || ''
  const rawGitRoot = partsOut[1] || ''

  if (!resolvedRemotePath.startsWith('/')) {
    throw new Error(`Could not resolve remote directory: ${input.path}`)
  }

  const canonicalPath = formatRemotePath(authority, resolvedRemotePath)
  const gitRoot = rawGitRoot.startsWith('/') ? formatRemotePath(authority, rawGitRoot) : null

  return {
    canonicalPath,
    resolvedRemotePath,
    isGitRepo: Boolean(gitRoot),
    gitRoot
  }
}

/**
 * Lists non-hidden entries in a remote directory (excluding `node_modules`),
 * sorted directories-first alphabetically to match local `explorer:readDirectory`.
 */
export async function readRemoteDirectory(
  sshDirPath: string,
  options: SshExecOptions = {}
): Promise<RemoteFileEntry[]> {
  const parts = requireValidRemotePath(sshDirPath)
  const script = [
    `cd -- ${shellQuote(parts.remotePath)} || exit 1`,
    'for f in *; do',
    '  [ -e "$f" ] || [ -L "$f" ] || continue',
    '  [ "$f" = "node_modules" ] && continue',
    '  if [ -d "$f" ]; then printf "D\\t%s\\0" "$f"; else printf "F\\t%s\\0" "$f"; fi',
    'done'
  ].join('\n')

  const res = await execRemote(parts, script, options)
  const raw = res.stdout.toString('utf-8')
  const records = raw.split('\0').filter(Boolean)

  const entries: RemoteFileEntry[] = []
  for (const record of records) {
    const tabIdx = record.indexOf('\t')
    if (tabIdx !== 1) continue
    const kind = record[0]
    const name = record.slice(2)
    if (!name || name === '.' || name === '..' || name.startsWith('.')) continue
    entries.push({
      name,
      path: joinRemotePath(sshDirPath, name),
      type: kind === 'D' ? 'directory' : 'file'
    })
  }

  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

/**
 * Reads a remote file as raw bytes (binary-safe for both UTF-8 text and images/media).
 */
export async function readRemoteFile(
  sshFilePath: string,
  options: SshExecOptions = {}
): Promise<Buffer> {
  const parts = requireValidRemotePath(sshFilePath)
  const res = await execRemote(parts, `cat -- ${shellQuote(parts.remotePath)}`, options)
  return res.stdout
}

/**
 * Atomically writes bytes or UTF-8 text to a remote file via stdin streaming.
 * - Uses `mktemp` (0600 `O_CREAT|O_EXCL`) to prevent symlink/predictable-path attacks
 * - Preserves existing file permissions (e.g. `0600` secrets or `0755` scripts)
 * - Follows symlinks cleanly without destroying the link
 * - Cleans up temp files on `EXIT`, `INT`, `TERM`, and `HUP`
 */
export async function writeRemoteFile(
  sshFilePath: string,
  data: Buffer | string,
  options: SshExecOptions & { createParents?: boolean } = {}
): Promise<void> {
  const parts = requireValidRemotePath(sshFilePath)
  const parentParts = requireValidRemotePath(dirnameRemotePath(sshFilePath))
  const quotedTarget = shellQuote(parts.remotePath)
  const quotedParent = shellQuote(parentParts.remotePath)

  const script = [
    ...(options.createParents ? [`mkdir -p -- ${quotedParent} || exit 1`] : []),
    `target=${quotedTarget}`,
    'if [ -L "$target" ]; then',
    '  resolved=$(readlink -f -- "$target" 2>/dev/null || true)',
    '  if [ -n "$resolved" ]; then target="$resolved"; fi',
    'fi',
    'dir=$(dirname -- "$target")',
    'tmp=$(mktemp "${dir}/.markus.XXXXXX") || exit 1',
    'cleanup() { rm -f -- "$tmp"; }',
    'trap cleanup EXIT INT TERM HUP',
    'if [ -e "$target" ]; then',
    '  chmod --reference="$target" -- "$tmp" 2>/dev/null || {',
    '    mode=$(stat -f "%Lp" -- "$target" 2>/dev/null || stat -c "%a" -- "$target" 2>/dev/null || echo 644)',
    '    chmod "$mode" -- "$tmp" 2>/dev/null || true',
    '  }',
    'else',
    '  chmod 644 -- "$tmp" 2>/dev/null || true',
    'fi',
    'cat > "$tmp" || exit 1',
    'mv -f -- "$tmp" "$target" || exit 1',
    'trap - EXIT INT TERM HUP'
  ].join('\n')

  await execRemote(parts, script, {
    ...options,
    stdin: typeof data === 'string' ? Buffer.from(data, 'utf-8') : data
  })
}

/**
 * Creates a new empty file on the remote host (atomic noclobber; rejects existing files & symlinks).
 */
export async function createRemoteFile(
  sshFilePath: string,
  options: SshExecOptions = {}
): Promise<void> {
  const parts = requireValidRemotePath(sshFilePath)
  const quoted = shellQuote(parts.remotePath)
  const script = [
    `if [ -e ${quoted} ] || [ -L ${quoted} ]; then echo "File already exists" >&2; exit 1; fi`,
    `( set -C; : > ${quoted} )`
  ].join('\n')
  await execRemote(parts, script, options)
}

/**
 * Creates a new directory on the remote host (rejects existing paths & symlinks).
 */
export async function createRemoteDirectory(
  sshDirPath: string,
  options: SshExecOptions = {}
): Promise<void> {
  const parts = requireValidRemotePath(sshDirPath)
  const quoted = shellQuote(parts.remotePath)
  const script = [
    `if [ -e ${quoted} ] || [ -L ${quoted} ]; then echo "Directory already exists" >&2; exit 1; fi`,
    `mkdir -p -- ${quoted}`
  ].join('\n')
  await execRemote(parts, script, options)
}

/**
 * Lists filenames in a remote directory (returns `[]` if directory doesn't exist).
 */
export async function listRemoteFiles(
  sshDirPath: string,
  options: SshExecOptions = {}
): Promise<string[]> {
  const parts = requireValidRemotePath(sshDirPath)
  const quoted = shellQuote(parts.remotePath)
  const script = [
    `if [ ! -d ${quoted} ]; then exit 0; fi`,
    `cd -- ${quoted} || exit 1`,
    'for f in * .*; do',
    '  [ -e "$f" ] || [ -L "$f" ] || continue',
    '  [ "$f" = "." ] || [ "$f" = ".." ] && continue',
    '  printf "%s\\0" "$f"',
    'done'
  ].join('\n')
  const res = await execRemote(parts, script, options)
  return res.stdout.toString('utf-8').split('\0').filter(Boolean)
}

/**
 * Copies a local file to a remote SSH destination path.
 */
export async function copyLocalFileToRemote(
  localSourcePath: string,
  sshDestPath: string,
  options: SshExecOptions = {}
): Promise<void> {
  const buf = await fsp.readFile(localSourcePath)
  await writeRemoteFile(sshDestPath, buf, { ...options, createParents: true })
}

/**
 * Copies a file directly on the same remote SSH host without buffering through local RAM.
 */
export async function copyRemoteFileSameHost(
  sshSourcePath: string,
  sshDestPath: string,
  options: SshExecOptions = {}
): Promise<void> {
  const src = requireValidRemotePath(sshSourcePath)
  const dst = requireValidRemotePath(sshDestPath)
  if (src.authority !== dst.authority) {
    const data = await readRemoteFile(sshSourcePath, options)
    await writeRemoteFile(sshDestPath, data, { ...options, createParents: true })
    return
  }
  const dstParent = requireValidRemotePath(dirnameRemotePath(sshDestPath))
  const script = [
    `mkdir -p -- ${shellQuote(dstParent.remotePath)} || exit 1`,
    `cp -p -- ${shellQuote(src.remotePath)} ${shellQuote(dst.remotePath)}`
  ].join('\n')
  await execRemote(src, script, options)
}

/**
 * Pure parser for `~/.ssh/config` `Host` blocks (skips wildcards, resets on `Match`,
 * honors OpenSSH first-value-wins semantics, and validates aliases).
 */
export function parseSshConfigHosts(configText: string): SshConfigHostEntry[] {
  const entries: SshConfigHostEntry[] = []
  let current: SshConfigHostEntry[] = []

  for (const rawLine of configText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue

    const match = line.match(/^([A-Za-z]+)(?:\s+|\s*=\s*)(.+)$/)
    if (!match) continue
    const key = match[1].toLowerCase()
    const value = match[2].trim()

    if (key === 'match') {
      current = []
      continue
    }

    if (key === 'host') {
      const aliases = value
        .split(/\s+/)
        .filter(a => a && !a.includes('*') && !a.includes('?') && !a.startsWith('!') && isValidSshHost(a))
      current = aliases.map(alias => ({ alias }))
      entries.push(...current)
    } else if (current.length > 0) {
      if (key === 'hostname') {
        for (const item of current) {
          if (item.hostName === undefined) item.hostName = value
        }
      } else if (key === 'user') {
        for (const item of current) {
          if (item.user === undefined) item.user = value
        }
      } else if (key === 'port' && /^\d+$/.test(value)) {
        const port = Number(value)
        if (port >= 1 && port <= 65535) {
          for (const item of current) {
            if (item.port === undefined) item.port = port
          }
        }
      }
    }
  }

  const seen = new Set<string>()
  return entries.filter(e => {
    if (seen.has(e.alias)) return false
    seen.add(e.alias)
    return true
  })
}

/**
 * Discovers named SSH host aliases from the user's `~/.ssh/config`.
 */
export async function listSshConfigHosts(): Promise<SshConfigHostEntry[]> {
  try {
    const configPath = path.join(os.homedir(), '.ssh', 'config')
    const raw = await fsp.readFile(configPath, 'utf-8')
    return parseSshConfigHosts(raw)
  } catch {
    return []
  }
}

/**
 * Gracefully terminates all OpenSSH ControlMaster sockets opened during this session
 * (with a 2-second timeout per host so shutdown never hangs) and removes the temp socket dir.
 */
export async function closeAllControlMasters(): Promise<void> {
  const controlDir = processControlDir
  const targets = Array.from(activeAuthorities.values())
  activeAuthorities.clear()

  if (controlDir && targets.length > 0) {
    const closes = targets.map(parts => new Promise<void>(resolve => {
      const args = [
        '-O', 'exit',
        '-o', `ControlPath=${path.join(controlDir, 'cm-%C')}`,
        ...(parts.port ? ['-p', String(parts.port)] : []),
        '--',
        parts.target
      ]
      const proc = spawn('ssh', args, { stdio: 'ignore' })
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL') } catch { /* ignore */ }
        resolve()
      }, 2000)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      proc.once('close', done)
      proc.once('error', done)
    }))
    await Promise.all(closes)
  }

  if (controlDir) {
    processControlDir = null
    try {
      fs.rmSync(controlDir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup errors
    }
  }
}
