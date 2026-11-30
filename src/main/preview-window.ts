import { BrowserWindow, ipcMain, screen, shell, webContents } from 'electron'
import { H5_DEVICES, isLoopbackUrl } from '../shared/h5-devices'
import {
  previewEmulation,
  previewLayout,
  type PreviewOpenInput,
  type PreviewWindowState,
} from '../shared/preview'

/**
 * 独立预览窗口。
 *
 * 只开一个窗口：切换项目时改地址而不是叠窗，避免用户找不到上一次的预览。
 * 页面没有 preload、nodeIntegration，导航也只允许回环地址；DevTools 由
 * Chromium 自己提供，所以 console、network、断点都是真实页面的。
 */
export class PreviewWindowManager {
  private win: BrowserWindow | null = null
  private deviceId: string | null = null
  private emulationOn = false
  private state: PreviewWindowState = {
    open: false,
    url: null,
    deviceId: null,
    loading: false,
    error: null,
  }

  constructor(private readonly emit: (state: PreviewWindowState) => void) {}

  getState(): PreviewWindowState {
    return { ...this.state }
  }

  open(input: PreviewOpenInput): PreviewWindowState {
    const url = normalizePreviewUrl(input?.url)
    const title = normalizeTitle(input?.title)
    const deviceId = normalizeDeviceId(input?.deviceId)
    const win = this.ensureWindow()
    this.deviceId = deviceId
    this.applyDevice()
    win.setTitle(title)
    this.setState({ open: true, url, deviceId, loading: true, error: null })
    if (win.webContents.getURL() !== url) {
      void win.loadURL(url)
    } else {
      win.webContents.reload()
    }
    if (!win.isVisible()) win.show()
    win.focus()
    return this.getState()
  }

  close(): PreviewWindowState {
    if (this.win && !this.win.isDestroyed()) this.win.close()
    // closed 事件是异步的，先同步把状态清掉，调用方拿到的不会是“还开着”。
    this.win = null
    this.emulationOn = false
    this.deviceId = null
    this.setState({ open: false, url: null, deviceId: null, loading: false, error: null })
    return this.getState()
  }

  reload(): PreviewWindowState {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.reload()
    return this.getState()
  }

  devtools(): PreviewWindowState {
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.openDevTools({ mode: 'detach' })
      this.win.focus()
    }
    return this.getState()
  }

  setDevice(deviceId: string | null): PreviewWindowState {
    this.deviceId = normalizeDeviceId(deviceId)
    this.applyDevice()
    this.setState({ deviceId: this.deviceId })
    return this.getState()
  }

  async external(url: string): Promise<void> {
    // 只放行 http(s)；file://、javascript: 之类不能从渲染层拉起。
    const target = new URL(url)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      throw new Error('只能打开 http(s) 地址')
    }
    await shell.openExternal(target.toString())
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    const layout = previewLayout(null, screen.getPrimaryDisplay().workAreaSize)
    const win = new BrowserWindow({
      width: layout.width,
      height: layout.height,
      minWidth: 360,
      minHeight: 480,
      show: false,
      title: '预览',
      backgroundColor: '#111413',
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
        spellcheck: false,
      },
    })
    this.win = win
    win.setMenuBarVisibility(false)

    win.webContents.setWindowOpenHandler(({ url }) => {
      // 预览页里的 target=_blank 交给系统浏览器，不在这里再开一个无地址栏窗口。
      try {
        const target = new URL(url)
        if (target.protocol === 'http:' || target.protocol === 'https:') void shell.openExternal(url)
      } catch {
        // 非法 URL 丢弃
      }
      return { action: 'deny' }
    })

    win.webContents.on('will-navigate', (event, url) => {
      if (isPreviewUrl(url)) return
      event.preventDefault()
      try {
        const target = new URL(url)
        if (target.protocol === 'http:' || target.protocol === 'https:') void shell.openExternal(url)
      } catch {
        // 非法 URL 丢弃
      }
    })

    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const key = input.key.toLowerCase()
      const devtools = input.key === 'F12' || ((input.control || input.meta) && input.shift && key === 'i')
      if (!devtools) return
      event.preventDefault()
      win.webContents.openDevTools({ mode: 'detach' })
    })

    win.webContents.on('did-finish-load', () => {
      this.applyDevice()
      this.setState({ loading: false, error: null })
    })
    win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      // -3 是用户主动中止（刷新/改地址），不是加载失败。
      if (!isMainFrame || code === -3) return
      this.setState({ loading: false, error: `${description}（${url}）` })
    })
    win.on('closed', () => {
      this.win = null
      this.setState({ open: false, url: null, deviceId: null, loading: false, error: null })
    })
    return win
  }

  private applyDevice(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    const device = this.deviceId ? (H5_DEVICES.find((item) => item.id === this.deviceId) ?? null) : null
    const layout = previewLayout(device, screen.getPrimaryDisplay().workAreaSize)
    win.setContentSize(layout.width, layout.height)
    if (device) {
      win.webContents.enableDeviceEmulation(previewEmulation(device, layout.scale))
      this.emulationOn = true
    } else if (this.emulationOn) {
      // Electron 43 在从未启用模拟的窗口上调用 disable 会直接崩掉主进程；
      // 只在确实开着 H5 模拟时收尾。
      win.webContents.disableDeviceEmulation()
      this.emulationOn = false
    }
  }

  private setState(patch: Partial<PreviewWindowState>): void {
    this.state = { ...this.state, ...patch }
    this.emit(this.getState())
  }
}

export function registerPreviewIpc(manager: PreviewWindowManager): void {
  // 记录哪些内嵌 webview 真正开过设备模拟。Electron 43 对“从未开过模拟”的
  // webContents 调用 disableDeviceEmulation 会直接杀掉主进程，所以必须成对。
  const emulatedGuests = new Set<number>()
  ipcMain.handle('preview:open', (_event, input: unknown) => manager.open(normalizeOpenInput(input)))
  ipcMain.handle('preview:close', () => manager.close())
  ipcMain.handle('preview:reload', () => manager.reload())
  ipcMain.handle('preview:devtools', () => manager.devtools())
  ipcMain.handle('preview:set-device', (_event, deviceId: unknown) =>
    manager.setDevice(deviceId === null || deviceId === undefined ? null : String(deviceId)),
  )
  ipcMain.handle('preview:external', (_event, url: unknown) => manager.external(String(url)))
  ipcMain.handle('preview:get-state', () => manager.getState())
  ipcMain.handle('preview:set-embedded-device', (event, id: unknown, device: unknown) => {
    const guestId = Number(id)
    if (!Number.isInteger(guestId) || guestId <= 0) throw new Error('预览目标无效')
    const target = webContents.fromId(guestId)
    if (!target || target.isDestroyed()) throw new Error('预览页面已关闭')
    if (target.hostWebContents?.id !== event.sender.id) throw new Error('预览目标不属于当前窗口')
    if (!isLoopbackUrl(target.getURL() || '')) throw new Error('只能预览本机 http(s) 地址')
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
}

function normalizeOpenInput(input: unknown): PreviewOpenInput {
  if (!input || typeof input !== 'object') throw new Error('预览参数无效')
  const record = input as Record<string, unknown>
  return {
    url: normalizePreviewUrl(record.url),
    title: normalizeTitle(record.title),
    deviceId: normalizeDeviceId(record.deviceId),
  }
}

function normalizePreviewUrl(value: unknown): string {
  if (typeof value !== 'string' || !isPreviewUrl(value)) {
    throw new Error('只能预览本机 http(s) 地址')
  }
  return value
}

function isPreviewUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackUrl(value)
  } catch {
    return false
  }
}

function normalizeTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.trim() : ''
  return title.slice(0, 120) || '预览'
}

function normalizeDeviceId(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const id = String(value)
  if (!H5_DEVICES.some((item) => item.id === id)) throw new Error('未知的预览设备')
  return id
}

function normalizeEmbeddedDevice(value: unknown): { width: number; height: number; dpr: number } | null {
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