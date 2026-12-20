import { get as httpGet, type ClientRequest } from 'node:http'
import type { DesignSignal } from '../../shared/design'
import type { VideoSignal } from '../../shared/video'
import { consumeSseChunk, sseFrameData } from '../../shared/sse'

/**
 * DSH 会在 turn 结束和会话回到空闲时各广播一次 running=false。
 * 这里按 session 记住上一次状态，只在「true -> false」或「首次就是 false」时
 * 返回 true，避免同一轮完成响两次。
 */
export class TurnEndGate {
  private readonly running = new Map<string, boolean>()

  accept(sessionId: string, running: boolean): boolean {
    const key = sessionId || ''
    const previous = this.running.get(key)
    this.running.set(key, running)
    return running === false && previous !== false
  }
}

/**
 * DSH 的一轮结束由 dsh-dev-workbench 的 SSE 广播出来（type=session, running=false）。
 *
 * 这里放在主进程而不是渲染层订阅：
 * - 窗口最小化/失焦时渲染层可能被节流；
 * - 提示音本来就要由主进程播，少一次 IPC；
 * - 引擎重启换了端口，这个监听会自动重连。
 */
export class TaskNotificationWatcher {
  private readonly getPort: () => number | null
  private readonly onTurnEnd: (sessionId: string, cwd?: string) => void
  private readonly onDesign: ((signal: DesignSignal) => void) | null
  private readonly onVideo: ((signal: VideoSignal) => void) | null
  private timer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private request: ClientRequest | null = null
  private port: number | null = null
  private stopped = false
  private readonly turnEndGate = new TurnEndGate()

  constructor(
    getPort: () => number | null,
    onTurnEnd: (sessionId: string, cwd?: string) => void,
    onDesign?: (signal: DesignSignal) => void,
    onVideo?: (signal: VideoSignal) => void,
    private readonly onMemoryInjection?: (event: unknown) => void,
  ) {
    this.getPort = getPort
    this.onTurnEnd = onTurnEnd
    this.onDesign = onDesign ?? null
    this.onVideo = onVideo ?? null
  }

  start(): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => this.sync(), 1500)
    if (typeof this.timer.unref === 'function') this.timer.unref()
    this.sync()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.close()
    this.port = null
  }

  private sync(): void {
    if (this.stopped) return
    const port = this.getPort()
    if (!port) {
      this.close()
      this.port = null
      return
    }
    if (this.port !== port) {
      // 引擎重启可能换端口，旧连接不能继续用。
      this.close()
      this.port = port
    }
    if (!this.request) this.connect(port)
  }

  private connect(port: number): void {
    if (this.stopped) return
    try {
      const request = httpGet(
        {
          host: '127.0.0.1',
          port,
          path: '/dsh-dev-workbench/events',
          headers: { accept: 'text/event-stream' },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume()
            this.request = null
            this.scheduleReconnect(port)
            return
          }
          let buffer = ''
          response.setEncoding('utf8')
          response.on('data', (chunk: string) => {
            const parsed = consumeSseChunk(buffer, chunk)
            buffer = parsed.buffer
            for (const frame of parsed.frames) this.handleFrame(frame)
          })
          response.on('end', () => {
            this.request = null
            this.scheduleReconnect(port)
          })
          response.on('error', () => {
            this.request = null
            this.scheduleReconnect(port)
          })
        },
      )
      request.on('error', () => {
        this.request = null
        this.scheduleReconnect(port)
      })
      this.request = request
    } catch {
      this.request = null
      this.scheduleReconnect(port)
    }
  }

  private handleFrame(frame: string): void {
    const data = sseFrameData(frame)
    if (!data) return
    try {
      const payload = JSON.parse(data) as { type?: unknown; running?: unknown; sessionId?: unknown; cwd?: unknown }
      if (payload.type === 'memory-injection') {
        this.onMemoryInjection?.(payload)
        return
      }
      // 设计信号和 turn 结束共用同一条 SSE；先分流，避免把 design 帧当会话状态。
      if (payload.type === 'design') {
        const root = (payload as { root?: unknown }).root
        if (this.onDesign && typeof root === 'string' && root) {
          this.onDesign(payload as unknown as DesignSignal)
        }
        return
      }
      // 视频工作台信号共用同一条 SSE：只负责切 tab，数据仍走 IPC。
      if (payload.type === 'video') {
        const root = (payload as { root?: unknown }).root
        if (this.onVideo && typeof root === 'string' && root) {
          this.onVideo(payload as unknown as VideoSignal)
        }
        return
      }
      if (payload.type !== 'session' || typeof payload.running !== 'boolean') return
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
      if (!this.turnEndGate.accept(sessionId, payload.running)) return
      this.onTurnEnd(sessionId, typeof payload.cwd === 'string' ? payload.cwd : undefined)
    } catch {
      // 非 JSON 的注释帧/心跳直接忽略。
    }
  }

  private scheduleReconnect(port: number): void {
    if (this.stopped || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.stopped && this.port === port) this.connect(port)
    }, 1200)
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref()
  }

  private close(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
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
