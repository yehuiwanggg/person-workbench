import { app, dialog, ipcMain, shell, type BrowserWindow, type WebContents } from 'electron'
import { get as httpGet, type ClientRequest } from 'node:http'
import { isSafeHostRoute } from '../../shared/dev-workbench-route'
import { consumeSseChunk, sseFrameData } from '../../shared/sse'
import { requestWorkbench } from './dev-workbench-request'
import { resolveFolderTarget, resolveOpenTarget } from './open-path'
import { projectIcon } from './project-icon'
import { WorkbenchTreeWatcher } from '../files/tree-watch'
import { join } from 'node:path'
import { registerDevelopmentRecord } from '../development-record/service'
import { assertMainWindowSender, isMainWindowSender } from '../ipc-trust'

const PREFIX = '/dsh-dev-workbench'

// 插件每 25 秒发一次 `: ping`。超过这个时间一个字节都没收到，说明连接已经半死
// （对端静默、NAT/代理掉线、休眠唤醒），但 TCP 不会给 close/error，只能靠看门狗。
const SSE_IDLE_TIMEOUT_MS = 60_000
const SSE_WATCHDOG_INTERVAL_MS = 10_000

/**
 * 工作台的运行状态本来就由插件 SSE 推送（server/state/logs），
 * 渲染层早期却每 3 秒拉一次 /state、每 1.5 秒拉一次 /logs。
 * 这里由主进程持有一条 SSE 连接再转给渲染层：文件树仍是每次现读磁盘，
 * 轮询只用于运行状态，去掉后状态由事件驱动更新。
 */
class WorkbenchEventStream {
  private readonly senders = new Map<WebContents, () => void>()
  private request: ClientRequest | null = null
  private retry: NodeJS.Timeout | null = null
  private watchdog: NodeJS.Timeout | null = null
  private lastByteAt = 0

  constructor(
    private readonly getPort: () => number | null,
    private readonly record: ReturnType<typeof registerDevelopmentRecord>,
    private readonly onSessionIdle?: (sessionId: string) => void,
  ) {}

  add(sender: WebContents): void {
    if (!this.senders.has(sender)) {
      const onDestroyed = (): void => this.remove(sender)
      this.senders.set(sender, onDestroyed)
      sender.once('destroyed', onDestroyed)
    }
    // 页面重载后同一个 WebContents 会再订阅一次；此时连接可能已经断了，
    // 不能因为「发送者已存在」就跳过重连，否则事件流会永久停在旧状态。
    if (!this.request) this.connect()
  }

  remove(sender: WebContents): void {
    const onDestroyed = this.senders.get(sender)
    if (!onDestroyed) return
    this.senders.delete(sender)
    if (!sender.isDestroyed()) sender.removeListener('destroyed', onDestroyed)
    if (this.senders.size === 0) this.stop()
  }

  private connect(): void {
    if (this.request || this.retry || this.senders.size === 0) return
    const port = this.getPort()
    if (!port) {
      this.scheduleRetry()
      return
    }
    try {
      // 旧连接关闭时不能清掉重订阅建立的新连接。
      const disconnected = (): void => {
        if (this.request !== request) return
        this.request = null
        this.clearWatchdog()
        this.scheduleRetry()
      }
      const request = httpGet(
        {
          host: '127.0.0.1',
          port,
          path: `${PREFIX}/events`,
          headers: { accept: 'text/event-stream' },
        },
        (response) => {
          response.on('close', disconnected)
          response.on('error', disconnected)
          if (response.statusCode !== 200) {
            response.destroy()
            disconnected()
            return
          }
          let buffer = ''
          response.setEncoding('utf8')
          this.lastByteAt = Date.now()
          response.on('data', (chunk: string) => {
            if (this.request !== request) return
            this.lastByteAt = Date.now()
            const parsed = consumeSseChunk(buffer, chunk)
            buffer = parsed.buffer
            for (const frame of parsed.frames) this.handleFrame(frame)
          })
          // 首次连接和断线恢复时补取快照，覆盖订阅尚未建立时错过的变化。
          if (this.request === request) {
            this.send({ type: 'connected' })
            try {
              this.record.connected()
            } catch (error) {
              console.warn('开发记录重连失败', error)
            }
          }
        },
      )
      request.on('error', disconnected)
      this.request = request
      this.startWatchdog(request, disconnected)
    } catch {
      this.request = null
      this.scheduleRetry()
    }
  }

  /**
   * 半死的 SSE 连接收不到任何字节，也不会触发 close/error，
   * 没有看门狗时界面会一直显示旧状态直到重开应用。
   */
  private startWatchdog(request: ClientRequest, disconnected: () => void): void {
    this.clearWatchdog()
    const timer = setInterval(() => {
      if (this.request !== request) {
        this.clearWatchdog()
        return
      }
      if (Date.now() - this.lastByteAt < SSE_IDLE_TIMEOUT_MS) return
      this.clearWatchdog()
      // destroy 会走 close/error，交给同一套重连逻辑。
      try {
        request.destroy()
      } catch {
        // 已经销毁时直接按断开处理。
      }
      disconnected()
    }, SSE_WATCHDOG_INTERVAL_MS)
    if (typeof timer.unref === 'function') timer.unref()
    this.watchdog = timer
  }

  private clearWatchdog(): void {
    if (!this.watchdog) return
    clearInterval(this.watchdog)
    this.watchdog = null
  }

  private handleFrame(frame: string): void {
    const data = sseFrameData(frame)
    if (!data) return
    try {
      const payload = JSON.parse(data) as {
        type?: unknown; sessionId?: unknown; root?: unknown; subagent?: unknown; running?: unknown
      }
      if (!payload || typeof payload.type !== 'string') return
      // 开发记录广播带 root/subagent 才能把普通项目会话自动挂到主线；
      // 只传 sessionId 会让自动建档永远失效。
      if (payload.type === 'development-record') this.record.event(payload)
      // 用户中止回合时 DSH 可能只发运行状态、不发 turn/end；用空闲广播兜底收尾。
      if (payload.type === 'session' && payload.running === false && typeof payload.sessionId === 'string') {
        this.record.idle(payload.sessionId)
        // 同一个空闲广播用于收尾预览：工具打开预览时把 sessionId 登记在实例上，
        // 回合结束/用户中止后自动关闭，避免验证完的弹窗一直留在界面上。
        try {
          this.onSessionIdle?.(payload.sessionId)
        } catch (error) {
          console.warn('预览会话收尾失败', error)
        }
      }
      if (['server', 'state', 'logs', 'jobs', 'edit'].includes(payload.type)) {
        this.send(payload)
      }
    } catch {
      // 注释帧/心跳不是 JSON，直接忽略。
    }
  }

  private send(payload: { type?: unknown }): void {
    for (const sender of this.senders.keys()) {
      if (sender.isDestroyed()) this.remove(sender)
      else sender.send('devwb:event', payload)
    }
  }

  private scheduleRetry(): void {
    if (this.retry || this.senders.size === 0) return
    this.retry = setTimeout(() => {
      this.retry = null
      this.connect()
    }, 1200)
    if (typeof this.retry.unref === 'function') this.retry.unref()
  }

  private stop(): void {
    this.clearWatchdog()
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    const request = this.request
    this.request = null
    if (request) {
      try {
        request.destroy()
      } catch {
        // 已经断开的连接不用再报错。
      }
    }
  }
}

interface RequestInput {
  path?: unknown
  root?: unknown
  method?: unknown
  body?: unknown
  searchId?: unknown
}

function hostError(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const message = (data as { error?: unknown }).error
    if (typeof message === 'string' && message.trim()) return message
  }
  return `工作台返回 HTTP ${status}`
}

/**
 * 只有壳自己知道 DSH 的端口，所以浏览器侧不直接访问 3180：
 * 主进程按“固定前缀 + 仅本机端口”代理，避免渲染层拿到 token 或去连任意地址。
 */
let disposeTreeWatcher: (() => void) | null = null

export function disposeDevWorkbenchIpc(): void {
  disposeTreeWatcher?.()
  disposeTreeWatcher = null
}

export function registerDevWorkbenchIpc(
  getPort: () => number | null,
  getWindow: () => BrowserWindow | null,
  onSessionIdle?: (sessionId: string) => void,
): void {
  const record = registerDevelopmentRecord(join(app.getPath('userData'), 'development-record.sqlite'), getPort, getWindow)
  const events = new WorkbenchEventStream(getPort, record, onSessionIdle)
  const assertSender = (sender: Electron.WebContents): void => assertMainWindowSender(sender, getWindow)
  // 文件树实时刷新：每个渲染层只能监听自己当前打开的根目录，
  // 所以按 sender 记录根目录，只有最后一个订阅者离开才停掉监听。
  const treeWatcher = new WorkbenchTreeWatcher()
  const treeRoots = new Map<WebContents, string>()
  disposeTreeWatcher = () => {
    treeRoots.clear()
    treeWatcher.dispose()
    record.close()
  }

  ipcMain.on('devwb:tree-watch', (event, input: unknown) => {
    if (!isMainWindowSender(event.sender, getWindow)) return
    const root = (input as { root?: unknown } | null)?.root
    if (typeof root === 'string' && root) {
      treeRoots.set(event.sender, root)
      treeWatcher.add(event.sender)
      treeWatcher.watch(root)
    } else {
      treeRoots.delete(event.sender)
      treeWatcher.remove(event.sender)
      // 还剩别人订阅时换回他的根目录，避免窗口重载后树失去监听。
      const remaining = [...treeRoots.values()].pop() ?? null
      treeWatcher.watch(remaining)
    }
  })

  ipcMain.handle('devwb:events:subscribe', (event) => {
    assertSender(event.sender)
    events.add(event.sender)
    return null
  })

  ipcMain.handle('devwb:events:unsubscribe', (event) => {
    assertSender(event.sender)
    events.remove(event.sender)
    return null
  })

  const searches = new Map<string, AbortController>()
  ipcMain.on('devwb:cancel-search', (event, searchId: unknown) => {
    if (!isMainWindowSender(event.sender, getWindow)) return
    if (typeof searchId === 'string') searches.get(`${event.sender.id}:${searchId}`)?.abort()
  })

  ipcMain.handle('devwb:request', async (event, input: unknown) => {
    assertSender(event.sender)
    const request = (input ?? {}) as RequestInput
    const route = typeof request.path === 'string' ? request.path : ''
    // 路由校验集中在纯函数里，测试覆盖误杀与双重编码穿越。
    if (!isSafeHostRoute(route)) {
      throw new Error('无效的工作台接口')
    }
    const port = getPort()
    if (!port) throw new Error('DSH 还没启动')

    const method = request.method === 'POST' ? 'POST' : 'GET'
    const searchKey = method === 'GET' && route.startsWith('/search?') &&
      typeof request.searchId === 'string' && request.searchId.length <= 64
      ? `${event.sender.id}:${request.searchId}` : null
    const controller = searchKey ? new AbortController() : null
    const timeout = AbortSignal.timeout(120000)
    const init: RequestInit = { method, signal: controller ? AbortSignal.any([timeout, controller.signal]) : timeout }
    if (method === 'POST') {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(request.body ?? {})
    }

    const url = `http://127.0.0.1:${port}${PREFIX}${route}`
    const closeSearch = (): void => controller?.abort()
    if (searchKey && controller) {
      searches.get(searchKey)?.abort()
      searches.set(searchKey, controller)
      event.sender.once('destroyed', closeSearch)
    }
    const response = await requestWorkbench(url, init, method === 'GET' && !controller).finally(() => {
      if (!searchKey || !controller) return
      if (searches.get(searchKey) === controller) searches.delete(searchKey)
      event.sender.removeListener('destroyed', closeSearch)
    })
    const text = response.text
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      throw new Error(`工作台返回了非 JSON（HTTP ${response.status}）`)
    }
    if (!response.ok) throw new Error(hostError(data, response.status))
    if (data && typeof data === 'object' && (data as { ok?: boolean }).ok === false) {
      throw new Error(hostError(data, response.status))
    }
    return data
  })

  ipcMain.handle('devwb:openPath', async (event, input: unknown) => {
    assertSender(event.sender)
    const request = (input ?? {}) as RequestInput
    const path = await resolveOpenTarget(request.path, request.root)
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
    return null
  })

  // 「打开目录」以前复用 openPath，目录会被「只能打开文件」拦掉；这里单独走目录校验。
  ipcMain.handle('devwb:openFolder', async (event, input: unknown) => {
    assertSender(event.sender)
    const request = (input ?? {}) as RequestInput
    const path = await resolveFolderTarget(request.path, request.root)
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
    return null
  })

  ipcMain.handle('devwb:projectIcon', async (event, input: unknown) => {
    assertSender(event.sender)
    const path = (input as { path?: unknown } | null)?.path
    if (typeof path !== 'string' || !path) return null
    return projectIcon(path)
  })

  ipcMain.handle('devwb:pickFolder', async (event) => {
    assertSender(event.sender)
    const window = getWindow()
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
}
