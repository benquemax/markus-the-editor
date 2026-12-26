/**
 * Git IPC Handlers
 *
 * Provides Git operations for the renderer process via IPC across both local
 * repositories (`simple-git`) and remote SSH repositories (`electron/ssh/sshGit.ts`).
 * Accepts an optional `repoPath` on repository operations so multi-folder
 * workspaces (including mixed local + SSH folders) always target the exact repo.
 */

import { IpcMain } from 'electron'
import simpleGit, { SimpleGit } from 'simple-git'
import path from 'path'
import fs from 'fs/promises'
import { existsSync, statSync } from 'fs'
import { isRemotePath } from './ssh/remotePath'
import { readRemoteFile } from './ssh/sshClient'
import {
  getRemoteGitStatus,
  isRemoteGitRepo,
  remoteGitAbortMerge,
  remoteGitAdd,
  remoteGitAddAll,
  remoteGitBranches,
  remoteGitCheckout,
  remoteGitCommit,
  remoteGitFetch,
  remoteGitGetCollaborators,
  remoteGitGetConfig,
  remoteGitPull,
  remoteGitPullWithConflictDetection,
  remoteGitPush,
  remoteGitPushWithConflictHandling,
  remoteGitStash,
  remoteGitStashPop,
  remoteGitWriteResolution,
  showRemoteGitFile,
  validateGitBranchName,
  validateGitConfigKey
} from './ssh/sshGit'

function resolveLocalDir(targetPath: string): string {
  try {
    if (existsSync(targetPath) && statSync(targetPath).isDirectory()) {
      return targetPath
    }
  } catch {
    // Fall back to dirname
  }
  return path.dirname(targetPath)
}

export function setupGitHandlers(ipcMain: IpcMain, getCurrentFilePath: () => string | null) {
  function resolveTarget(explicitPath?: string): string | null {
    return explicitPath || getCurrentFilePath()
  }

  function getLocalGitInstance(targetPath?: string): SimpleGit | null {
    const resolved = resolveTarget(targetPath)
    if (!resolved || isRemotePath(resolved)) return null
    return simpleGit(resolveLocalDir(resolved))
  }

  function getLocalGitInstanceForNetwork(targetPath?: string): SimpleGit | null {
    const git = getLocalGitInstance(targetPath)
    if (!git) return null
    return git.env({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0'
    })
  }

  ipcMain.handle('git:isRepo', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) return false
      if (isRemotePath(target)) {
        return await isRemoteGitRepo(target)
      }
      const git = getLocalGitInstance(target)
      if (!git) return false
      return await git.checkIsRepo()
    } catch {
      return false
    }
  })

  ipcMain.handle('git:isRepoAtPath', async (_, folderPath: string) => {
    try {
      if (isRemotePath(folderPath)) {
        return await isRemoteGitRepo(folderPath)
      }
      const git = simpleGit(resolveLocalDir(folderPath))
      return await git.checkIsRepo()
    } catch {
      return false
    }
  })

  ipcMain.handle('git:status', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) return null
      if (isRemotePath(target)) {
        return await getRemoteGitStatus(target)
      }
      const git = getLocalGitInstance(target)
      if (!git) return null
      const status = await git.status()
      return {
        current: status.current,
        tracking: status.tracking,
        files: status.files.map(f => ({
          path: f.path,
          index: f.index,
          working_dir: f.working_dir
        })),
        ahead: status.ahead,
        behind: status.behind
      }
    } catch {
      return null
    }
  })

  ipcMain.handle('git:branches', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) return null
      if (isRemotePath(target)) {
        return await remoteGitBranches(target)
      }
      const git = getLocalGitInstance(target)
      if (!git) return null
      const branches = await git.branchLocal()
      return {
        all: branches.all,
        current: branches.current
      }
    } catch {
      return null
    }
  })

  ipcMain.handle('git:checkout', async (_, branch: string, repoPath?: string) => {
    try {
      const safeBranch = validateGitBranchName(branch)
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitCheckout(target, safeBranch)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.checkout([safeBranch, '--'])
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:pull', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitPull(target)
        return { success: true }
      }
      const git = getLocalGitInstanceForNetwork(target)
      if (!git) throw new Error('No file open')
      await git.pull()
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:commit', async (_, message: string, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitCommit(target, message)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.commit(message)
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:push', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitPush(target)
        return { success: true }
      }
      const git = getLocalGitInstanceForNetwork(target)
      if (!git) throw new Error('No file open')
      await git.push()
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:add', async (_, files: string[], repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitAdd(target, files)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.add(files)
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:fetch', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitFetch(target)
        return { success: true }
      }
      const git = getLocalGitInstanceForNetwork(target)
      if (!git) throw new Error('No file open')
      await git.fetch()
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:pullWithConflictDetection', async (_, repoPath?: string) => {
    try {
      const filePath = getCurrentFilePath()
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No file open')

      if (isRemotePath(target)) {
        return await remoteGitPullWithConflictDetection(target, filePath)
      }

      const git = getLocalGitInstanceForNetwork(target)
      if (!git) throw new Error('No file open')
      const readableFile = filePath && !isRemotePath(filePath) && existsSync(filePath) && !statSync(filePath).isDirectory()
        ? filePath
        : null

      try {
        await git.pull()
        const content = readableFile ? await fs.readFile(readableFile, 'utf-8') : undefined
        return { success: true, content, hasConflicts: false }
      } catch (pullError) {
        const errorStr = String(pullError)
        if (errorStr.includes('CONFLICT') || errorStr.includes('Merge conflict')) {
          const content = readableFile ? await fs.readFile(readableFile, 'utf-8') : undefined
          return { success: true, content, hasConflicts: true }
        }
        throw pullError
      }
    } catch (error) {
      return { success: false, error: String(error), hasConflicts: false }
    }
  })

  ipcMain.handle('git:readCurrentFile', async (_, targetFilePath?: string) => {
    try {
      const filePath = targetFilePath || getCurrentFilePath()
      if (!filePath) throw new Error('No file open')
      const content = isRemotePath(filePath)
        ? (await readRemoteFile(filePath)).toString('utf-8')
        : await fs.readFile(filePath, 'utf-8')
      return { success: true, content }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:writeResolution', async (_, content: string, targetFilePath?: string) => {
    try {
      const filePath = targetFilePath || getCurrentFilePath()
      if (!filePath) throw new Error('No file open')

      if (isRemotePath(filePath)) {
        await remoteGitWriteResolution(filePath, content)
        return { success: true }
      }

      const git = getLocalGitInstance(filePath)
      if (!git) throw new Error('No file open')
      const repoRoot = (await git.revparse(['--show-toplevel'])).trim()

      await fs.writeFile(filePath, content, 'utf-8')
      const relativePath = path.relative(repoRoot, filePath)
      await git.add([relativePath])
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:abortMerge', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitAbortMerge(target)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.merge(['--abort'])
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:addAll', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitAddAll(target)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.add(['-A'])
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:stash', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitStash(target)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.stash()
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:stashPop', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) throw new Error('No repository path')
      if (isRemotePath(target)) {
        await remoteGitStashPop(target)
        return { success: true }
      }
      const git = getLocalGitInstance(target)
      if (!git) throw new Error('No file open')
      await git.stash(['pop'])
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('git:pushWithConflictHandling', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      const filePath = getCurrentFilePath()
      if (!target) throw new Error('No repository path')

      if (isRemotePath(target)) {
        return await remoteGitPushWithConflictHandling(target, filePath)
      }

      const git = getLocalGitInstanceForNetwork(target)
      if (!git) throw new Error('No file open')

      try {
        await git.push()
        return { success: true, hasConflicts: false }
      } catch (pushError) {
        const errorStr = String(pushError)

        if (
          errorStr.includes('rejected') ||
          errorStr.includes('non-fast-forward') ||
          errorStr.includes('fetch first') ||
          errorStr.includes('behind')
        ) {
          const localGit = getLocalGitInstance(target)
          if (!localGit) throw new Error('No file open')

          try {
            const beforeStash = await localGit.raw(['rev-parse', '-q', '--verify', 'refs/stash']).catch(() => '')
            await localGit.stash()
            const afterStash = await localGit.raw(['rev-parse', '-q', '--verify', 'refs/stash']).catch(() => '')
            const createdStash = Boolean(afterStash.trim() && afterStash.trim() !== beforeStash.trim())

            await git.pull()
            if (createdStash) {
              await localGit.stash(['pop'])
            }

            if (filePath && !isRemotePath(filePath) && existsSync(filePath) && !statSync(filePath).isDirectory()) {
              const content = await fs.readFile(filePath, 'utf-8')
              if (content.includes('<<<<<<<') && content.includes('>>>>>>>')) {
                return { success: true, content, hasConflicts: true }
              }
            }

            await git.push()
            return { success: true, hasConflicts: false }
          } catch (conflictError) {
            const conflictStr = String(conflictError)
            if (
              (conflictStr.includes('CONFLICT') || conflictStr.includes('conflict')) &&
              filePath &&
              !isRemotePath(filePath) &&
              existsSync(filePath) &&
              !statSync(filePath).isDirectory()
            ) {
              const content = await fs.readFile(filePath, 'utf-8')
              return { success: true, content, hasConflicts: true }
            }
            throw conflictError
          }
        }
        throw pushError
      }
    } catch (error) {
      return { success: false, error: String(error), hasConflicts: false }
    }
  })

  ipcMain.handle('git:getConfig', async (_, key: string, repoPath?: string) => {
    try {
      const safeKey = validateGitConfigKey(key)
      const target = resolveTarget(repoPath)
      if (!target) return null
      if (isRemotePath(target)) {
        return await remoteGitGetConfig(target, safeKey)
      }
      const git = getLocalGitInstance(target)
      if (!git) return null
      const value = await git.raw(['config', '--get', '--', safeKey])
      return value.trim()
    } catch {
      return null
    }
  })

  /**
   * Returns file content at HEAD (the latest commit) for either a local or remote SSH file.
   * Resolves the repo directly from `absoluteFilePath` so diff views work reliably
   * across multi-folder workspaces.
   */
  ipcMain.handle('git:showFile', async (_, absoluteFilePath: string) => {
    try {
      if (!absoluteFilePath) return { success: false, error: 'No file path' }

      if (isRemotePath(absoluteFilePath)) {
        return await showRemoteGitFile(absoluteFilePath)
      }

      const git = getLocalGitInstance(absoluteFilePath)
      if (!git) return { success: false, error: 'No git repo' }

      const repoRoot = (await git.revparse(['--show-toplevel'])).trim()
      const relativePath = path.relative(repoRoot, absoluteFilePath).replace(/\\/g, '/')

      const content = await git.show([`HEAD:${relativePath}`])
      return { success: true, content }
    } catch (error) {
      const msg = String(error)
      if (
        msg.includes('does not exist') ||
        msg.includes('exists on disk') ||
        msg.includes('fatal: path') ||
        msg.includes('unknown revision') ||
        msg.includes('bad revision')
      ) {
        return { success: true, content: null }
      }
      return { success: false, error: msg }
    }
  })

  ipcMain.handle('git:getCollaborators', async (_, repoPath?: string) => {
    try {
      const target = resolveTarget(repoPath)
      if (!target) return []
      if (isRemotePath(target)) {
        return await remoteGitGetCollaborators(target)
      }
      const git = getLocalGitInstance(target)
      if (!git) return []
      const log = await git.raw(['shortlog', '-sn', '--all', '--no-merges'])
      return log
        .trim()
        .split('\n')
        .map(line => line.trim().replace(/^\d+\t/, ''))
        .filter(Boolean)
    } catch {
      return []
    }
  })
}
