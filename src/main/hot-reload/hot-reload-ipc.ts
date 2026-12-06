import { ipcMain } from 'electron'
import { HotReloadService } from './hot-reload'

// 只注册请求/响应；状态更新走 HotReloadService 构造时注入的 emit 广播，
// 这样服务本身不需要知道 BrowserWindow。
export function registerHotReloadIpc(service: HotReloadService): void {
  ipcMain.handle('hot:inspect', (_event, path: string) => service.inspect(path))
  ipcMain.handle('hot:start', (_event, path: string) => service.start(path))
  ipcMain.handle('hot:stop', (_event, path: string) => service.stop(path))
  ipcMain.handle('hot:add-devtools', (_event, path: string) => service.addDevtools(path))
  ipcMain.handle('hot:status', (_event, path: string) => service.getStatus(path))
}