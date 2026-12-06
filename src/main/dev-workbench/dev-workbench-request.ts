import { request as httpRequest } from 'node:http'

/**
 * 主进程 → DSH 宿主的工作台请求。
 *
 * 为什么不直接用 fetch：DSH 宿主（Hono + @hono/node-server）会把 keep-alive 连接上的
 * 下一个请求判成“已关闭”并直接 reset。同一个连接上交替请求 /tree 和 /state，
 * 每隔一个就是 ECONNRESET——在窗口里表现为「第一次刷新树正常，再刷新一次就 fetch failed」。
 * 所以这里每个请求都用独立连接（agent: false），并在失败时对幂等 GET 退避重试。
 *
 * 单独成文件是因为它不依赖 electron，测试可以直接起一个本地服务验证。
 */
const WORKBENCH_HOST = '127.0.0.1'

/** 幂等 GET 的重试间隔：DSH 重启/换端口的瞬间仍可能 reset。 */
const GET_RETRY_DELAYS = [150, 450]

/** 单个请求的超时（与界面上的长任务对齐）。 */
const REQUEST_TIMEOUT = 120000

export interface WorkbenchResponse {
  status: number
  ok: boolean
  text: string
}

export function isTransientNetworkError(error: unknown): boolean {
  // 调用方传进来的 signal 被 abort 时会变成 AbortError，这是超时/取消，不是网络抖动。
  if ((error as { name?: string } | null)?.name === 'AbortError') return false
  const cause = (error as { cause?: { code?: string } } | null)?.cause
  const code = cause?.code ?? (error as { code?: string } | null)?.code ?? ''
  return ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED'].includes(code)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 发一次请求：连接用完即关，不参与任何连接池。 */
function sendOnce(url: string, init: RequestInit, signal: AbortSignal): Promise<WorkbenchResponse> {
  const target = new URL(url)
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: WORKBENCH_HOST,
        port: Number(target.port || 80),
        path: `${target.pathname}${target.search}`,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
        agent: false,
        timeout: REQUEST_TIMEOUT,
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          signal.removeEventListener('abort', onAbort)
          const status = response.statusCode ?? 0
          resolve({ status, ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString('utf8') })
        })
        response.on('error', (error: Error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        })
      },
    )
    const onAbort = (): void => {
      request.destroy(signal.reason instanceof Error ? signal.reason : new Error('请求已取消'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    request.on('error', (error: Error) => {
      signal.removeEventListener('abort', onAbort)
      reject(error)
    })
    request.end(init.body ?? undefined)
  })
}

/**
 * 发请求；retryable（幂等 GET）遇到瞬时网络错误会退避重试，
 * POST 不重试——提交、启动服务之类的请求重复执行是有副作用的。
 */
export async function requestWorkbench(
  url: string,
  init: RequestInit,
  retryable: boolean,
): Promise<WorkbenchResponse> {
  const signal = init.signal ?? new AbortController().signal
  let attempt = 0
  for (;;) {
    signal.throwIfAborted()
    try {
      return await sendOnce(url, init, signal)
    } catch (error) {
      const canRetry =
        retryable && attempt < GET_RETRY_DELAYS.length && !signal.aborted && isTransientNetworkError(error)
      if (!canRetry) throw error
      await sleep(GET_RETRY_DELAYS[attempt])
      attempt += 1
    }
  }
}
