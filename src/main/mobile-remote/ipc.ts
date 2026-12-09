import { BrowserWindow, ipcMain } from 'electron'
import type { MobileRemoteService } from './service'

const CHANNELS = {
  state: 'mobile-remote:state',
  setServerUrl: 'mobile-remote:set-server-url',
  register: 'mobile-remote:register',
  login: 'mobile-remote:login',
  logout: 'mobile-remote:logout',
  registerWorkbench: 'mobile-remote:register-workbench',
  removeWorkbench: 'mobile-remote:remove-workbench',
  startPairing: 'mobile-remote:start-pairing',
  cancelPairing: 'mobile-remote:cancel-pairing',
  listDevices: 'mobile-remote:list-devices',
  revokeDevice: 'mobile-remote:revoke-device',
} as const

export { CHANNELS as MOBILE_REMOTE_CHANNELS }

export function registerMobileRemoteIpc(service: MobileRemoteService): () => void {
  const unsubscribe = service.onChange((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(CHANNELS.state, state)
    }
  })

  ipcMain.handle(CHANNELS.state, () => service.getState())
  ipcMain.handle(CHANNELS.setServerUrl, (_event, url: unknown) => {
    if (typeof url !== 'string') throw new Error('控制面地址无效')
    return service.setServerUrl(url)
  })
  ipcMain.handle(CHANNELS.register, (_event, input: unknown) =>
    service.register(input as { username: string; password: string; displayName?: string }),
  )
  ipcMain.handle(CHANNELS.login, (_event, input: unknown) =>
    service.login(input as { username: string; password: string }),
  )
  ipcMain.handle(CHANNELS.logout, () => service.logout())
  ipcMain.handle(CHANNELS.registerWorkbench, (_event, name: unknown) => {
    if (typeof name !== 'string') throw new Error('工作台名称无效')
    return service.registerWorkbench(name)
  })
  ipcMain.handle(CHANNELS.removeWorkbench, () => service.removeWorkbench())
  ipcMain.handle(CHANNELS.startPairing, () => service.startPairing())
  ipcMain.handle(CHANNELS.cancelPairing, () => service.cancelPairing())
  ipcMain.handle(CHANNELS.listDevices, () => service.listDevices())
  ipcMain.handle(CHANNELS.revokeDevice, (_event, deviceId: unknown) => {
    if (typeof deviceId !== 'string') throw new Error('设备 id 无效')
    return service.revokeDevice(deviceId)
  })

  return () => {
    unsubscribe()
    for (const channel of Object.values(CHANNELS)) ipcMain.removeHandler(channel)
  }
}
