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

/** 只允许本次拉起的 DSH 引擎端口，防止内嵌页被导航到别的本机服务。 */
export function isEngineHttpUrl(raw: string, port: number | null): boolean {
  if (port === null || !Number.isSafeInteger(port) || port <= 0) return false
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:') return false
    if (url.username || url.password) return false
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return false
    return Number(url.port) === port
  } catch {
    return false
  }
}

export type PreviewMode = 'web' | 'h5'

export interface PreviewOpenRequest {
  requestId: string
  path?: string
  url?: string
  mode?: PreviewMode
  /**
   * 由 DSH 工具打开时带上会话 id。
   * 有会话 id 的预览会显示「验证中」，并在该会话回合结束时自动关闭；
   * 用户从项目卡片手动打开的预览不带这个值，不会被自动关掉。
   */
  sessionId?: string
}

export interface PreviewOpenResult {
  ok: boolean
  path?: string
  url?: string
  webContentsId?: number
  mode?: PreviewMode
  error?: string
}

export interface PreviewGuestInput {
  path: string
  url: string
  webContentsId: number
  /** 工具打开预览时登记；同一预览可同时被多个会话使用。 */
  sessionId?: string
}

export interface PreviewSessionEnded {
  path?: string
  reason: 'session-ended'
}

/**
 * 后台预览验证：主进程用隐藏的离屏窗口执行工具动作，不弹窗、不抢焦点，
 * 用户可以在验证期间继续操作工作台。
 */
export type PreviewBackgroundStatus = 'running' | 'closed' | 'failed'

export interface PreviewBackgroundRun {
  /** 后台页面的 webContents id；工具后续动作凭它定位目标。 */
  id: number
  path: string
  url: string
  width: number
  height: number
  mode: PreviewMode
  sessionId: string
  startedAt: number
  status: PreviewBackgroundStatus
  lastAction: string
  lastActionAt: number
  error: string
  screenshot: string
}

export interface PreviewApi {
  external: (url: string) => Promise<void>
  setEmbeddedDevice: (webContentsId: number, device: EmbeddedPreviewDevice | null) => Promise<void>
  registerGuest: (input: PreviewGuestInput) => Promise<void>
  unregisterGuest: (webContentsId: number) => Promise<void>
  openResult: (requestId: string, result: PreviewOpenResult) => Promise<void>
  onOpenRequest: (callback: (request: PreviewOpenRequest) => void) => () => void
  onCloseRequest: (callback: (request: { path?: string }) => void) => () => void
  onVerifying: (callback: (request: { path: string; sessionId: string }) => void) => () => void
  onSessionEnded: (callback: (event: PreviewSessionEnded) => void) => () => void
  backgrounds: () => Promise<PreviewBackgroundRun[]>
  onBackgrounds: (callback: (runs: PreviewBackgroundRun[]) => void) => () => void
  closeBackground: (id: number) => Promise<void>
}