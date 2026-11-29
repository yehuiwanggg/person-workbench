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
import { captureDisplaysNative, nativeCapturePath } from './native-capture'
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
  private readonly revealed = new Set<number>()
  private readonly revealTimers = new Map<number, NodeJS.Timeout>()
  private active = false
  private uiReady = false
  private focusDisplayId: string | null = null
  private refocusMain = false
  private warmPromise: Promise<void> | null = null
  private warmToken = 0
  private ensureChain: Promise<void> = Promise.resolve()
  private displaysKey = ''
  private disposing = false
  private toast: BrowserWindow | null = null
  private toastHideTimer: NodeJS.Timeout | null = null

  constructor(private readonly options: ScreenshotServiceOptions) {}

  /**
   * 等启动画面真正退出后再预热。
   *
   * 之前窗口一创建就抓帧，缓存到的是启动画面；用户第一次截图会先看到
   * 这帧深色启动页，再被新帧替换，表现就是“黑一下”。这里把“界面已就绪”
   * 作为预热前提，宁可第一次慢一点，也不拿启动画面当截图底图。
   */
  markUiReady(): void {
    if (this.uiReady || this.disposing) return
    this.uiReady = true
    this.prewarm()
  }

  /** 预热覆盖层和第一帧缓存；失败不打扰用户，下一次截图会走冷启动。 */
  prewarm(): void {
    // 启动画面/过渡页阶段不抓缓存，避免把深色页面缓存成第一张截图。
    if (!this.uiReady || this.active || this.warmPromise || this.disposing) return
    const token = this.warmToken
    this.warmPromise = this.warmUp(token)
      .catch(() => undefined)
      .finally(() => {
        this.warmPromise = null
      })
  }

  async start(): Promise<ShotActionReply> {
    if (this.active) return { ok: false, error: '截图已在进行中' }
    // 上一次“已复制”提示还没消失时用户又开始截图，先收掉，避免盖在选区上。
    this.destroyToast()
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

      // 原生 helper 能直接抓当前帧，就等新帧到了再显示，避免先露出旧缓存帧。
      // helper 缺失/失败时仍保留原来的“缓存帧先出现”兜底。
      if (!nativeCapturePath()) this.showCachedOverlays(displays)

      // 窗口枚举依赖 PowerShell，和抓屏并行跑；各屏抓取也并行。
      const started = Date.now()
      const windowsPromise = listTopWindows(process.pid)
      const captures = await this.captureAll(displays)
      const capturedAt = Date.now()
      if (captures.length === 0) throw new Error('未捕获到屏幕内容')

      // 先显示当前帧，不等 PowerShell 窗口枚举：窗口这么多时枚举可能比抓屏更慢，
      // 不能让用户为了几个悬停高亮多等半秒。枚举结果稍后再推一次 payload。
      await this.ensureOverlays(displays, this.buildPayloads(displays, captures, []))
      const shownAt = Date.now()
      const topWindows = await windowsPromise
      const windowsAt = Date.now()
      await this.ensureOverlays(displays, this.buildPayloads(displays, captures, topWindows))
      if (process.env.PERSON_WORKBENCH_DEBUG) {
        console.log(`[screenshot] capture=${capturedAt - started}ms firstShow=${shownAt - capturedAt}ms windows=${windowsAt - shownAt}ms update=${Date.now() - windowsAt}ms`)
      }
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
      if (!win.isDestroyed()) {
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
    for (const timer of this.loadTimers.values()) clearTimeout(timer)
    this.loadTimers.clear()
    for (const timer of this.revealTimers.values()) clearTimeout(timer)
    this.revealTimers.clear()
    this.revealed.clear()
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
    const { display, image, dataUrl, label } = capture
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
      image: dataUrl ?? image?.toDataURL() ?? '',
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
    const focus = payload.displayId === this.focusDisplayId
    const webContentsId = win.webContents.id
    // 已显示或已完成淡入的窗口只补焦点，不能因为第二次 shot:show 再压到 1%。
    if (win.isVisible() || this.revealed.has(webContentsId)) {
      if (focus) win.focus()
      return
    }

    const pending = this.revealTimers.get(webContentsId)
    if (pending) clearTimeout(pending)

    // 隐藏窗口第一次 show 时，Windows 可能先呈现一帧黑色背景，即使页面在
    // 隐藏状态下已经画好。先以 1% 不透明度显示，等窗口完成一次合成后再
    // 恢复，避免这帧黑色露出；用户看到的是桌面，不是黑屏。
    win.setOpacity(0.01)
    if (focus) {
      win.show()
      win.focus()
    } else {
      // 非鼠标所在屏幕不能抢焦点，否则正在主屏上画选区会被打断。
      win.showInactive()
    }
    const timer = setTimeout(() => {
      this.revealTimers.delete(webContentsId)
      if (!win.isDestroyed()) {
        win.setOpacity(1)
        this.revealed.add(webContentsId)
      }
    }, 48)
    this.revealTimers.set(webContentsId, timer)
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
      this.revealed.delete(webContentsId)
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
    for (const timer of this.revealTimers.values()) clearTimeout(timer)
    this.revealTimers.clear()
    this.revealed.clear()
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
    for (const timer of this.revealTimers.values()) clearTimeout(timer)
    this.revealTimers.clear()
    this.revealed.clear()

    // 不销毁覆盖层：下次按快捷键可以直接显示同一批窗口和缓存帧。
    // 但选区/标注必须清掉，否则下一次截图会带着上一次的画框。
    for (const win of this.overlays.values()) {
      if (win.isDestroyed()) continue
      // 清掉淡入状态，下一次显示必须重新走“低不透明度 -> 完成合成 -> 恢复”。
      win.setOpacity(1)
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
  // 渲染层在启动画面完全退出后通知一次，之后才允许抓缓存帧。
  ipcMain.handle('shot:prewarm', () => service.markUiReady())
  ipcMain.handle('shot:ready', (event) => service.overlayPayload(event.sender))
  ipcMain.handle('shot:show', (event) => {
    service.show(event.sender)
  })
  ipcMain.handle('shot:copy', (event, dataUrl: string) => service.copy(event.sender, dataUrl))
  ipcMain.handle('shot:save', (event, dataUrl: string) => service.save(event.sender, dataUrl))
  ipcMain.handle('shot:close', () => service.close())
  ipcMain.handle('shot:notify-copied', () => service.notifyCopied())
}