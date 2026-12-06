import { ipcMain, type BrowserWindow } from 'electron'
import type { LocalTerminalCreateInput } from '../../shared/terminal'
import type { LocalTerminalService } from './local-terminal'

// 终端 IPC 只接受主窗自己的 webContents：渲染层拿不到任意窗口的句柄，
// 也不会把终端开成可被 webview 调用的公共服务。
export function registerLocalTerminalIpc(
  service: LocalTerminalService,
  window: () => BrowserWindow | null,
): void {
  const fromMainWindow = (sender: Electron.WebContents): boolean => {
    const main = window()
    return Boolean(main && !main.isDestroyed() && sender === main.webContents)
  }

  ipcMain.handle('local-terminal:create', (event, input: LocalTerminalCreateInput) => {
    if (!fromMainWindow(event.sender)) throw new Error('终端请求来源无效')
    return service.create(input)
  })
  ipcMain.on('local-terminal:write', (event, payload: { id?: unknown; data?: unknown }) => {
    if (!fromMainWindow(event.sender)) return
    if (typeof payload?.id !== 'string' || typeof payload.data !== 'string') return
    service.write(payload.id, payload.data)
  })
  ipcMain.on(
    'local-terminal:resize',
    (event, payload: { id?: unknown; cols?: unknown; rows?: unknown }) => {
      if (!fromMainWindow(event.sender)) return
      if (typeof payload?.id !== 'string') return
      service.resize(payload.id, Number(payload.cols), Number(payload.rows))
    },
  )
  ipcMain.on('local-terminal:close', (event, payload: { id?: unknown }) => {
    if (!fromMainWindow(event.sender)) return
    if (typeof payload?.id === 'string') service.close(payload.id)
  })
}