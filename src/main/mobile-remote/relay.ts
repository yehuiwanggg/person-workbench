import { connectRelay } from './socket-relay'
import { createConnection } from 'node:net'
import type { MobileRemoteStore } from './store'

/** 同时挂几条长轮询：一条连接挂了，其余请求不用等下一次轮询。 */
const POLL_LANES = 4
/** 每次长轮询最多挂 25 秒，控制面侧最多等 30 秒。 */
const POLL_WAIT_MS = 25_000
/** 转发给本机网关的超时；旧版 HTTP 轮询只承载普通请求。 */
const FORWARD_TIMEOUT_MS = 25_000
/** 探测本机网关是否在监听；工作台刚启动时网关可能还在起，靠重试兜住。 */
const GATEWAY_PROBE_TIMEOUT_MS = 1_200
/** 网络抖动后的重试间隔，避免断网时疯狂重连。 */
const RETRY_DELAY_MS = 2_000
/** 工作台密钥失效时退避更久：继续猛敲只会刷满控制面日志。 */
const AUTH_FAILURE_DELAY_MS = 30_000

export interface Credentials {
  serverUrl: string
  workbenchId: string
  secret: string
}

export interface RelayRequest {
  id: string
  method: string
  path: string
  headers: Record<string, string>
  body: string | null
}

/**
 * 桌面端中继代理：优先使用 WebSocket，断线降级长轮询，取到手机请求后转发给本机网关，再把响应回传。
 *
 * 之所以不做 SSH 隧道/端口映射，是因为用户不该理解这些：登录并配对后，
 * 中继代理按工作台身份自己连控制面，手机所有网关请求都由控制面转进来。
 * 中继只搬字节，设备令牌仍由本机网关校验；控制面看不到设备的私钥。
 */
export class WorkbenchRelayAgent {
  private credentials: Credentials | null = null
  private controller: AbortController | null = null
  private generation = 0
  /** null 表示还没探测过；避免网关没起来时每轮都打一条日志。 */
  private gatewayDown: boolean | null = null

  constructor(
    private readonly store: MobileRemoteStore,
    private readonly gatewayPort: () => number,
    private readonly logger: (message: string) => void = () => {},
  ) {}

  get isRunning(): boolean {
    return this.credentials !== null
  }

  /**
   * 按当前登录态启停中继。登录/注册/退出都会走到这里：
   * 工作台和令牌都在才启动；换账号或解绑则整体停掉重启。
   */
  sync(): void {
    const snapshot = this.store.snapshot()
    const next: Credentials | null =
      snapshot.workbench && snapshot.tokens
        ? {
            serverUrl: snapshot.serverUrl,
            workbenchId: snapshot.workbench.id,
            secret: snapshot.workbench.secret,
          }
        : null
    if (
      this.credentials &&
      next &&
      this.credentials.serverUrl === next.serverUrl &&
      this.credentials.secret === next.secret &&
      this.credentials.workbenchId === next.workbenchId
    ) {
      return
    }
    this.stop()
    if (next) this.start(next)
  }

  stop(): void {
    if (!this.credentials && !this.controller) return
    // 递增 generation 让还在 await 中的轮询循环在返回时直接退出，不复活旧账号。
    this.generation += 1
    this.controller?.abort()
    this.controller = null
    this.credentials = null
  }

  private start(credentials: Credentials): void {
    this.credentials = credentials
    const controller = new AbortController()
    this.controller = controller
    const generation = ++this.generation
    this.logger(`中继已启动: ${credentials.workbenchId}`)
    void this.connectLoop(credentials, controller.signal, generation)
  }

  private async connectLoop(credentials: Credentials, signal: AbortSignal, generation: number): Promise<void> {
    let retryMs = 1000
    let fallback: AbortController | undefined
    const stopPolling = () => fallback?.abort()
    signal.addEventListener('abort', stopPolling, { once: true })
    while (!signal.aborted && generation === this.generation) {
      if (!(await this.probeGateway(signal))) {
        this.noteGatewayState(false)
        await delay(RETRY_DELAY_MS, signal)
        continue
      }
      this.noteGatewayState(true)
      try {
        await connectRelay(credentials, this.gatewayPort(), signal, () => {
          stopPolling()
          fallback = undefined
          this.logger('WebSocket 中继已连接')
          retryMs = 1000
        })
      } catch {
        // 地址错误或握手失败时继续使用旧版 HTTP 中继。
      }
      if (signal.aborted || generation !== this.generation) break
      if (!fallback) {
        this.logger('WebSocket 中继不可用，启用长轮询并重试连接')
        fallback = new AbortController()
        for (let lane = 0; lane < POLL_LANES; lane += 1) {
          void this.pollLoop(credentials, fallback.signal, generation)
        }
      }
      await delay(retryMs, signal)
      retryMs = Math.min(retryMs * 2, 30_000)
    }
    stopPolling()
    signal.removeEventListener('abort', stopPolling)
  }

  private async pollLoop(credentials: Credentials, signal: AbortSignal, generation: number): Promise<void> {
    while (!signal.aborted && this.generation === generation) {
      try {
        // 网关没起来时继续长轮询没有意义：手机请求只会转发失败。
        // 先停在这里，让控制面判定工作台离线，App 拿到的是“工作台不在线”，而不是含糊的“没有响应”。
        if (!(await this.probeGateway(signal))) {
          this.noteGatewayState(false)
          await delay(RETRY_DELAY_MS, signal)
          continue
        }
        this.noteGatewayState(true)
        const requests = await this.poll(credentials, signal)
        // 升级为 WebSocket 时仍要处理已取出的请求，只有退出或换账号才作废。
        if (this.generation !== generation) return
        // 一条长轮询可能带回多条请求，逐个转发；失败的请求也要回传结果，不能让手机等到超时。
        await Promise.all(requests.map((request) => this.forward(credentials, request)))
        if (requests.length === 0) {
          // 空轮询是正常的：说明这段时间没有手机请求，立刻挂下一条。
          continue
        }
      } catch (error) {
        if (signal.aborted) return
        const unauthorized = error instanceof RelayHttpError && (error.status === 401 || error.status === 403)
        this.logger(
          unauthorized
            ? '中继鉴权失败：工作台密钥可能已失效，30 秒后重试'
            : `中继轮询失败，${RETRY_DELAY_MS / 1000} 秒后重试: ${errorText(error)}`,
        )
        await delay(unauthorized ? AUTH_FAILURE_DELAY_MS : RETRY_DELAY_MS, signal)
      }
    }
  }

  /**
   * 只做 TCP 连接探测：网关可能还没绑定控制面，要求它通过鉴权会误判成未就绪。
   * 端口来自 RemoteGatewayService，和工作台设置页显示的一致。
   */
  private probeGateway(signal?: AbortSignal): Promise<boolean> {
    const port = this.gatewayPort()
    if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port })
      let settled = false
      const abort = () => finish(false)
      const finish = (ok: boolean): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', abort)
        socket.destroy()
        resolve(ok)
      }
      socket.setTimeout(GATEWAY_PROBE_TIMEOUT_MS, () => finish(false))
      socket.once('connect', () => finish(true))
      socket.once('error', () => finish(false))
      // 中继停掉时立刻打断探测，避免旧账号的循环还挂在这里。
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  /** 只在状态翻转时记日志；否则每 2 秒一条会把日志刷满。 */
  private noteGatewayState(up: boolean): void {
    if (this.gatewayDown === !up) return
    this.gatewayDown = !up
    this.logger(
      up
        ? '本机网关已就绪，中继恢复'
        : `本机网关未在 127.0.0.1:${this.gatewayPort()} 监听，中继暂停，等待网关启动`,
    )
  }

  private async poll(credentials: Credentials, signal: AbortSignal): Promise<RelayRequest[]> {
    const response = await fetch(`${credentials.serverUrl}/cp/v1/relay/poll`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...this.authHeaders(credentials),
      },
      body: JSON.stringify({ waitMs: POLL_WAIT_MS }),
      signal,
    })
    if (!response.ok) throw new RelayHttpError(response.status)
    const payload = (await response.json()) as { requests?: RelayRequest[] }
    return Array.isArray(payload.requests) ? payload.requests : []
  }

  /**
   * 把中继请求打到本机网关。路径带 /remote-gateway 前缀，和网关插件现有路由一致，
   * 所以这里不需要知道网关内部结构，只做 loopback 端口拼接。
   */
  private async forward(credentials: Credentials, request: RelayRequest): Promise<void> {
    let result: { status: number; headers: Record<string, string>; body: string | null }
    try {
      const response = await fetch(`http://127.0.0.1:${this.gatewayPort()}${request.path}`, {
        method: request.method,
        // 中继请求来自手机而不是本机工具：打标记让网关按远端请求校验设备令牌，
        // 否则本机回环地址在关闭局域网访问时会绕过令牌。
        headers: { ...request.headers, 'x-pw-proxy': 'relay', 'x-pw-workbench-id': credentials.workbenchId },
        body: request.body === null ? undefined : Buffer.from(request.body, 'base64'),
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      })
      const body = Buffer.from(await response.arrayBuffer()).toString('base64')
      result = { status: response.status, headers: collectHeaders(response.headers), body }
    } catch (error) {
      this.logger(`转发网关请求失败 ${request.method} ${request.path}: ${errorText(error)}`)
      result = {
        status: 502,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(
          JSON.stringify({ error: { code: 'relay_forward_failed', message: '桌面端网关没有响应，请确认那台电脑上的工作台正在运行' } }),
        ).toString('base64'),
      }
    }
    try {
      const submit = (payload: typeof result) => fetch(`${credentials.serverUrl}/cp/v1/relay/result`, {
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...this.authHeaders(credentials),
        },
        body: JSON.stringify({ id: request.id, ...payload }),
      })
      let response = await submit(result)
      if (response.status === 413) {
        // 旧版控制面或反向代理仍可能使用较小的上限，回送小错误体让手机立即结束等待。
        response = await submit({
          status: 413,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ error: { code: 'relay_too_large', message: '响应超过中继大小限制' } })).toString('base64'),
        })
      }
      if (!response.ok) throw new RelayHttpError(response.status)
      const ack = await response.json() as { accepted?: boolean }
      if (!ack.accepted) this.logger(`中继请求已过期 ${request.id}`)
    } catch (error) {
      // 回传失败只能让手机侧超时；这里记一行日志即可，不影响轮询继续。
      this.logger(`回传中继结果失败 ${request.id}: ${errorText(error)}`)
    }
  }

  private authHeaders(credentials: Credentials): Record<string, string> {
    return {
      'x-workbench-id': credentials.workbenchId,
      'x-workbench-secret': credentials.secret,
    }
  }
}

class RelayHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}

/** 只挑网关会读的响应头；set-cookie 这类多值头不参与，避免拼接出错。 */
function collectHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  for (const key of ['content-type']) {
    const value = headers.get(key)
    if (value) result[key] = value
  }
  return result
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}