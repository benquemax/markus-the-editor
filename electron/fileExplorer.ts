/**
 * File Explorer IPC Handlers
 *
 * Provides directory, file, and Git status/diff operations for the workspace
 * sidebar. Transparently routes both local filesystem paths and canonical
 * `ssh://[user@]host[:port]/path` remote workspace URIs.
 */

import { IpcMain, BrowserWindow, dialog } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import simpleGit from 'simple-git'
import { isRemotePath } from './ssh/remotePath'
import {
  copyLocalFileToRemote,
  copyRemoteFileSameHost,
  createRemoteDirectory,
  createRemoteFile,
  listRemoteFiles,
  readRemoteDirectory,
  readRemoteFile,
  writeRemoteFile
} from './ssh/sshClient'
import {
  getRemoteExplorerGitStatus,
  getRemoteFileDiffHunks,
  getRemoteGitRoot,
  parseUnifiedDiffHunks
} from './ssh/sshGit'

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

export function setupFileExplorerHandlers(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null) {
  /**
   * Reads directory contents and returns file entries.
   * Filters out hidden files (starting with .) and common ignored directories.
   */
  ipcMain.handle('explorer:readDirectory', async (_, dirPath: string) => {
    try {
      if (isRemotePath(dirPath)) {
        const entries = await readRemoteDirectory(dirPath)
        return { success: true, entries }
      }

      const entries = await fs.readdir(dirPath, { withFileTypes: true })

      const fileEntries: FileEntry[] = entries
        .filter(entry => {
          if (entry.name.startsWith('.')) return false
          if (entry.name === 'node_modules') return false
          return true
        })
        .map((entry): FileEntry => ({
          name: entry.name,
          path: path.join(dirPath, entry.name),
          type: entry.isDirectory() ? 'directory' : 'file'
        }))
        .sort((a, b) => {
          if (a.type !== b.type) {
            return a.type === 'directory' ? -1 : 1
          }
          return a.name.localeCompare(b.name)
        })

      return { success: true, entries: fileEntries }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * Opens a folder dialog and returns the selected local path.
   */
  ipcMain.handle('explorer:openFolder', async () => {
    const mainWindow = getMainWindow()
    if (!mainWindow) return { success: false, error: 'No window' }

    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory']
    })

    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: 'Cancelled' }
    }

    return { success: true, path: result.filePaths[0] }
  })

  /**
   * Finds the git repository root for a given local or remote SSH path.
   * Returns null if the path is not inside a git repository.
   */
  ipcMain.handle('explorer:getGitRoot', async (_, filePath: string) => {
    try {
      if (isRemotePath(filePath)) {
        const gitRoot = await getRemoteGitRoot(filePath)
        return { success: true, gitRoot }
      }

      let targetDir = filePath
      try {
        const stat = await fs.stat(filePath)
        if (!stat.isDirectory()) {
          targetDir = path.dirname(filePath)
        }
      } catch {
        targetDir = path.dirname(filePath)
      }

      const git = simpleGit(targetDir)
      const isRepo = await git.checkIsRepo()

      if (!isRepo) {
        return { success: true, gitRoot: null }
      }

      const root = await git.revparse(['--show-toplevel'])
      return { success: true, gitRoot: root.trim() }
    } catch {
      return { success: true, gitRoot: null }
    }
  })

  /**
   * Gets the git status for all files in a local or remote repository.
   */
  ipcMain.handle('explorer:getGitStatus', async (_, gitRoot: string) => {
    try {
      if (isRemotePath(gitRoot)) {
        const files = await getRemoteExplorerGitStatus(gitRoot)
        return { success: true, files }
      }

      const git = simpleGit(gitRoot)
      const status = await git.status()

      const files: GitFileStatus[] = []

      for (const file of status.files) {
        let fileStatus: GitFileStatus['status'] | null = null

        if (file.index === 'M' || file.working_dir === 'M') {
          fileStatus = 'modified'
        } else if (file.index === 'A') {
          fileStatus = 'added'
        } else if (file.index === 'D' || file.working_dir === 'D') {
          fileStatus = 'deleted'
        } else if (file.index === 'R') {
          fileStatus = 'renamed'
        } else if (file.index === '?' && file.working_dir === '?') {
          fileStatus = 'untracked'
        }

        if (fileStatus) {
          files.push({
            path: path.join(gitRoot, file.path),
            status: fileStatus
          })
        }
      }

      return { success: true, files }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * Creates a new file at the specified local or remote SSH path.
   */
  ipcMain.handle('explorer:createFile', async (_, filePath: string) => {
    try {
      if (isRemotePath(filePath)) {
        await createRemoteFile(filePath)
        return { success: true, path: filePath }
      }

      try {
        await fs.access(filePath)
        return { success: false, error: 'File already exists' }
      } catch {
        // File doesn't exist, good to create
      }

      await fs.writeFile(filePath, '', 'utf-8')
      return { success: true, path: filePath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * Creates a new directory at the specified local or remote SSH path.
   */
  ipcMain.handle('explorer:createDirectory', async (_, dirPath: string) => {
    try {
      if (isRemotePath(dirPath)) {
        await createRemoteDirectory(dirPath)
        return { success: true, path: dirPath }
      }

      try {
        await fs.access(dirPath)
        return { success: false, error: 'Directory already exists' }
      } catch {
        // Directory doesn't exist, good to create
      }

      await fs.mkdir(dirPath, { recursive: true })
      return { success: true, path: dirPath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * Saves binary data (base64-encoded) to a local or remote SSH file path.
   */
  ipcMain.handle('explorer:saveBinaryFile', async (_, filePath: string, base64Data: string) => {
    try {
      const buffer = Buffer.from(base64Data, 'base64')
      if (isRemotePath(filePath)) {
        await writeRemoteFile(filePath, buffer, { createParents: true })
        return { success: true, path: filePath }
      }

      const dir = path.dirname(filePath)
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(filePath, buffer)
      return { success: true, path: filePath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * Lists file names in a local or remote directory.
   * Returns empty list if the directory doesn't exist yet (not an error).
   */
  ipcMain.handle('explorer:listFiles', async (_, dirPath: string) => {
    try {
      if (isRemotePath(dirPath)) {
        const files = await listRemoteFiles(dirPath)
        return { success: true, files }
      }

      const entries = await fs.readdir(dirPath)
      return { success: true, files: entries }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { success: true, files: [] }
      }
      return { success: false, error: String(error) }
    }
  })

  /**
   * Copies a file from source path to destination path (supports local->local,
   * local->remote, remote->remote, and remote->local).
   */
  ipcMain.handle('explorer:copyFile', async (_, sourcePath: string, destPath: string) => {
    try {
      if (!isRemotePath(sourcePath) && isRemotePath(destPath)) {
        await copyLocalFileToRemote(sourcePath, destPath)
        return { success: true, path: destPath }
      }
      if (isRemotePath(sourcePath) && isRemotePath(destPath)) {
        await copyRemoteFileSameHost(sourcePath, destPath)
        return { success: true, path: destPath }
      }
      if (isRemotePath(sourcePath) && !isRemotePath(destPath)) {
        const data = await readRemoteFile(sourcePath)
        await fs.mkdir(path.dirname(destPath), { recursive: true })
        await fs.writeFile(destPath, data)
        return { success: true, path: destPath }
      }

      await fs.copyFile(sourcePath, destPath)
      return { success: true, path: destPath }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /**
   * Gets the diff hunks for a local or remote SSH file compared to HEAD.
   */
  ipcMain.handle('explorer:getFileDiff', async (_, filePath: string) => {
    try {
      if (isRemotePath(filePath)) {
        const hunks = await getRemoteFileDiffHunks(filePath)
        return { success: true, hunks }
      }

      const dir = path.dirname(filePath)
      const git = simpleGit(dir)

      const isRepo = await git.checkIsRepo()
      if (!isRepo) {
        return { success: true, hunks: [] }
      }

      const diff = await git.diff(['HEAD', '--unified=0', '--', filePath])
      const hunks: DiffHunk[] = parseUnifiedDiffHunks(diff)
      return { success: true, hunks }
    } catch (error) {
      return { success: false, error: String(error), hunks: [] }
    }
  })
}
