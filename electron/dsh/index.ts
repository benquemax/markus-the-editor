/**
 * Electron IPC Handlers for the DeepSeek Harness (DSH) Collaborator
 *
 * Bridges the shared `CollaboratorService` (`dsh --profile acp`) into Electron's
 * main process IPC channels, persists Collaborator settings in `electron-store`,
 * and cleanly shuts down the DSH subprocess on application exit.
 */

import type { BrowserWindow, IpcMain } from 'electron'
import type Store from 'electron-store'
import { CollaboratorService } from './collaboratorService'
import { CollaboratorTurnRequest, DEFAULT_DSH_SETTINGS, DshSettings } from './types'

const STORE_KEY = 'dshCollaborator'

let service: CollaboratorService | null = null
let unsubEvents: (() => void) | null = null

function getOrCreateService(getMainWindow: () => BrowserWindow | null, store: Store): CollaboratorService {
  if (!service) {
    service = new CollaboratorService()
    const saved = store.get(STORE_KEY) as Partial<DshSettings> | undefined
    if (saved) {
      service.updateSettings({ ...DEFAULT_DSH_SETTINGS, ...saved })
    }
    unsubEvents = service.subscribe((event) => {
      const win = getMainWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send('dsh:event', event)
      }
    })
  }
  return service
}

export function setupDshHandlers(
  ipcMain: IpcMain,
  getMainWindow: () => BrowserWindow | null,
  store: Store
): void {
  const svc = getOrCreateService(getMainWindow, store)

  ipcMain.handle('dsh:getStatus', () => svc.getStatus())

  ipcMain.handle('dsh:getSettings', () => svc.getSettings())

  ipcMain.handle('dsh:setSettings', (_, patch: Partial<DshSettings>) => {
    const updated = svc.updateSettings(patch)
    store.set(STORE_KEY, updated)
    return updated
  })

  ipcMain.handle('dsh:discoverMcpServers', () => svc.discoverMcpServers())

  ipcMain.handle('dsh:getRuntimeInfo', () => svc.getRuntimeInfo())

  ipcMain.handle('dsh:installBundled', async () => svc.installBundledDsh())

  ipcMain.handle('dsh:connect', async (_, cwd: string) => {
    return svc.connect(cwd)
  })

  ipcMain.handle('dsh:newSession', async (_, cwd: string) => {
    return svc.newSession(cwd)
  })

  ipcMain.handle('dsh:setConfigOption', async (_, configId: string, value: string) => {
    try {
      const configOptions = await svc.setConfigOption(configId, value)
      return { success: true, configOptions }
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('dsh:prompt', async (_, req: CollaboratorTurnRequest) => {
    // Run asynchronously so streaming events flow via `dsh:event` without blocking invoke
    void svc.runTurn(req).catch((err) => {
      console.error('[DSH] runTurn error:', err)
    })
    return { success: true }
  })

  ipcMain.handle('dsh:verifyNow', async (_, params: { cwd: string; activeFilePath?: string | null; comments?: CollaboratorTurnRequest['comments'] }) => {
    void svc.verifyWorkspaceNow(params).catch((err) => {
      console.error('[DSH] verifyWorkspaceNow error:', err)
    })
    return { success: true }
  })

  ipcMain.handle('dsh:cancel', () => {
    svc.cancel()
    return { success: true }
  })

  ipcMain.handle('dsh:resolvePermission', (_, requestId: string, optionId: 'allow-once' | 'reject-once' | 'cancel') => {
    svc.resolvePermission(requestId, optionId)
    return { success: true }
  })
}

export async function shutdownDsh(): Promise<void> {
  if (unsubEvents) {
    unsubEvents()
    unsubEvents = null
  }
  if (service) {
    await service.disconnect()
    service = null
  }
}
