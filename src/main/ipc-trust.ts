import type { BrowserWindow, WebContents } from 'electron'

/**
 * 主进程 IPC 只接受主窗自己的 webContents。
 * DSH 会话跑在 <webview> 里，如果外部页面能拿到 preload 暴露的接口，
 * 就能借主进程越过文件/终端/SSH 边界，所以每个敏感通道都要先验证来源。
 */
export function isMainWindowSender(
  sender: WebContents,
  getWindow: () => BrowserWindow | null,
): boolean {
  const main = getWindow()
  return Boolean(main && !main.isDestroyed() && sender === main.webContents)
}

export function assertMainWindowSender(
  sender: WebContents,
  getWindow: () => BrowserWindow | null,
): void {
  if (!isMainWindowSender(sender, getWindow)) throw new Error('请求来源无效')
}
