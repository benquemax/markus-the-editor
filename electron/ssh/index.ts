/**
 * Remote SSH IPC Handlers
 *
 * Exposes SSH host discovery (from `~/.ssh/config`) and remote folder
 * connection/verification (`ssh:connectFolder`) to the renderer process.
 */

import type { IpcMain } from 'electron'
import {
  closeAllControlMasters,
  listSshConfigHosts,
  resolveRemoteDirectory
} from './sshClient'
import { parseSshConnectInput } from './remotePath'

export function setupSshHandlers(ipcMain: IpcMain): void {
  /**
   * Lists named host aliases from `~/.ssh/config` for quick selection in the UI.
   */
  ipcMain.handle('ssh:listHosts', async () => {
    try {
      const hosts = await listSshConfigHosts()
      return { success: true, hosts }
    } catch (error) {
      return { success: false, hosts: [], error: String(error) }
    }
  })

  /**
   * Connects to a remote SSH host, validates & resolves the remote directory
   * (expanding `~`), checks if it's a Git repository, and returns the canonical
   * `ssh://[user@]host[:port]/absolute/path` URI.
   */
  ipcMain.handle(
    'ssh:connectFolder',
    async (
      _,
      input: { spec?: string; host?: string; user?: string; port?: number; path?: string }
    ) => {
      try {
        let parsed: { host: string; user?: string; port?: number; path: string } | null = null

        if (input.spec && input.spec.trim()) {
          parsed = parseSshConnectInput(input.spec)
          if (!parsed) {
            return {
              success: false,
              error: 'Invalid SSH address. Use e.g. lab@ferocitee:~/Git/repo or ssh://host/path'
            }
          }
          if (input.port) parsed.port = input.port
        } else if (input.host && input.host.trim()) {
          parsed = {
            host: input.host.trim(),
            user: input.user?.trim() || undefined,
            port: input.port,
            path: input.path?.trim() || '~'
          }
        }

        if (!parsed) {
          return { success: false, error: 'Please specify an SSH host and remote path' }
        }

        const resolved = await resolveRemoteDirectory(parsed)
        return {
          success: true,
          path: resolved.canonicalPath,
          isGitRepo: resolved.isGitRepo,
          gitRoot: resolved.gitRoot
        }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )
}

export { closeAllControlMasters }
