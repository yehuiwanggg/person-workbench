import { dialog, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import type { SshService } from './ssh'
import type { SshServerInput } from '../../shared/ssh'
import { assertMainWindowSender } from '../ipc-trust'

export function registerSshIpc(service: SshService, getWindow: () => BrowserWindow | null): void {
  const assertSender = (sender: Electron.WebContents): void =>
    assertMainWindowSender(sender, getWindow)

  ipcMain.handle('ssh:list-servers', (event) => {
    assertSender(event.sender)
    return service.listServers()
  })
  ipcMain.handle('ssh:save-server', (event, input: SshServerInput) => {
    assertSender(event.sender)
    return service.saveServer(input)
  })
  ipcMain.handle('ssh:test-server', (event, input: SshServerInput) => {
    assertSender(event.sender)
    return service.testServer(input)
  })
  ipcMain.handle('ssh:delete-server', (event, id: string) => {
    assertSender(event.sender)
    return service.deleteServer(id)
  })
  ipcMain.handle('ssh:reset-host-key', (event, id: string) => {
    assertSender(event.sender)
    return service.resetHostKey(id)
  })
  ipcMain.handle('ssh:connect', (event, serverId: string, confirmedFingerprint?: string) => {
    assertSender(event.sender)
    return service.connect(serverId, confirmedFingerprint)
  })
  ipcMain.handle('ssh:disconnect', (event, sessionId: string) => {
    assertSender(event.sender)
    return service.disconnect(sessionId)
  })
  ipcMain.handle('ssh:terminal-start', (event, sessionId: string, cols: number, rows: number) => {
    assertSender(event.sender)
    return service.startTerminal(sessionId, cols, rows)
  })
  ipcMain.on('ssh:terminal-input', (event, sessionId: string, data: string) => {
    if (!assertSenderOrFalse(event.sender)) return
    if (typeof data === 'string') service.terminalInput(sessionId, data)
  })
  ipcMain.on('ssh:terminal-resize', (event, sessionId: string, cols: number, rows: number) => {
    if (!assertSenderOrFalse(event.sender)) return
    service.terminalResize(sessionId, cols, rows)
  })
  ipcMain.on('ssh:terminal-close', (event, sessionId: string) => {
    if (!assertSenderOrFalse(event.sender)) return
    service.closeTerminal(sessionId)
  })
  ipcMain.handle('ssh:sftp-list', (event, sessionId: string, path: string) => {
    assertSender(event.sender)
    return service.listDir(sessionId, path)
  })
  ipcMain.handle('ssh:sftp-mkdir', (event, sessionId: string, path: string) => {
    assertSender(event.sender)
    return service.mkdir(sessionId, path)
  })
  ipcMain.handle('ssh:sftp-remove', (event, sessionId: string, path: string, dir: boolean) => {
    assertSender(event.sender)
    return service.remove(sessionId, path, dir === true)
  })
  ipcMain.handle('ssh:sftp-rename', (event, sessionId: string, from: string, to: string) => {
    assertSender(event.sender)
    return service.rename(sessionId, from, to)
  })
  ipcMain.handle(
    'ssh:sftp-upload',
    (event, sessionId: string, localPaths: string[], remoteDir: string, overwrite: boolean) => {
      assertSender(event.sender)
      return service.upload(sessionId, localPaths, remoteDir, overwrite === true)
    },
  )
  ipcMain.handle('ssh:pick-files', async (event) => {
    assertSender(event.sender)
    const window = getWindow()
    if (!window) return []
    const result = await dialog.showOpenDialog(window, {
      title: '选择要上传的文件',
      properties: ['openFile', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('ssh:pick-key', async (event) => {
    assertSender(event.sender)
    const window = getWindow()
    if (!window) return null
    const result = await dialog.showOpenDialog(window, {
      title: '选择 SSH 私钥',
      properties: ['openFile'],
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })

  function assertSenderOrFalse(sender: Electron.WebContents): boolean {
    try {
      assertSender(sender)
      return true
    } catch {
      return false
    }
  }
}
