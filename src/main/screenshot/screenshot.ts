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
} from '../../shared/screenshot'
import { captureDisplaysNative } from './native-capture'
import { pickScreenSource } from './source-pick'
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
  /** desktopCapturer 回退路径的 NativeImage；原生 helper 直接给 dataUrl。 */
  image?: NativeImage
  dataUrl?: string
  label: string
  /** desktopCapturer 的源 id，回退抓图时用来防止两块屏共用同一张图。 */
  sourceId?: string
}

const MAX_DATA_URL_LENGTH = 96 * 1024 * 1024
const OVERLAY_LOAD_TIMEOUT = 8_000
const OVERLAY_COMPOSITOR_WARMUP = 48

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
 * 启动时预热窗口。抓屏完成后，并行准备系统合成窗口及渲染层图片，
 * 待本次截图就绪后再显示，截图期间保持同一帧。
 */
export class ScreenshotService {
  private readonly overlays = new Map<string, BrowserWindow>()
  private readonly payloads = new Map<number, ShotOverlayPayload>()
  private readonly loadTimers = new Map<number, NodeJS.Timeout>()
  private readonly preparedAt = new Map<number, number>()
  private readonly revealTimers = new Map<number, NodeJS.Timeout>()
  private active = false
  private frameId = 0
  private uiReady = false
  private focusDisplayId: string | null = null
  private refocusMain = false
  private ensureChain: Promise<void> = Promise.resolve()
  private displaysKey = ''
  private disposing = false
  private toast: BrowserWindow | null = null
  private toastHideTimer: NodeJS.Timeout | null = null

  constructor(private readonly options: ScreenshotServiceOptions) {}

  markUiReady(): void {
    if (this.uiReady || this.disposing) return
    this.uiReady = true
    if (this.active) return
    void this.ensureOverlays(screen.getAllDisplays()).catch(() => undefined)
  }

  async start(): Promise<ShotActionReply> {
    if (this.active) return { ok: false, error: '截图已在进行中' }
    // 上一次“已复制”提示还没消失时用户又开始截图，先收掉，避免盖在选区上。
    this.destroyToast()
    this.active = true
    const frameId = ++this.frameId
    try {
      const main = this.options.mainWindow()
      this.refocusMain = !!main && !main.isDestroyed() && main.isFocused()

      const displays = screen.getAllDisplays()
      if (displays.length === 0) throw new Error('没有检测到显示器')

      const focusDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      this.focusDisplayId = String(focusDisplay.id)

      // 窗口枚举依赖 PowerShell，和抓屏并行跑；各屏抓取也并行。
      const started = Date.now()
      const windowsPromise = listTopWindows(process.pid)
      const captures = await this.captureAll(displays)
      const capturedAt = Date.now()
      if (!this.active || this.frameId !== frameId) return { ok: false, canceled: true }
      if (captures.length === 0) throw new Error('未捕获到屏幕内容')

      // 窗口识别结果独立发送，当前帧只传一次。
      await this.ensureOverlays(displays, this.buildPayloads(displays, captures, frameId), frameId)
      const submittedAt = Date.now()
      const topWindows = await windowsPromise
      if (!this.active || this.frameId !== frameId) return { ok: false, canceled: true }
      this.updateWindows(displays, frameId, topWindows)
      if (process.env.PERSON_WORKBENCH_DEBUG) {
        console.log(`[screenshot] capture=${capturedAt - started}ms submit=${submittedAt - capturedAt}ms windows=${Date.now() - submittedAt}ms`)
      }
      return { ok: true }
    } catch (error) {
      if (this.frameId === frameId) this.finish(true)
      return { ok: false, error: errorMessage(error) }
    }
  }

  overlayPayload(sender: WebContents): ShotOverlayPayload | null {
    if (!this.overlayFor(sender)) return null
    return this.payloads.get(sender.id) ?? null
  }

  show(sender: WebContents, frameId: number): void {
    const win = this.overlayFor(sender)
    const payload = this.payloads.get(sender.id)
    const preparedAt = this.preparedAt.get(sender.id)
    if (!this.active || frameId !== this.frameId || !win || payload?.frameId !== frameId || preparedAt === undefined) return

    this.preparedAt.delete(sender.id)
    clearTimeout(this.loadTimers.get(sender.id))
    this.loadTimers.delete(sender.id)

    const reveal = (): void => {
      this.revealTimers.delete(sender.id)
      if (!this.active || this.frameId !== frameId || win.isDestroyed()) return
      win.setIgnoreMouseEvents(false)
      win.setOpacity(1)
      if (payload.displayId === this.focusDisplayId) win.focus()
    }
    const remaining = OVERLAY_COMPOSITOR_WARMUP - (performance.now() - preparedAt)
    if (remaining > 0) this.revealTimers.set(sender.id, setTimeout(reveal, remaining))
    else reveal()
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
    // 保存对话框打开期间用户可能按 Esc/右键关掉覆盖层，甚至已经开始下一次截图。
    // 返回后必须确认还是同一帧，否则不能把已经关闭的旧窗口重新 show 出来。
    const frameId = this.frameId

    // 保存对话框是独立窗口；先藏覆盖层，取消后再显示回来，避免对话框被置顶窗盖住。
    win.hide()
    const result = await dialog.showSaveDialog({
      title: '保存截图',
      defaultPath: join(app.getPath('pictures'), screenshotFileName()),
      buttonLabel: '保存',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    })

    if (result.canceled || !result.filePath) {
      if (this.active && this.frameId === frameId && !win.isDestroyed()) {
        // 取消保存后把焦点还给覆盖层，否则用户要再点一下才能继续画/复制。
        win.setOpacity(1)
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
      if (this.active && this.frameId === frameId && !win.isDestroyed()) {
        win.setOpacity(1)
        win.show()
        win.focus()
      }
      return { ok: false, error: `保存失败：${errorMessage(error)}` }
    }
  }

  close(): void {
    this.finish(true)
  }

  /**
   * 微信式复制提示：截图窗先关闭，再由主进程单独弹一个不抢焦点、可点击穿透的
   * 小窗。不能把提示放在截图覆盖层里再延时关闭，那样用户会先看到提示再回到桌面，
   * 和微信“截完立刻消失、屏幕中间提示一下”的节奏不一致。
   */
  notifyCopied(): void {
    if (this.disposing) return
    this.destroyToast()

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const width = 248
    const height = 68
    const win = new BrowserWindow({
      width,
      height,
      x: Math.round(display.workArea.x + (display.workArea.width - width) / 2),
      y: Math.round(display.workArea.y + (display.workArea.height - height) / 2),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    this.toast = win
    win.setMenuBarVisibility(false)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setIgnoreMouseEvents(true)
    // 后续预热的截图不能把提示小窗拍进去。
    win.setContentProtection(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.on('closed', () => {
      if (this.toast === win) this.toast = null
    })
    win.once('ready-to-show', () => {
      if (win.isDestroyed() || this.toast !== win) return
      win.showInactive()
      this.toastHideTimer = setTimeout(() => {
        this.toastHideTimer = null
        if (!win.isDestroyed()) win.destroy()
      }, 1400)
    })

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  html, body { width: 100%; height: 100%; margin: 0; background: transparent; overflow: hidden; }
  body { display: flex; align-items: center; justify-content: center; padding: 8px; box-sizing: border-box; }
  .toast {
    width: 100%; height: 52px; display: flex; align-items: center; justify-content: center; gap: 8px;
    border: 1px solid rgba(31, 35, 33, 0.12); border-radius: 14px;
    background: rgba(255, 255, 255, 0.98); box-shadow: 0 10px 26px rgba(0, 0, 0, 0.18);
    color: #1f2321; font: 600 14px/1 "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
    letter-spacing: 0.2px; animation: toast-in 150ms cubic-bezier(.2, .8, .2, 1);
    -webkit-app-region: drag; user-select: none;
  }
  .check {
    width: 20px; height: 20px; border-radius: 50%; background: #2f9e63;
    display: flex; align-items: center; justify-content: center;
  }
  .check svg { width: 12px; height: 12px; display: block; }
  @keyframes toast-in { from { opacity: 0; transform: translateY(4px) scale(.97); } to { opacity: 1; transform: none; } }
</style>
</head>
<body>
  <div class="toast">
    <span class="check"><svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.2 6.2 4.8 8.8 9.8 3.4" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
    <span>已添加到剪贴板</span>
  </div>
</body>
</html>`
    void win.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`).catch(() => {
      if (!win.isDestroyed()) win.destroy()
    })
  }

  private destroyToast(): void {
    if (this.toastHideTimer) {
      clearTimeout(this.toastHideTimer)
      this.toastHideTimer = null
    }
    const win = this.toast
    this.toast = null
    if (win && !win.isDestroyed()) {
      win.removeAllListeners('closed')
      win.destroy()
    }
  }

  dispose(): void {
    this.active = false
    this.disposing = true
    this.destroyToast()
    this.destroyOverlays()
    this.disposing = false
  }

  private async captureAll(displays: Display[]): Promise<ScreenCapture[]> {
    // 原生 GDI helper：一次进程调用抓所有屏，避免 desktopCapturer 的
    // “抓图→PNG/dataURL→IPC→解码”链路；失败时完整回退旧路径。
    const native = await captureDisplaysNative(displays)
    if (native) {
      const captures = displays
        .map((display): ScreenCapture | null => {
          const capture = native.get(String(display.id))
          return capture
            ? {
              display,
              dataUrl: `data:image/png;base64,${capture.png.toString('base64')}`,
              label: display.label || `显示器 ${display.id}`,
            }
            : null
        })
        .filter((capture): capture is ScreenCapture => capture !== null)
      if (captures.length === displays.length) return captures
    }
    const captures: ScreenCapture[] = []
    const usedSources = new Set<string>()
    // 回退路径逐屏抓：desktopCapturer 一次返回所有源，两块同尺寸屏可能匹配到同一个源。
    // 串行并记录已用 id，保证每块屏拿到不同的截图。
    for (const display of displays) {
      const capture = await this.captureDisplay(display, usedSources)
      if (!capture) continue
      captures.push(capture)
      if (capture.sourceId) usedSources.add(capture.sourceId)
    }
    return captures
  }

  private async captureDisplay(display: Display, usedSources: ReadonlySet<string>): Promise<ScreenCapture | null> {
    const width = Math.max(1, Math.round(display.size.width * display.scaleFactor))
    const height = Math.max(1, Math.round(display.size.height * display.scaleFactor))
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width, height },
      fetchWindowIcons: false,
    })
    if (sources.length === 0) return null

    const picked = pickScreenSource(
      sources.map((source) => {
        const size = source.thumbnail.getSize()
        return {
          id: source.id,
          displayId: source.display_id,
          width: size.width,
          height: size.height,
        }
      }),
      String(display.id),
      width,
      height,
      usedSources,
    )
    if (!picked) return null
    const source = sources.find((item) => item.id === picked.id)
    if (!source || source.thumbnail.isEmpty()) return null

    return {
      display,
      image: source.thumbnail,
      label: display.label || `显示器 ${display.id}`,
      sourceId: source.id,
    }
  }

  private buildPayloads(
    displays: Display[],
    captures: ScreenCapture[],
    frameId: number,
  ): Map<string, ShotOverlayPayload> {
    const captureById = new Map(captures.map((capture) => [String(capture.display.id), capture]))
    const payloads = new Map<string, ShotOverlayPayload>()
    displays.forEach((display, index) => {
      const capture = captureById.get(String(display.id))
      if (!capture) return
      const { image, dataUrl, label } = capture
      const displayId = String(display.id)
      payloads.set(displayId, {
        frameId,
        displayId,
        label: displays.length > 1 ? `${label} · ${index + 1}` : label,
        image: dataUrl ?? image?.toDataURL() ?? '',
        cssWidth: display.bounds.width,
        cssHeight: display.bounds.height,
        scaleFactor: display.scaleFactor,
        windows: [],
      })
    })
    return payloads
  }

  private updateWindows(
    displays: Display[],
    frameId: number,
    topWindows: TopWindowRect[],
  ): void {
    for (const display of displays) {
      const win = this.overlays.get(String(display.id))
      if (!win || win.isDestroyed()) continue
      const payload = this.payloads.get(win.webContents.id)
      if (payload?.frameId !== frameId) continue
      payload.windows = this.buildWindows(display, topWindows)
      win.webContents.send('shot:windows', frameId, payload.windows)
    }
  }

  private buildWindows(display: Display, topWindows: TopWindowRect[]): ShotWindow[] {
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

    return windows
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

  private prepareOverlay(win: BrowserWindow, payload: ShotOverlayPayload): void {
    const webContentsId = win.webContents.id
    this.payloads.set(webContentsId, payload)
    // 桌面抓取已完成。先透明挂载，让 Windows 合成与图片解码并行。
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
    this.preparedAt.set(webContentsId, performance.now())
    const timer = setTimeout(() => {
      if (!win.isDestroyed()) win.destroy()
    }, OVERLAY_LOAD_TIMEOUT)
    this.loadTimers.set(webContentsId, timer)
  }

  /**
   * 覆盖层只创建一次：后续截图复用隐藏窗口，只更新 payload。
   * 加链式锁是因为预热和正式截图可能同时调用，不能重复创建同一块屏的窗口。
   */
  private ensureOverlays(
    displays: Display[],
    payloads?: Map<string, ShotOverlayPayload>,
    frameId?: number,
  ): Promise<void> {
    const task = this.ensureChain.then(() => {
      if (frameId !== undefined && (!this.active || this.frameId !== frameId)) return
      return this.ensureOverlaysNow(displays, payloads)
    })
    this.ensureChain = task.catch(() => undefined)
    return task
  }

  private async ensureOverlaysNow(
    displays: Display[],
    payloads?: Map<string, ShotOverlayPayload>,
  ): Promise<void> {
    const key = this.geometryKey(displays)
    if (this.displaysKey && this.displaysKey !== key) this.destroyOverlays()
    this.displaysKey = key

    const creations: Promise<void>[] = []
    for (const display of displays) {
      const displayId = String(display.id)
      const payload = payloads?.get(displayId)
      if (payloads && !payload) continue
      const current = this.overlays.get(displayId)
      if (current && !current.isDestroyed()) {
        if (payload) {
          this.prepareOverlay(current, payload)
          current.webContents.send('shot:updated', payload)
        }
        continue
      }
      creations.push(this.createOverlay(display, payload))
    }
    await Promise.all(creations)
  }

  private async createOverlay(display: Display, payload?: ShotOverlayPayload): Promise<void> {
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
    // Windows 用 WDA_EXCLUDEFROMCAPTURE 排除截图工具的覆盖窗。
    win.setContentProtection(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())

    const displayId = String(display.id)
    const webContentsId = win.webContents.id
    this.overlays.set(displayId, win)
    if (payload) this.prepareOverlay(win, payload)

    const fail = (): void => {
      // 覆盖层加载失败必须整体退出，不能留一块黑屏把桌面锁住。
      if (!win.isDestroyed()) win.destroy()
    }
    win.webContents.on('did-fail-load', fail)
    win.webContents.on('render-process-gone', fail)

    win.on('closed', () => {
      const pending = this.loadTimers.get(webContentsId)
      if (pending) clearTimeout(pending)
      this.loadTimers.delete(webContentsId)
      this.payloads.delete(webContentsId)
      this.preparedAt.delete(webContentsId)
      if (this.overlays.get(displayId) === win) this.overlays.delete(displayId)
      // 用户用 Alt+F4 关掉任意一块屏的覆盖层，就视为退出整个截图。
      if (this.active && !this.disposing) this.finish(true)
    })

    const query = new URLSearchParams({ shot: '1', display: displayId })
    if (this.options.isDev && this.options.rendererUrl) {
      const url = new URL(this.options.rendererUrl)
      for (const [key, value] of query) url.searchParams.set(key, value)
      await win.loadURL(url.toString())
    } else {
      await win.loadFile(join(__dirname, '../renderer/index.html'), {
        query: { shot: '1', display: displayId },
      })
    }
  }

  private destroyOverlays(): void {
    for (const timer of this.loadTimers.values()) clearTimeout(timer)
    this.loadTimers.clear()
    for (const timer of this.revealTimers.values()) clearTimeout(timer)
    this.revealTimers.clear()
    this.preparedAt.clear()
    for (const win of this.overlays.values()) {
      if (win.isDestroyed()) continue
      win.removeAllListeners('closed')
      win.destroy()
    }
    this.overlays.clear()
    this.payloads.clear()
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
    for (const timer of this.revealTimers.values()) clearTimeout(timer)
    this.revealTimers.clear()
    this.preparedAt.clear()
    this.payloads.clear()

    // 截图窗口留给下一次使用。隐藏后再清空渲染层画面和选区。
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
  // 渲染层在启动画面完全退出后通知一次，预热隐藏的截图窗口。
  ipcMain.handle('shot:prewarm', () => service.markUiReady())
  ipcMain.handle('shot:ready', (event) => service.overlayPayload(event.sender))
  ipcMain.handle('shot:show', (event, frameId: number) => {
    service.show(event.sender, frameId)
  })
  ipcMain.handle('shot:copy', (event, dataUrl: string) => service.copy(event.sender, dataUrl))
  ipcMain.handle('shot:save', (event, dataUrl: string) => service.save(event.sender, dataUrl))
  ipcMain.handle('shot:close', () => service.close())
  ipcMain.handle('shot:notify-copied', () => service.notifyCopied())
}
