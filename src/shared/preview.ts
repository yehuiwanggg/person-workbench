// 内嵌预览的契约。
//
// 预览是主窗口里的 <webview>，不是独立 BrowserWindow：独立窗口观感割裂，
// 而 webview 仍有自己的 DevTools 目标和真实设备视口。主进程只负责设备模拟
// 与“在系统浏览器打开”，不再维护预览窗口的生命周期。

export const PREVIEW_PARTITION = 'person-workbench-preview'

export interface EmbeddedPreviewDevice {
  width: number
  height: number
  dpr: number
}

/** 只允许回环 http(s)，预览与外部打开都走这一条判断。 */
export function isLoopbackHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (url.username || url.password) return false
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1'
  } catch {
    return false
  }
}

export interface PreviewApi {
  external: (url: string) => Promise<void>
  setEmbeddedDevice: (webContentsId: number, device: EmbeddedPreviewDevice | null) => Promise<void>
}