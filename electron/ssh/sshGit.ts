/**
 * Remote Git over SSH
 *
 * Runs native `git -C <dir>` commands directly on the remote host via the
 * multiplexed OpenSSH transport (`sshClient.ts`), avoiding slow network-FS
 * stat storms and providing full status, diff, show HEAD, commit, pull, push,
 * branch, and stash parity with local repositories.
 */

import {
  RemotePathParts,
  formatRemotePath,
  joinRemotePath,
  parseRemotePath,
  relativeRemotePath,
  requireValidRemotePath,
  shellQuote
} from './remotePath'
import { SshExecOptions, execRemote, readRemoteFile, writeRemoteFile } from './sshClient'

export interface ParsedGitStatus {
  current: string | null
  tracking: string | null
  files: Array<{ path: string; index: string; working_dir: string }>
  ahead: number
  behind: number
}

export interface RemoteGitFileStatus {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed'
}

export interface RemoteDiffHunk {
  startLine: number
  endLine: number
  type: 'added' | 'modified'
}

const VALID_GIT_CONFIG_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*$/

/**
 * Validates a branch name to prevent Git option injection (e.g. `--force`, `--orphan`).
 */
export function validateGitBranchName(branch: string): string {
  const clean = branch.trim()
  if (
    !clean ||
    clean.startsWith('-') ||
    clean.startsWith('/') ||
    clean.endsWith('/') ||
    clean.endsWith('.') ||
    clean.endsWith('.lock') ||
    clean.includes('..') ||
    clean.includes('@{') ||
    clean.includes('//') ||
    /[\s~^:?*[\]\\]/.test(clean) ||
    clean.includes('\0')
  ) {
    throw new Error(`Invalid Git branch name: ${branch}`)
  }
  return clean
}

/**
 * Validates a Git config key to prevent option injection (e.g. `--file=...`).
 */
export function validateGitConfigKey(key: string): string {
  const clean = key.trim()
  if (!VALID_GIT_CONFIG_KEY_RE.test(clean)) {
    throw new Error(`Invalid Git config key: ${key}`)
  }
  return clean
}

/**
 * Runs a `git -C` command in a single SSH round-trip, automatically resolving a
 * file path to its parent directory on the remote host.
 */
function runRemoteGit(
  parts: RemotePathParts,
  gitArgs: string[],
  options: SshExecOptions & { dirPath?: string; noOptionalLocks?: boolean } = {}
) {
  const target = options.dirPath ?? parts.remotePath
  const quotedArgs = gitArgs.map(shellQuote).join(' ')
  const lockFlags = options.noOptionalLocks ? '--no-optional-locks ' : ''
  const lockEnv = options.noOptionalLocks ? 'GIT_OPTIONAL_LOCKS=0 ' : ''
  const script = [
    `d=${shellQuote(target)}`,
    'if [ ! -d "$d" ]; then d=$(dirname -- "$d"); fi',
    `${lockEnv}GIT_TERMINAL_PROMPT=0 git ${lockFlags}-C "$d" ${quotedArgs}`
  ].join('\n')
  return execRemote(parts, script, options)
}

/**
 * Pure parser for `git status --porcelain=v1 -b -z --untracked-files=all`.
 * NUL-delimited output handles spaces, Unicode, and renames unambiguously.
 */
export function parsePorcelainStatusZ(raw: string): ParsedGitStatus {
  const result: ParsedGitStatus = {
    current: null,
    tracking: null,
    files: [],
    ahead: 0,
    behind: 0
  }

  if (!raw) return result

  const records = raw.split('\0')
  let idx = 0

  if (records[0]?.startsWith('## ')) {
    const header = records[0].slice(3)
    idx = 1

    const noCommitsMatch = header.match(/^(?:No commits yet|Initial commit) on (.+)$/)
    if (noCommitsMatch) {
      result.current = noCommitsMatch[1].trim()
    } else if (!header.startsWith('HEAD (no branch)')) {
      const bracketIdx = header.indexOf(' [')
      const branchPart = bracketIdx === -1 ? header : header.slice(0, bracketIdx)
      const metaPart = bracketIdx === -1 ? '' : header.slice(bracketIdx + 2, -1)

      const dotsIdx = branchPart.indexOf('...')
      if (dotsIdx === -1) {
        result.current = branchPart.trim()
      } else {
        result.current = branchPart.slice(0, dotsIdx).trim()
        result.tracking = branchPart.slice(dotsIdx + 3).trim()
      }

      const aheadMatch = metaPart.match(/ahead (\d+)/)
      const behindMatch = metaPart.match(/behind (\d+)/)
      if (aheadMatch) result.ahead = Number(aheadMatch[1])
      if (behindMatch) result.behind = Number(behindMatch[1])
    }
  }

  while (idx < records.length) {
    const entry = records[idx++]
    if (!entry || entry.length < 4) continue
    const index = entry[0]
    const workingDir = entry[1]
    const filePath = entry.slice(3)

    // In porcelain -z mode, rename/copy entries are followed by a second NUL-terminated orig path
    if (index === 'R' || index === 'C' || workingDir === 'R' || workingDir === 'C') {
      idx++
    }

    result.files.push({
      path: filePath,
      index,
      working_dir: workingDir
    })
  }

  return result
}

/**
 * Pure parser for unified=0 diff hunk headers (`@@ -old[,oldCount] +start[,newCount] @@`).
 * Anchored to line start so `@@ ... @@` inside Markdown body text never creates false hunks.
 */
export function parseUnifiedDiffHunks(diffText: string): RemoteDiffHunk[] {
  if (!diffText) return []
  const hunks: RemoteDiffHunk[] = []
  const hunkRegex = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm
  let match: RegExpExecArray | null

  while ((match = hunkRegex.exec(diffText)) !== null) {
    const oldCount = match[1] !== undefined ? parseInt(match[1], 10) : 1
    const startLine = parseInt(match[2], 10)
    const lineCount = match[3] !== undefined ? parseInt(match[3], 10) : 1
    if (lineCount > 0) {
      hunks.push({
        startLine,
        endLine: startLine + lineCount - 1,
        type: oldCount === 0 ? 'added' : 'modified'
      })
    }
  }

  return hunks
}

export async function isRemoteGitRepo(sshPath: string, options: SshExecOptions = {}): Promise<boolean> {
  try {
    const parts = requireValidRemotePath(sshPath)
    const res = await runRemoteGit(parts, ['rev-parse', '--is-inside-work-tree'], {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true
    })
    return res.exitCode === 0 && res.stdout.toString('utf-8').trim() === 'true'
  } catch {
    return false
  }
}

export async function getRemoteGitRoot(sshPath: string, options: SshExecOptions = {}): Promise<string | null> {
  try {
    const parts = requireValidRemotePath(sshPath)
    const res = await runRemoteGit(parts, ['rev-parse', '--show-toplevel'], {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true
    })
    if (res.exitCode !== 0) return null
    const root = res.stdout.toString('utf-8').trim()
    return root.startsWith('/') ? formatRemotePath(parts.authority, root) : null
  } catch {
    return null
  }
}

export async function getRemoteGitStatus(
  sshPath: string,
  options: SshExecOptions = {}
): Promise<ParsedGitStatus> {
  const parts = requireValidRemotePath(sshPath)
  const res = await runRemoteGit(
    parts,
    ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all'],
    { ...options, noOptionalLocks: true }
  )
  return parsePorcelainStatusZ(res.stdout.toString('utf-8'))
}

export async function getRemoteExplorerGitStatus(
  sshGitRoot: string,
  options: SshExecOptions = {}
): Promise<RemoteGitFileStatus[]> {
  const parsed = await getRemoteGitStatus(sshGitRoot, options)
  const files: RemoteGitFileStatus[] = []

  for (const file of parsed.files) {
    let status: RemoteGitFileStatus['status'] | null = null
    if (file.index === 'U' || file.working_dir === 'U') {
      status = 'modified'
    } else if (file.index === 'M' || file.working_dir === 'M') {
      status = 'modified'
    } else if (file.index === 'A') {
      status = 'added'
    } else if (file.index === 'D' || file.working_dir === 'D') {
      status = 'deleted'
    } else if (file.index === 'R') {
      status = 'renamed'
    } else if (file.index === '?' && file.working_dir === '?') {
      status = 'untracked'
    }

    if (status) {
      files.push({
        path: joinRemotePath(sshGitRoot, file.path),
        status
      })
    }
  }

  return files
}

export async function getRemoteFileDiffHunks(
  sshFilePath: string,
  options: SshExecOptions = {}
): Promise<RemoteDiffHunk[]> {
  const gitRoot = await getRemoteGitRoot(sshFilePath, options)
  if (!gitRoot) return []

  const rel = relativeRemotePath(gitRoot, sshFilePath)
  if (!rel) return []

  const rootParts = requireValidRemotePath(gitRoot)
  let res = await runRemoteGit(rootParts, ['diff', 'HEAD', '--unified=0', '--', rel], {
    ...options,
    noOptionalLocks: true,
    allowNonZero: true
  })
  // Fallback for repos with no commits yet (unborn HEAD)
  if (res.exitCode !== 0) {
    res = await runRemoteGit(rootParts, ['diff', '--unified=0', '--', rel], {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true
    })
  }
  if (res.exitCode !== 0) return []
  return parseUnifiedDiffHunks(res.stdout.toString('utf-8'))
}

export async function getRemoteScopedGitDiff(
  sshWorkspacePath: string,
  editedFiles: string[],
  maxChars = 14000,
  options: SshExecOptions = {}
): Promise<string | null> {
  try {
    const parts = requireValidRemotePath(sshWorkspacePath)
    const cleanFiles = editedFiles.map(f => {
      const parsed = parseRemotePath(f)
      return parsed ? parsed.remotePath : f
    })
    const args = cleanFiles.length > 0 ? ['diff', 'HEAD', '--', ...cleanFiles] : ['diff', 'HEAD']
    let res = await runRemoteGit(parts, args, {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true,
      timeoutMs: 10_000
    })
    if (res.exitCode !== 0) {
      const fallbackArgs = cleanFiles.length > 0 ? ['diff', '--', ...cleanFiles] : ['diff']
      res = await runRemoteGit(parts, fallbackArgs, {
        ...options,
        noOptionalLocks: true,
        allowNonZero: true,
        timeoutMs: 10_000
      })
    }
    const out = res.stdout.toString('utf-8').trim()
    if (!out) return null
    return out.length > maxChars
      ? `${out.slice(0, maxChars)}\n... (diff truncated to ${maxChars} chars)`
      : out
  } catch {
    return null
  }
}

export async function showRemoteGitFile(
  sshFilePath: string,
  options: SshExecOptions = {}
): Promise<{ success: boolean; content?: string | null; error?: string }> {
  try {
    const gitRoot = await getRemoteGitRoot(sshFilePath, options)
    if (!gitRoot) return { success: true, content: null }

    const rel = relativeRemotePath(gitRoot, sshFilePath)
    if (!rel) return { success: true, content: null }

    const rootParts = requireValidRemotePath(gitRoot)
    const res = await runRemoteGit(rootParts, ['show', `HEAD:${rel}`], {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true
    })

    if (res.exitCode !== 0) {
      const msg = res.stderr
      if (
        msg.includes('does not exist') ||
        msg.includes('exists on disk') ||
        msg.includes('fatal: path') ||
        msg.includes('unknown revision') ||
        msg.includes('bad revision') ||
        msg.includes('invalid object name')
      ) {
        return { success: true, content: null }
      }
      return { success: false, error: msg || 'Failed to read HEAD version' }
    }

    return { success: true, content: res.stdout.toString('utf-8') }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}

export async function remoteGitBranches(
  sshPath: string,
  options: SshExecOptions = {}
): Promise<{ all: string[]; current: string }> {
  const parts = requireValidRemotePath(sshPath)
  const res = await runRemoteGit(parts, ['branch', '--format=%(HEAD)\t%(refname:short)'], {
    ...options,
    noOptionalLocks: true
  })
  const all: string[] = []
  let current = ''
  for (const line of res.stdout.toString('utf-8').split('\n')) {
    if (!line.trim()) continue
    const [head, name] = line.split('\t')
    if (!name) continue
    all.push(name.trim())
    if (head.trim() === '*') current = name.trim()
  }
  return { all, current }
}

export async function remoteGitCheckout(sshPath: string, branch: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  const safeBranch = validateGitBranchName(branch)
  await runRemoteGit(parts, ['checkout', safeBranch, '--'], options)
}

export async function remoteGitPull(sshPath: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['pull'], { ...options, timeoutMs: 30_000 })
}

export async function remoteGitPush(sshPath: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['push'], { ...options, timeoutMs: 30_000 })
}

export async function remoteGitFetch(sshPath: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['fetch'], { ...options, timeoutMs: 30_000 })
}

export async function remoteGitAdd(sshPath: string, files: string[], options: SshExecOptions = {}): Promise<void> {
  if (files.length === 0) return
  const parts = requireValidRemotePath(sshPath)
  const normalized = files.map(f => {
    const parsed = parseRemotePath(f)
    if (parsed) {
      if (parsed.authority !== parts.authority) {
        throw new Error(`Cannot stage file from different SSH host: ${f}`)
      }
      return parsed.remotePath
    }
    return f
  })
  await runRemoteGit(parts, ['add', '--', ...normalized], options)
}

export async function remoteGitAddAll(sshPath: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['add', '-A'], options)
}

export async function remoteGitCommit(sshPath: string, message: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['commit', '-m', message], options)
}

export async function remoteGitStash(sshPath: string, options: SshExecOptions = {}): Promise<boolean> {
  const parts = requireValidRemotePath(sshPath)
  const before = await runRemoteGit(parts, ['rev-parse', '-q', '--verify', 'refs/stash'], {
    ...options,
    allowNonZero: true
  })
  await runRemoteGit(parts, ['stash'], options)
  const after = await runRemoteGit(parts, ['rev-parse', '-q', '--verify', 'refs/stash'], {
    ...options,
    allowNonZero: true
  })
  const beforeSha = before.exitCode === 0 ? before.stdout.toString('utf-8').trim() : ''
  const afterSha = after.exitCode === 0 ? after.stdout.toString('utf-8').trim() : ''
  return Boolean(afterSha && afterSha !== beforeSha)
}

export async function remoteGitStashPop(sshPath: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['stash', 'pop'], options)
}

export async function remoteGitAbortMerge(sshPath: string, options: SshExecOptions = {}): Promise<void> {
  const parts = requireValidRemotePath(sshPath)
  await runRemoteGit(parts, ['merge', '--abort'], options)
}

export async function remoteGitGetConfig(
  sshPath: string,
  key: string,
  options: SshExecOptions = {}
): Promise<string | null> {
  try {
    const parts = requireValidRemotePath(sshPath)
    const safeKey = validateGitConfigKey(key)
    const res = await runRemoteGit(parts, ['config', '--get', '--', safeKey], {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true
    })
    return res.exitCode === 0 ? res.stdout.toString('utf-8').trim() : null
  } catch {
    return null
  }
}

export async function remoteGitGetCollaborators(
  sshPath: string,
  options: SshExecOptions = {}
): Promise<string[]> {
  try {
    const parts = requireValidRemotePath(sshPath)
    const res = await runRemoteGit(parts, ['shortlog', '-sn', '--all', '--no-merges'], {
      ...options,
      noOptionalLocks: true,
      allowNonZero: true
    })
    if (res.exitCode !== 0) return []
    return res.stdout
      .toString('utf-8')
      .trim()
      .split('\n')
      .map(line => line.trim().replace(/^\d+\t/, ''))
      .filter(Boolean)
  } catch {
    return []
  }
}

export async function remoteGitWriteResolution(
  sshFilePath: string,
  content: string,
  options: SshExecOptions = {}
): Promise<void> {
  await writeRemoteFile(sshFilePath, content, options)
  const gitRoot = await getRemoteGitRoot(sshFilePath, options)
  if (!gitRoot) throw new Error('Not a remote git repository')
  const rel = relativeRemotePath(gitRoot, sshFilePath)
  if (!rel) throw new Error('File is outside remote git repository')
  await remoteGitAdd(gitRoot, [rel], options)
}

async function readRemoteFileIfInsideRepo(
  repoOrFilePath: string,
  candidateFilePath: string | null,
  options: SshExecOptions = {}
): Promise<string | undefined> {
  if (!candidateFilePath || !parseRemotePath(candidateFilePath)) return undefined
  const gitRoot = await getRemoteGitRoot(repoOrFilePath, options)
  if (!gitRoot) return undefined
  const rel = relativeRemotePath(gitRoot, candidateFilePath)
  if (!rel || rel === '.') return undefined
  try {
    return (await readRemoteFile(candidateFilePath, options)).toString('utf-8')
  } catch {
    return undefined
  }
}

export async function remoteGitPullWithConflictDetection(
  sshRepoOrFilePath: string,
  currentFilePath: string | null = null,
  options: SshExecOptions = {}
): Promise<{ success: boolean; content?: string; hasConflicts: boolean; error?: string }> {
  try {
    const parts = requireValidRemotePath(sshRepoOrFilePath)
    const res = await runRemoteGit(parts, ['pull'], {
      ...options,
      timeoutMs: 30_000,
      allowNonZero: true
    })
    const combined = `${res.stdout.toString('utf-8')}\n${res.stderr}`

    if (res.exitCode === 0) {
      const content = await readRemoteFileIfInsideRepo(sshRepoOrFilePath, currentFilePath, options)
      return { success: true, content, hasConflicts: false }
    }

    if (combined.includes('CONFLICT') || combined.includes('Merge conflict')) {
      const content = await readRemoteFileIfInsideRepo(sshRepoOrFilePath, currentFilePath, options)
      return { success: true, content, hasConflicts: true }
    }

    return {
      success: false,
      error: res.stderr || res.stdout.toString('utf-8').trim() || `git pull failed (exit ${res.exitCode})`,
      hasConflicts: false
    }
  } catch (error) {
    return { success: false, error: String(error), hasConflicts: false }
  }
}

export async function remoteGitPushWithConflictHandling(
  sshRepoOrFilePath: string,
  currentFilePath: string | null,
  options: SshExecOptions = {}
): Promise<{ success: boolean; content?: string; hasConflicts: boolean; error?: string }> {
  try {
    const parts = requireValidRemotePath(sshRepoOrFilePath)
    const firstPush = await runRemoteGit(parts, ['push'], {
      ...options,
      timeoutMs: 30_000,
      allowNonZero: true
    })
    if (firstPush.exitCode === 0) {
      return { success: true, hasConflicts: false }
    }

    const pushCombined = `${firstPush.stdout.toString('utf-8')}\n${firstPush.stderr}`
    if (
      pushCombined.includes('rejected') ||
      pushCombined.includes('non-fast-forward') ||
      pushCombined.includes('fetch first') ||
      pushCombined.includes('behind')
    ) {
      const createdStash = await remoteGitStash(sshRepoOrFilePath, options)
      const pullRes = await runRemoteGit(parts, ['pull'], {
        ...options,
        timeoutMs: 30_000,
        allowNonZero: true
      })
      const pullCombined = `${pullRes.stdout.toString('utf-8')}\n${pullRes.stderr}`
      if (pullRes.exitCode !== 0) {
        if (pullCombined.includes('CONFLICT') || pullCombined.includes('conflict')) {
          const content = await readRemoteFileIfInsideRepo(sshRepoOrFilePath, currentFilePath, options)
          return { success: true, content, hasConflicts: true }
        }
        return { success: false, error: pullCombined.trim(), hasConflicts: false }
      }

      if (createdStash) {
        const popRes = await runRemoteGit(parts, ['stash', 'pop'], { ...options, allowNonZero: true })
        const popCombined = `${popRes.stdout.toString('utf-8')}\n${popRes.stderr}`
        if (popRes.exitCode !== 0 && (popCombined.includes('CONFLICT') || popCombined.includes('conflict'))) {
          const content = await readRemoteFileIfInsideRepo(sshRepoOrFilePath, currentFilePath, options)
          return { success: true, content, hasConflicts: true }
        }
        if (popRes.exitCode !== 0) {
          return { success: false, error: popCombined.trim(), hasConflicts: false }
        }
      }

      const content = await readRemoteFileIfInsideRepo(sshRepoOrFilePath, currentFilePath, options)
      if (content && content.includes('<<<<<<<') && content.includes('>>>>>>>')) {
        return { success: true, content, hasConflicts: true }
      }

      await remoteGitPush(sshRepoOrFilePath, options)
      return { success: true, hasConflicts: false }
    }

    return {
      success: false,
      error: firstPush.stderr || firstPush.stdout.toString('utf-8').trim() || `git push failed (exit ${firstPush.exitCode})`,
      hasConflicts: false
    }
  } catch (error) {
    return { success: false, error: String(error), hasConflicts: false }
  }
}
