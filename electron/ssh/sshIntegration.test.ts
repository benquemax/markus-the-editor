/**
 * Real OpenSSH End-to-End Integration Test
 *
 * Spins up an ephemeral, unprivileged `sshd` daemon bound to `127.0.0.1` using
 * a throwaway ed25519 keypair in `os.tmpdir()` (zero touch on host SSH config
 * or keys) and verifies:
 * - Remote directory resolution (Git repo and plain non-Git directory)
 * - Directory listing with spaces/quotes & dotfile/node_modules exclusion
 * - Binary-safe atomic write & read round-trips (UTF-8 + PNG bytes with NULs)
 * - Remote Git status, diff hunks, show HEAD, scoped diff, stage & commit
 * - Real-time remote file watcher detecting external edits on disk
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { ChildProcess, execFileSync, spawn } from 'child_process'
import fs from 'fs'
import fsp from 'fs/promises'
import net from 'net'
import os from 'os'
import path from 'path'
import type { BrowserWindow } from 'electron'
import {
  copyLocalFileToRemote,
  createRemoteDirectory,
  createRemoteFile,
  listRemoteFiles,
  readRemoteDirectory,
  readRemoteFile,
  resolveRemoteDirectory,
  SshExecOptions,
  writeRemoteFile
} from './sshClient'
import {
  getRemoteExplorerGitStatus,
  getRemoteFileDiffHunks,
  getRemoteGitRoot,
  getRemoteScopedGitDiff,
  isRemoteGitRepo,
  remoteGitAddAll,
  remoteGitCommit,
  showRemoteGitFile
} from './sshGit'
import { joinRemotePath } from './remotePath'
import { stopAllRemoteFileWatchers, unwatchRemoteFile, watchRemoteFile } from './sshWatcher'

function findBinary(candidates: string[]): string | null {
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return null
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

async function waitForPort(port: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const ok = await new Promise<boolean>(resolve => {
      const sock = net.createConnection({ host: '127.0.0.1', port })
      sock.once('connect', () => {
        sock.destroy()
        resolve(true)
      })
      sock.once('error', () => {
        sock.destroy()
        resolve(false)
      })
    })
    if (ok) return
    await new Promise(r => setTimeout(r, 80))
  }
  throw new Error(`sshd did not listen on 127.0.0.1:${port} within ${timeoutMs}ms`)
}

const sshdBin = process.platform === 'linux'
  ? findBinary(['/usr/sbin/sshd', '/usr/bin/sshd'])
  : null
const sshKeygenBin = process.platform === 'linux'
  ? findBinary(['/usr/bin/ssh-keygen', '/bin/ssh-keygen'])
  : null

const describeSsh = sshdBin && sshKeygenBin ? describe : describe.skip

describeSsh('real OpenSSH end-to-end integration', () => {
  let tmpDir: string
  let repoDir: string
  let plainDir: string
  let sshdProc: ChildProcess | null = null
  let port = 0
  let sshOpts: SshExecOptions = {}
  const currentUser = os.userInfo().username

  beforeAll(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'markus-ssh-e2e-'))
    const sshDir = path.join(tmpDir, 'sshd')
    repoDir = path.join(tmpDir, 'remote-repo')
    plainDir = path.join(tmpDir, 'plain-dir')
    await fsp.mkdir(sshDir, { recursive: true, mode: 0o700 })
    await fsp.mkdir(repoDir, { recursive: true })
    await fsp.mkdir(plainDir, { recursive: true })

    // Generate throwaway host & client ed25519 keys
    const hostKey = path.join(sshDir, 'host_ed25519')
    const clientKey = path.join(sshDir, 'client_ed25519')
    const authKeys = path.join(sshDir, 'authorized_keys')
    execFileSync(sshKeygenBin!, ['-t', 'ed25519', '-N', '', '-f', hostKey], { stdio: 'ignore' })
    execFileSync(sshKeygenBin!, ['-t', 'ed25519', '-N', '', '-f', clientKey], { stdio: 'ignore' })
    await fsp.copyFile(`${clientKey}.pub`, authKeys)
    await fsp.chmod(authKeys, 0o600)

    port = await getFreePort()
    const sshdConfig = path.join(sshDir, 'sshd_config')
    await fsp.writeFile(
      sshdConfig,
      [
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        `HostKey ${hostKey}`,
        `AuthorizedKeysFile ${authKeys}`,
        `PidFile ${path.join(sshDir, 'sshd.pid')}`,
        'PubkeyAuthentication yes',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'UsePAM no',
        'StrictModes no',
        'Subsystem sftp internal-sftp'
      ].join('\n') + '\n',
      'utf-8'
    )

    sshdProc = spawn(sshdBin!, ['-D', '-e', '-f', sshdConfig], { stdio: 'pipe' })
    await waitForPort(port)

    sshOpts = {
      disableControlMaster: true,
      extraArgs: [
        '-i', clientKey,
        '-o', 'IdentitiesOnly=yes',
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=/dev/null',
        '-o', 'LogLevel=ERROR'
      ]
    }

    // Seed remote Git repo
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Markus Test'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@markus.local'], { cwd: repoDir, stdio: 'ignore' })
    await fsp.writeFile(path.join(repoDir, 'README.md'), '# Remote Repo\n\nOriginal line.\n', 'utf-8')
    await fsp.writeFile(path.join(repoDir, "agent's note.md"), 'Draft with space & quote.\n', 'utf-8')
    await fsp.mkdir(path.join(repoDir, 'node_modules'), { recursive: true })
    await fsp.writeFile(path.join(repoDir, '.hidden'), 'secret', 'utf-8')
    execFileSync('git', ['add', 'README.md', "agent's note.md"], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: repoDir, stdio: 'ignore' })

    // Seed non-Git plain directory
    await fsp.writeFile(path.join(plainDir, 'notes.md'), '# Plain Folder\n', 'utf-8')
  }, 15_000)

  afterAll(async () => {
    stopAllRemoteFileWatchers()
    if (sshdProc) {
      sshdProc.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 150))
      sshdProc = null
    }
    if (tmpDir) {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('resolves remote Git and non-Git directories and rejects missing paths', async () => {
    const gitRes = await resolveRemoteDirectory(
      { host: '127.0.0.1', user: currentUser, port, path: repoDir },
      sshOpts
    )
    expect(gitRes.isGitRepo).toBe(true)
    expect(gitRes.canonicalPath).toBe(`ssh://${currentUser}@127.0.0.1:${port}${repoDir}`)
    expect(gitRes.gitRoot).toBe(gitRes.canonicalPath)

    const plainRes = await resolveRemoteDirectory(
      { host: '127.0.0.1', user: currentUser, port, path: plainDir },
      sshOpts
    )
    expect(plainRes.isGitRepo).toBe(false)
    expect(plainRes.gitRoot).toBeNull()

    await expect(
      resolveRemoteDirectory(
        { host: '127.0.0.1', user: currentUser, port, path: path.join(tmpDir, 'does-not-exist') },
        sshOpts
      )
    ).rejects.toThrow(/Directory does not exist/)
  })

  it('lists directories safely (spaces/quotes included, dotfiles and node_modules excluded) and supports atomic text + binary I/O', async () => {
    const remoteRepoUri = `ssh://${currentUser}@127.0.0.1:${port}${repoDir}`
    const entries = await readRemoteDirectory(remoteRepoUri, sshOpts)
    const names = entries.map(e => e.name)
    expect(names).toContain('README.md')
    expect(names).toContain("agent's note.md")
    expect(names).not.toContain('.hidden')
    expect(names).not.toContain('node_modules')

    // Create subfolder + file + copy local binary PNG bytes losslessly
    const docsUri = joinRemotePath(remoteRepoUri, 'docs')
    await createRemoteDirectory(docsUri, sshOpts)
    const newFileUri = joinRemotePath(docsUri, 'fresh.md')
    await createRemoteFile(newFileUri, sshOpts)
    await writeRemoteFile(newFileUri, '# Fresh\n\nUnicode: ääkköset 🚀\n', sshOpts)
    expect((await readRemoteFile(newFileUri, sshOpts)).toString('utf-8')).toBe('# Fresh\n\nUnicode: ääkköset 🚀\n')

    // Binary safety check with NUL bytes & high bytes
    const localBin = path.join(tmpDir, 'sample.bin')
    const sampleBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0xff, 0x0a, 0x0d, 0x1a])
    await fsp.writeFile(localBin, sampleBytes)
    const remoteBinUri = joinRemotePath(docsUri, 'sample.bin')
    await copyLocalFileToRemote(localBin, remoteBinUri, sshOpts)
    expect(await readRemoteFile(remoteBinUri, sshOpts)).toEqual(sampleBytes)

    const listed = await listRemoteFiles(docsUri, sshOpts)
    expect(listed.sort()).toEqual(['fresh.md', 'sample.bin'])

    // Verify empty directory listing works cleanly (no zsh NOMATCH / missing entry artifacts)
    const emptyDirUri = joinRemotePath(remoteRepoUri, 'empty-dir')
    await createRemoteDirectory(emptyDirUri, sshOpts)
    expect(await readRemoteDirectory(emptyDirUri, sshOpts)).toEqual([])
    expect(await listRemoteFiles(emptyDirUri, sshOpts)).toEqual([])

    // Verify writeRemoteFile preserves restrictive file permissions (e.g. 0600)
    const secretFile = path.join(plainDir, 'secret.txt')
    await fsp.writeFile(secretFile, 'v1', { mode: 0o600 })
    await fsp.chmod(secretFile, 0o600)
    const secretUri = joinRemotePath(`ssh://${currentUser}@127.0.0.1:${port}${plainDir}`, 'secret.txt')
    await writeRemoteFile(secretUri, 'v2-updated', sshOpts)
    const st = await fsp.stat(secretFile)
    expect(st.mode & 0o777).toBe(0o600)
    expect((await readRemoteFile(secretUri, sshOpts)).toString('utf-8')).toBe('v2-updated')
  })

  it('supports remote Git status, HEAD show, diff hunks, scoped diff, stage, and commit', async () => {
    const remoteRepoUri = `ssh://${currentUser}@127.0.0.1:${port}${repoDir}`
    const readmeUri = joinRemotePath(remoteRepoUri, 'README.md')
    const untrackedUri = joinRemotePath(remoteRepoUri, 'docs', 'fresh.md')

    expect(await isRemoteGitRepo(remoteRepoUri, sshOpts)).toBe(true)
    expect(await getRemoteGitRoot(readmeUri, sshOpts)).toBe(remoteRepoUri)

    // Edit README.md over SSH
    await writeRemoteFile(readmeUri, '# Remote Repo\n\nEdited by agent!\nAdded line.\n', sshOpts)

    const statuses = await getRemoteExplorerGitStatus(remoteRepoUri, sshOpts)
    expect(statuses).toEqual(
      expect.arrayContaining([
        { path: readmeUri, status: 'modified' },
        { path: untrackedUri, status: 'untracked' }
      ])
    )

    // HEAD version still returns original committed content; untracked returns null
    const headReadme = await showRemoteGitFile(readmeUri, sshOpts)
    expect(headReadme).toEqual({ success: true, content: '# Remote Repo\n\nOriginal line.\n' })
    const headUntracked = await showRemoteGitFile(untrackedUri, sshOpts)
    expect(headUntracked).toEqual({ success: true, content: null })

    // Diff hunks and scoped diff for Advocatus Diaboli
    const hunks = await getRemoteFileDiffHunks(readmeUri, sshOpts)
    expect(hunks).toEqual([{ startLine: 3, endLine: 4, type: 'modified' }])

    const scopedDiff = await getRemoteScopedGitDiff(remoteRepoUri, [readmeUri], 12000, sshOpts)
    expect(scopedDiff).toContain('-Original line.')
    expect(scopedDiff).toContain('+Edited by agent!')

    // Stage all and commit remotely
    await remoteGitAddAll(remoteRepoUri, sshOpts)
    await remoteGitCommit(remoteRepoUri, 'Agent edits verified via Markus', sshOpts)

    const afterCommit = await getRemoteExplorerGitStatus(remoteRepoUri, sshOpts)
    expect(afterCommit).toEqual([])
    const newHead = await showRemoteGitFile(readmeUri, sshOpts)
    expect(newHead).toEqual({ success: true, content: '# Remote Repo\n\nEdited by agent!\nAdded line.\n' })
  })

  it('detects external remote agent edits via watchRemoteFile', async () => {
    const remotePlainUri = `ssh://${currentUser}@127.0.0.1:${port}${plainDir}`
    const notesUri = joinRemotePath(remotePlainUri, 'notes.md')
    const events: Array<{ channel: string; payload: { filePath: string; content?: string } }> = []

    const fakeWindow = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: { filePath: string; content?: string }) => {
          events.push({ channel, payload })
        }
      }
    } as unknown as BrowserWindow

    watchRemoteFile(notesUri, fakeWindow, sshOpts)
    // Wait for initial baseline poll to settle
    await new Promise(r => setTimeout(r, 600))

    // Simulate a remote SSH agent modifying the file directly on the remote host
    await fsp.writeFile(path.join(plainDir, 'notes.md'), '# Plain Folder\n\nUpdated remotely by agent!\n', 'utf-8')

    // Wait up to 6 seconds for the batched stat watcher to emit file:externalChange
    const deadline = Date.now() + 6000
    while (events.length === 0 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 200))
    }

    unwatchRemoteFile(notesUri)

    expect(events.length).toBeGreaterThanOrEqual(1)
    expect(events[0].channel).toBe('file:externalChange')
    expect(events[0].payload.filePath).toBe(notesUri)
    expect(events[0].payload.content).toContain('Updated remotely by agent!')
  }, 12_000)
})
