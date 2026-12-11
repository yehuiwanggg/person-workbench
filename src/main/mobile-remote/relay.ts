import type { MobileRemoteStore } from './store'

/** 同时挂几条长轮询：一条连接挂了，其余请求不用等下一次轮询。 */
const POLL_LANES = 4
/** 每次长轮询最多挂 25 秒，控制面侧最多等 30 秒。 */
const POLL_WAIT_MS = 25_000
/** 转发给本机网关的超时；网关的 SSE 长连接也走这里，不能设太短。 */
const FORWARD_TIMEOUT_MS = 25_000
/** 网络抖动后的重试间隔，避免断网时疯狂重连。 */
const RETRY_DELAY_MS = 2_000
/** 工作台密钥失效时退避更久：继续猛敲只会刷满控制面日志。 */
const AUTH_FAILURE_DELAY_MS = 30_000

interface Credentials {
  serverUrl: string
  workbenchId: string
  secret: string
}

interface RelayRequest {
  id: string
  method: string
  path: string
  headers: Record<string, string>
  body: string | null
}

/**
 * 桌面端中继代理：主动长轮询控制面，取到手机请求后转发给本机网关，再把响应回传。
 *
 * 之所以不做 SSH 隧道/端口映射，是因为用户不该理解这些：登录并配对后，
 * 中继代理按工作台身份自己连控制面，手机所有网关请求都由控制面转进来。
 * 中继只搬字节，设备令牌仍由本机网关校验；控制面看不到设备的私钥。
 */
export class WorkbenchRelayAgent {
  private credentials: Credentials | null = null
  private controller: AbortController | null = null
  private generation = 0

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
    for (let lane = 0; lane < POLL_LANES; lane += 1) {
      void this.pollLoop(credentials, controller.signal, generation)
    }
  }

  private async pollLoop(credentials: Credentials, signal: AbortSignal, generation: number): Promise<void> {
    while (!signal.aborted && this.generation === generation) {
      try {
        const requests = await this.poll(credentials, signal)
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
        headers: { ...request.headers, 'x-pw-proxy': 'relay' },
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
          JSON.stringify({ error: { code: 'relay_forward_failed', message: '本机网关没有响应' } }),
        ).toString('base64'),
      }
    }
    try {
      await fetch(`${credentials.serverUrl}/cp/v1/relay/result`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...this.authHeaders(credentials),
        },
        body: JSON.stringify({ id: request.id, ...result }),
      })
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