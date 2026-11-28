import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  screen,
  type Display,
  type NativeImage,
  type WebContents,
} from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  screenshotFileName,
  type Rect,
  type ShotActionReply,
  type ShotOverlayPayload,
  type ShotWindow,
} from '../shared/screenshot'
import { listTopWindows, type TopWindowRect } from './window-list'

interface ScreenshotServiceOptions {
  isDev: boolean
  rendererUrl: string | null
  preload: string
  mainWindow: () => BrowserWindow | null
  /** 截图完成后记一条应用活动；由主进程决定是否落盘，覆盖层不直接写记忆。 */
  onCaptured?: (kind: 'copy' | 'save', path: string | null) => void
}

interface ScreenCapture {
  display: Display
  image: NativeImage
  label: string
}

const MAX_DATA_URL_LENGTH = 96 * 1024 * 1024
const OVERLAY_LOAD_TIMEOUT = 8_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 微信式截图：先抓每块屏幕的静态图，再为每块屏幕盖一个无边框置顶窗口，
 * 所有标注都画在覆盖层上，最后只导出选区内的像素。
 *
 * 每屏一个覆盖窗而不是一个横跨全部屏幕的窗口：Windows 多显示器、不同缩放比
 * 下，单个窗口的 DIP 坐标和截图物理像素无法稳定对齐，分开处理最可靠。
 *
 * 性能模型：
 * - 覆盖窗在启动时预热并一直保留，截图结束只 hide，不销毁；
 * - 启动时缓存一帧桌面，按下快捷键先用缓存帧立即可见，再抓新帧通过
 *   shot:updated 替换，避免用户先看到几百毫秒的“正在准备截图”；
 * - 预热帧只在内存里，不落盘；截图内容本身仍以按下快捷键时的新帧为准。
 */
export class ScreenshotService {
  private readonly overlays = new Map<string, BrowserWindow>()
  private readonly payloads = new Map<number, ShotOverlayPayload>()
  private readonly loadTimers = new Map<number, NodeJS.Timeout>()
  private readonly ready = new Set<number>()
  private active = false
  private focusDisplayId: string | null = null
  private refocusMain = false
  private warmPromise: Promise<void> | null = null
  private warmToken = 0
  private ensureChain: Promise<void> = Promise.resolve()
  private displaysKey = ''
  private disposing = false

  constructor(private readonly options: ScreenshotServiceOptions) {}

  /** 应用启动后预热覆盖层和第一帧缓存；失败不打扰用户，下一次截图会走冷启动。 */
  prewarm(): void {
    if (this.active || this.warmPromise || this.disposing) return
    const token = this.warmToken
    this.warmPromise = this.warmUp(token)
      .catch(() => undefined)
      .finally(() => {
        this.warmPromise = null
      })
  }

  async start(): Promise<ShotActionReply> {
    if (this.active) return { ok: false, error: '截图已在进行中' }
    this.active = true
    // 预热可能还在抓帧；新一次截图以自己抓到的帧为准，旧预热帧不能覆盖。
    this.warmToken += 1
    try {
      const main = this.options.mainWindow()
      this.refocusMain = !!main && !main.isDestroyed() && main.isFocused()

      const displays = screen.getAllDisplays()
      if (displays.length === 0) throw new Error('没有检测到显示器')

      const focusDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      this.focusDisplayId = String(focusDisplay.id)

      // 先显示缓存帧，哪怕新帧还没抓完。没有缓存时这里什么都不做，
      // 等下面 createOverlay 加载完成后由覆盖层的 shot:show 再显示。
      this.showCachedOverlays(displays)

      // 窗口枚举依赖 PowerShell，和抓屏并行跑；各屏抓取也并行。
      const windowsPromise = listTopWindows(process.pid)
      const captures = await this.captureAll(displays)
      if (captures.length === 0) throw new Error('未捕获到屏幕内容')
      const topWindows = await windowsPromise
      await this.ensureOverlays(displays, this.buildPayloads(displays, captures, topWindows))
      return { ok: true }
    } catch (error) {
      this.finish(true)
      return { ok: false, error: errorMessage(error) }
    }
  }

  overlayPayload(sender: WebContents): ShotOverlayPayload | null {
    if (!this.overlayFor(sender)) return null
    return this.payloads.get(sender.id) ?? null
  }

  show(sender: WebContents): void {
    const win = this.overlayFor(sender)
    const payload = this.payloads.get(sender.id)
    if (!win || !payload) return

    // 预热时覆盖层也会在图片加载完后调用 show；这里只记“已就绪”，
    // 不能把隐藏的预热窗弹出来。正式截图开始后 active 才为 true。
    this.ready.add(sender.id)
    const timer = this.loadTimers.get(sender.id)
    if (timer) {
      clearTimeout(timer)
      this.loadTimers.delete(sender.id)
    }
    if (!this.active) return
    this.showOverlay(win, payload)
  }

  copy(sender: WebContents, dataUrl: string): ShotActionReply {
    if (!this.overlayFor(sender)) return { ok: false, error: '截图窗口已关闭' }
    const image = this.imageFromDataUrl(dataUrl)
    if (!image) return { ok: false, error: '截图数据无效' }
    clipboard.writeImage(image)
    this.options.onCaptured?.('copy', null)
    return { ok: true }
  }

  async save(sender: WebContents, dataUrl: string): Promise<ShotActionReply> {
    const win = this.overlayFor(sender)
    if (!win) return { ok: false, error: '截图窗口已关闭' }
    const image = this.imageFromDataUrl(dataUrl)
    if (!image) return { ok: false, error: '截图数据无效' }

    // 保存对话框是独立窗口；先藏覆盖层，取消后再显示回来，避免对话框被置顶窗盖住。
    win.hide()
    const result = await dialog.showSaveDialog({
      title: '保存截图',
      defaultPath: join(app.getPath('pictures'), screenshotFileName()),
      buttonLabel: '保存',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    })

    if (result.canceled || !result.filePath) {
      if (!win.isDestroyed()) {
        // 取消保存后把焦点还给覆盖层，否则用户要再点一下才能继续画/复制。
        win.show()
        win.focus()
      }
      return { ok: false, canceled: true }
    }

    try {
      writeFileSync(result.filePath, image.toPNG())
      this.options.onCaptured?.('save', result.filePath)
      return { ok: true, path: result.filePath }
    } catch (error) {
      if (!win.isDestroyed()) {
        win.show()
        win.focus()
      }
      return { ok: false, error: `保存失败：${errorMessage(error)}` }
    }
  }

  close(): void {
    this.finish(true)
  }

  dispose(): void {
    this.active = false
    this.disposing = true
    for (const timer of this.loadTimers.values()) clearTimeout(timer)
    this.loadTimers.clear()
    for (const win of this.overlays.values()) {
      if (win.isDestroyed()) continue
      win.removeAllListeners('closed')
      win.destroy()
    }
    this.overlays.clear()
    this.payloads.clear()
    this.ready.clear()
    this.displaysKey = ''
    this.disposing = false
  }

  private async warmUp(token: number): Promise<void> {
    const displays = screen.getAllDisplays()
    if (displays.length === 0) return

    const windowsPromise = listTopWindows(process.pid)
    const captures = await this.captureAll(displays)
    // 预热期间用户如果已经按下快捷键，这次预热帧已经过期，直接丢弃。
    if (token !== this.warmToken || this.active || captures.length === 0) return
    const topWindows = await windowsPromise
    if (token !== this.warmToken || this.active) return
    await this.ensureOverlays(displays, this.buildPayloads(displays, captures, topWindows))
  }

  private async captureAll(displays: Display[]): Promise<ScreenCapture[]> {
    const captures = await Promise.all(displays.map((display) => this.captureDisplay(display)))
    return captures.filter((capture): capture is ScreenCapture => capture !== null)
  }

  private async captureDisplay(display: Display): Promise<ScreenCapture | null> {
    const width = Math.max(1, Math.round(display.size.width * display.scaleFactor))
    const height = Math.max(1, Math.round(display.size.height * display.scaleFactor))
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width, height },
      fetchWindowIcons: false,
    })
    if (sources.length === 0) return null

    const preferred = sources.find((source) => source.display_id === String(display.id))
    const fallback = sources.find((source) => {
      const size = source.thumbnail.getSize()
      if (size.width <= 0 || size.height <= 0) return false
      return Math.abs(size.width / size.height - width / height) < 0.02
    })
    const source = preferred ?? fallback ?? (sources.length === 1 ? sources[0] : null)
    if (!source) return null
    if (source.thumbnail.isEmpty()) return null

    return {
      display,
      image: source.thumbnail,
      label: display.label || `显示器 ${display.id}`,
    }
  }

  private buildPayloads(
    displays: Display[],
    captures: ScreenCapture[],
    topWindows: TopWindowRect[],
  ): Map<string, ShotOverlayPayload> {
    const captureById = new Map(captures.map((capture) => [String(capture.display.id), capture]))
    const payloads = new Map<string, ShotOverlayPayload>()
    displays.forEach((display, index) => {
      const capture = captureById.get(String(display.id))
      if (!capture) return
      payloads.set(
        String(display.id),
        this.buildPayload(capture, topWindows, displays.length > 1 ? index + 1 : 0),
      )
    })
    return payloads
  }

  private buildPayload(
    capture: ScreenCapture,
    topWindows: TopWindowRect[],
    displayIndex: number,
  ): ShotOverlayPayload {
    const { display, image, label } = capture
    const windows: ShotWindow[] = []
    const seen = new Set<string>()
    for (const top of topWindows) {
      const rect = this.windowToLocalRect(top, display)
      if (!rect) continue
      // 同一标题的多个窗口（例如多开资源管理器）只保留第一个，避免高亮框叠在一起。
      const key = `${top.title}:${rect.x}:${rect.y}:${rect.width}:${rect.height}`
      if (seen.has(key)) continue
      seen.add(key)
      windows.push({ title: top.title, rect })
    }

    return {
      displayId: String(display.id),
      label: displayIndex > 0 ? `${label} · ${displayIndex}` : label,
      image: image.toDataURL(),
      cssWidth: display.bounds.width,
      cssHeight: display.bounds.height,
      scaleFactor: display.scaleFactor,
      windows,
    }
  }

  /** Win32 物理像素窗口矩形 → 当前显示器覆盖层内的 DIP 坐标。 */
  private windowToLocalRect(top: TopWindowRect, display: Display): Rect | null {
    let left = top.x
    let right = top.x + top.width
    let topY = top.y
    let bottom = top.y + top.height

    if (typeof screen.screenToDipPoint === 'function') {
      const a = screen.screenToDipPoint({ x: left, y: topY })
      const b = screen.screenToDipPoint({ x: right, y: bottom })
      left = a.x
      topY = a.y
      right = b.x
      bottom = b.y
    }

    const clippedLeft = Math.max(left, display.bounds.x)
    const clippedTop = Math.max(topY, display.bounds.y)
    const clippedRight = Math.min(right, display.bounds.x + display.bounds.width)
    const clippedBottom = Math.min(bottom, display.bounds.y + display.bounds.height)
    if (clippedRight - clippedLeft < 8 || clippedBottom - clippedTop < 8) return null

    return {
      x: clippedLeft - display.bounds.x,
      y: clippedTop - display.bounds.y,
      width: clippedRight - clippedLeft,
      height: clippedBottom - clippedTop,
    }
  }

  private geometryKey(displays: Display[]): string {
    return displays
      .map(
        (display) =>
          `${display.id}:${display.bounds.x},${display.bounds.y},${display.bounds.width},${display.bounds.height}@${display.scaleFactor}`,
      )
      .join('|')
  }

  private showCachedOverlays(displays: Display[]): void {
    if (!this.displaysKey || this.displaysKey !== this.geometryKey(displays)) return
    const focusFirst = [...displays].sort((left, right) => {
      const leftFocus = String(left.id) === this.focusDisplayId ? 1 : 0
      const rightFocus = String(right.id) === this.focusDisplayId ? 1 : 0
      return rightFocus - leftFocus
    })
    for (const display of focusFirst) {
      const win = this.overlays.get(String(display.id))
      if (!win || win.isDestroyed() || !this.ready.has(win.webContents.id)) continue
      const payload = this.payloads.get(win.webContents.id)
      if (payload) this.showOverlay(win, payload)
    }
  }

  private showOverlay(win: BrowserWindow, payload: ShotOverlayPayload): void {
    if (payload.displayId === this.focusDisplayId) {
      win.show()
      win.focus()
    } else {
      // 非鼠标所在屏幕不能抢焦点，否则正在主屏上画选区会被打断。
      win.showInactive()
    }
  }

  /**
   * 覆盖层只创建一次：后续截图复用隐藏窗口，只更新 payload。
   * 加链式锁是因为预热和正式截图可能同时调用，不能重复创建同一块屏的窗口。
   */
  private ensureOverlays(
    displays: Display[],
    payloads: Map<string, ShotOverlayPayload>,
  ): Promise<void> {
    const task = this.ensureChain.then(() => this.ensureOverlaysNow(displays, payloads))
    this.ensureChain = task.catch(() => undefined)
    return task
  }

  private async ensureOverlaysNow(
    displays: Display[],
    payloads: Map<string, ShotOverlayPayload>,
  ): Promise<void> {
    const key = this.geometryKey(displays)
    if (this.displaysKey && this.displaysKey !== key) this.destroyOverlays()
    this.displaysKey = key

    const creations: Promise<void>[] = []
    for (const display of displays) {
      const displayId = String(display.id)
      const payload = payloads.get(displayId)
      if (!payload) continue
      const current = this.overlays.get(displayId)
      if (current && !current.isDestroyed()) {
        const webContentsId = current.webContents.id
        this.payloads.set(webContentsId, payload)
        if (!current.webContents.isDestroyed()) {
          current.webContents.send('shot:updated', payload)
        }
        // 预热窗如果不是在 active 期间显示过，可能仍是隐藏状态；
        // 新一轮截图拿到新帧后补一次显示。
        if (this.active && this.ready.has(webContentsId) && !current.isVisible()) {
          this.showOverlay(current, payload)
        }
        continue
      }
      creations.push(this.createOverlay(display, payload))
    }
    await Promise.all(creations)
  }

  private async createOverlay(display: Display, payload: ShotOverlayPayload): Promise<void> {
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      show: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      roundedCorners: false,
      backgroundColor: '#000000',
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    })

    win.setMenuBarVisibility(false)
    win.setAlwaysOnTop(true, 'screen-saver')
    // 覆盖层对用户可见，但必须从系统截屏里排除；否则“先显示缓存帧、再抓新帧”
    // 会把覆盖层自己拍进去，形成一层套一层的黑图。Windows 上这会走
    // WDA_EXCLUDEFROMCAPTURE，桌面截图看到的是覆盖层下面的真实桌面。
    win.setContentProtection(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())

    const displayId = String(display.id)
    const webContentsId = win.webContents.id
    this.overlays.set(displayId, win)
    this.payloads.set(webContentsId, payload)

    const fail = (): void => {
      // 覆盖层加载失败必须整体退出，不能留一块黑屏把桌面锁住。
      if (win.isDestroyed()) return
      if (this.active) this.finish(true)
      else {
        this.overlays.delete(displayId)
        win.destroy()
      }
    }
    win.webContents.on('did-fail-load', fail)
    win.webContents.on('render-process-gone', fail)

    const timer = setTimeout(() => {
      this.loadTimers.delete(webContentsId)
      if (!win.isDestroyed() && !win.isVisible()) {
        if (this.active) this.finish(true)
        else {
          this.overlays.delete(displayId)
          win.destroy()
        }
      }
    }, OVERLAY_LOAD_TIMEOUT)
    this.loadTimers.set(webContentsId, timer)

    win.on('closed', () => {
      const pending = this.loadTimers.get(webContentsId)
      if (pending) clearTimeout(pending)
      this.loadTimers.delete(webContentsId)
      this.payloads.delete(webContentsId)
      this.ready.delete(webContentsId)
      if (this.overlays.get(displayId) === win) this.overlays.delete(displayId)
      // 用户用 Alt+F4 关掉任意一块屏的覆盖层，就视为退出整个截图。
      if (this.active && !this.disposing) this.finish(true)
    })

    const query = new URLSearchParams({ shot: '1', display: payload.displayId })
    if (this.options.isDev && this.options.rendererUrl) {
      const url = new URL(this.options.rendererUrl)
      for (const [key, value] of query) url.searchParams.set(key, value)
      await win.loadURL(url.toString())
    } else {
      await win.loadFile(join(__dirname, '../renderer/index.html'), {
        query: { shot: '1', display: payload.displayId },
      })
    }
  }

  private destroyOverlays(): void {
    for (const timer of this.loadTimers.values()) clearTimeout(timer)
    this.loadTimers.clear()
    for (const win of this.overlays.values()) {
      if (win.isDestroyed()) continue
      win.removeAllListeners('closed')
      win.destroy()
    }
    this.overlays.clear()
    this.payloads.clear()
    this.ready.clear()
    this.displaysKey = ''
  }

  private overlayFor(sender: WebContents): BrowserWindow | null {
    const win = BrowserWindow.fromWebContents(sender)
    if (!win || win.isDestroyed()) return null
    for (const candidate of this.overlays.values()) {
      if (candidate === win) return win
    }
    return null
  }

  private imageFromDataUrl(dataUrl: string): NativeImage | null {
    if (typeof dataUrl !== 'string') return null
    if (!dataUrl.startsWith('data:image/png;base64,')) return null
    if (dataUrl.length > MAX_DATA_URL_LENGTH) return null
    try {
      const image = nativeImage.createFromDataURL(dataUrl)
      return image.isEmpty() ? null : image
    } catch {
      return null
    }
  }

  private finish(focusMain: boolean): void {
    if (!this.active && this.overlays.size === 0) return
    const refocusMain = this.refocusMain
    this.active = false
    this.focusDisplayId = null
    this.refocusMain = false

    for (const timer of this.loadTimers.values()) clearTimeout(timer)
    this.loadTimers.clear()

    // 不销毁覆盖层：下次按快捷键可以直接显示同一批窗口和缓存帧。
    // 但选区/标注必须清掉，否则下一次截图会带着上一次的画框。
    for (const win of this.overlays.values()) {
      if (win.isDestroyed()) continue
      win.hide()
      if (!win.webContents.isDestroyed()) win.webContents.send('shot:reset')
    }

    if (!focusMain || !refocusMain) return
    const main = this.options.mainWindow()
    if (!main || main.isDestroyed()) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  }
}

export function registerScreenshotIpc(service: ScreenshotService): void {
  ipcMain.handle('shot:start', () => service.start())
  ipcMain.handle('shot:ready', (event) => service.overlayPayload(event.sender))
  ipcMain.handle('shot:show', (event) => {
    service.show(event.sender)
  })
  ipcMain.handle('shot:copy', (event, dataUrl: string) => service.copy(event.sender, dataUrl))
  ipcMain.handle('shot:save', (event, dataUrl: string) => service.save(event.sender, dataUrl))
  ipcMain.handle('shot:close', () => service.close())
}