import { ipcMain } from 'electron'
import type { SystemService } from './system'

/** 系统状态只读，没有路径/命令参数，注册一次即可。 */
export function registerSystemIpc(service: SystemService): void {
  ipcMain.handle('system:snapshot', () => service.snapshot())
}