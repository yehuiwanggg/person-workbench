/** 视频 Provider 共用的 HTTP 小工具：超时、取消、错误脱敏、下载。 */

export class ProviderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderError'
  }
}

export function trimBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '')
}

export function joinUrl(baseUrl: string, path: string): string {
  const base = trimBaseUrl(baseUrl)
  const suffix = path.startsWith('/') ? path : `/${path}`
  return `${base}${suffix}`
}

/** 把 AbortSignal（任务取消）和单次请求超时合成一个 signal，任一触发都能中止 fetch。 */
export function requestSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs)
  // 请求成功时没人会 abort，这个定时器会一直活到超时为止：unref 掉，别让它拖住
  // 事件循环（在 Electron 主进程里是白占一个定时器，在测试里会让进程 5 分钟不退出）。
  timeout.unref?.()
  const onAbort = (): void => controller.abort(parent?.reason ?? new Error('已取消'))
  if (parent) {
    if (parent.aborted) onAbort()
    else parent.addEventListener('abort', onAbort, { once: true })
  }
  controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
  return controller.signal
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export { wait }

/** 轮询时统一处理取消；调用方只在没有取消时继续循环。 */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('已取消')
}

/**
 * 解析 JSON 响应；错误信息只包含 HTTP 状态和截断后的 message/code，
 * 不把请求头或完整响应体写进日志。
 */
export async function readJsonResponse<T>(
  response: Response,
  label: string,
): Promise<T> {
  const text = await response.text()
  let data: unknown = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!response.ok) {
    const record = data && typeof data === 'object' ? data as Record<string, unknown> : null
    const detail = typeof record?.message === 'string'
      ? record.message
      : typeof record?.error === 'string'
        ? record.error
        : typeof record?.msg === 'string'
          ? record.msg
          : ''
    throw new ProviderError(`${label} HTTP ${response.status}${detail ? `：${detail.slice(0, 180)}` : ''}`)
  }
  if (data === null) throw new ProviderError(`${label} 返回的不是合法 JSON`)
  return data as T
}

export async function downloadBuffer(
  url: string,
  signal: AbortSignal | undefined,
  timeoutMs = 120_000,
): Promise<{ bytes: Buffer; contentType: string }> {
  const response = await fetch(url, { signal: requestSignal(signal, timeoutMs) })
  if (!response.ok) throw new ProviderError(`下载素材失败 HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length) throw new ProviderError('下载到的素材为空')
  return { bytes, contentType: response.headers.get('content-type') || '' }
}
