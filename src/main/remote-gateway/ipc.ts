import { ipcMain } from 'electron'
import type { RemoteGatewayService } from './access'

export function registerRemoteGatewayIpc(service: RemoteGatewayService): void {
  ipcMain.handle('remote-gateway:get-state', () => service.getState())
  ipcMain.handle('remote-gateway:set-lan-enabled', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('参数无效')
    return service.setLanEnabled(enabled)
  })
  ipcMain.handle('remote-gateway:rotate-token', () => service.rotateToken())
  ipcMain.handle('remote-gateway:set-public-url', (_event, url: unknown) => {
    if (typeof url !== 'string') throw new Error('参数无效')
    return service.setPublicUrl(url)
  })
}
