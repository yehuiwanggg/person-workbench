import { dialog, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import type { SshService } from './ssh'
import type { SshServerInput } from '../../shared/ssh'

export function registerSshIpc(service: SshService, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('ssh:list-servers', () => service.listServers())
  ipcMain.handle('ssh:save-server', (_event, input: SshServerInput) => service.saveServer(input))
  ipcMain.handle('ssh:test-server', (_event, input: SshServerInput) => service.testServer(input))
  ipcMain.handle('ssh:delete-server', (_event, id: string) => service.deleteServer(id))
  ipcMain.handle('ssh:reset-host-key', (_event, id: string) => service.resetHostKey(id))
  ipcMain.handle('ssh:connect', (_event, serverId: string, confirmedFingerprint?: string) =>
    service.connect(serverId, confirmedFingerprint),
  )
  ipcMain.handle('ssh:disconnect', (_event, sessionId: string) => service.disconnect(sessionId))
  ipcMain.handle('ssh:terminal-start', (_event, sessionId: string, cols: number, rows: number) =>
    service.startTerminal(sessionId, cols, rows),
  )
  ipcMain.on('ssh:terminal-input', (_event, sessionId: string, data: string) => {
    if (typeof data === 'string') service.terminalInput(sessionId, data)
  })
  ipcMain.on('ssh:terminal-resize', (_event, sessionId: string, cols: number, rows: number) => {
    service.terminalResize(sessionId, cols, rows)
  })
  ipcMain.on('ssh:terminal-close', (_event, sessionId: string) => service.closeTerminal(sessionId))
  ipcMain.handle('ssh:sftp-list', (_event, sessionId: string, path: string) => service.listDir(sessionId, path))
  ipcMain.handle('ssh:sftp-mkdir', (_event, sessionId: string, path: string) => service.mkdir(sessionId, path))
  ipcMain.handle('ssh:sftp-remove', (_event, sessionId: string, path: string, dir: boolean) =>
    service.remove(sessionId, path, dir === true),
  )
  ipcMain.handle('ssh:sftp-rename', (_event, sessionId: string, from: string, to: string) =>
    service.rename(sessionId, from, to),
  )
  ipcMain.handle(
    'ssh:sftp-upload',
    (_event, sessionId: string, localPaths: string[], remoteDir: string, overwrite: boolean) =>
      service.upload(sessionId, localPaths, remoteDir, overwrite === true),
  )
  ipcMain.handle('ssh:pick-files', async () => {
    const window = getWindow()
    if (!window) return []
    const result = await dialog.showOpenDialog(window, {
      title: '选择要上传的文件',
      properties: ['openFile', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('ssh:pick-key', async () => {
    const window = getWindow()
    if (!window) return null
    const result = await dialog.showOpenDialog(window, {
      title: '选择 SSH 私钥',
      properties: ['openFile'],
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
}