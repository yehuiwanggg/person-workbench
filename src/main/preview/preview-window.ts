import { ipcMain, shell, webContents } from 'electron'
import { isLoopbackHttpUrl, type EmbeddedPreviewDevice } from '../../shared/preview'

// 记录哪些内嵌 webview 真正开过设备模拟。Electron 43 对“从未开过模拟”的
// webContents 调用 disableDeviceEmulation 会直接杀掉主进程，所以必须成对。
const emulatedGuests = new Set<number>()

/**
 * 预览只剩两个主进程能力：给内嵌 webview 下发设备模拟，以及把回环地址
 * 交给系统浏览器。独立预览窗口的 open/close/reload 生命周期已没有 UI 使用，
 * 不再保留一套无法触发的窗口管理代码。
 */
export function registerPreviewIpc(): void {
  ipcMain.handle('preview:set-embedded-device', (event, id: unknown, device: unknown) => {
    const guestId = Number(id)
    if (!Number.isInteger(guestId) || guestId <= 0) throw new Error('预览目标无效')
    const target = webContents.fromId(guestId)
    if (!target || target.isDestroyed()) throw new Error('预览页面已关闭')
    if (target.hostWebContents?.id !== event.sender.id) throw new Error('预览目标不属于当前窗口')
    if (!isLoopbackHttpUrl(target.getURL() || '')) throw new Error('只能预览本机 http(s) 地址')
    const normalized = normalizeEmbeddedDevice(device)
    if (normalized) {
      target.enableDeviceEmulation({
        screenPosition: 'mobile',
        screenSize: { width: normalized.width, height: normalized.height },
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: normalized.dpr,
        viewSize: { width: normalized.width, height: normalized.height },
        scale: 1,
      })
      emulatedGuests.add(guestId)
    } else if (emulatedGuests.delete(guestId)) {
      target.disableDeviceEmulation()
    }
    target.once('destroyed', () => emulatedGuests.delete(guestId))
  })

  ipcMain.handle('preview:external', async (_event, url: unknown) => {
    if (typeof url !== 'string' || !isLoopbackHttpUrl(url)) {
      throw new Error('只能在本机浏览器打开回环 http(s) 地址')
    }
    await shell.openExternal(url)
  })
}

function normalizeEmbeddedDevice(value: unknown): EmbeddedPreviewDevice | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object') throw new Error('预览设备参数无效')
  const record = value as Record<string, unknown>
  const width = Number(record.width)
  const height = Number(record.height)
  const dpr = Number(record.dpr)
  if (!Number.isFinite(width) || width < 120 || width > 4000) throw new Error('预览设备宽度无效')
  if (!Number.isFinite(height) || height < 120 || height > 4000) throw new Error('预览设备高度无效')
  if (!Number.isFinite(dpr) || dpr < 0.5 || dpr > 5) throw new Error('预览设备 DPR 无效')
  return { width: Math.round(width), height: Math.round(height), dpr }
}