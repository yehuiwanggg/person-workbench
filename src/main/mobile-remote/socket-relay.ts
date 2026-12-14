import WebSocket from 'ws'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Credentials, RelayRequest } from './relay'

type Job = { controller: AbortController; paused: boolean }
type Command = (RelayRequest & { type: 'request' }) | { type: 'cancel' | 'pause' | 'resume'; id: string }

/** 一次连接只服务一个工作台。断线释放所有本地 fetch，由上层决定重连与降级。 */
export function connectRelay(
  credentials: Credentials,
  port: number,
  signal: AbortSignal,
  ready: () => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve()
    const url = new URL(credentials.serverUrl.replace(/\/+$/, '') + '/cp/v1/relay/ws')
    if (!['http:', 'https:'].includes(url.protocol)) return reject(new Error('无效的中继地址'))
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url, {
      headers: { 'x-workbench-id': credentials.workbenchId, 'x-workbench-secret': credentials.secret },
      handshakeTimeout: 8000,
      perMessageDeflate: false,
      maxPayload: 50 * 1024 * 1024,
    })
    const jobs = new Map<string, Job>()
    const stop = () => socket.terminate()
    const watchdog = setTimeout(stop, 45_000)
    signal.addEventListener('abort', stop, { once: true })
    socket.once('open', ready)
    socket.on('ping', () => watchdog.refresh())
    socket.on('error', stop)
    socket.once('close', () => {
      clearTimeout(watchdog)
      signal.removeEventListener('abort', stop)
      for (const job of jobs.values()) job.controller.abort()
      jobs.clear()
      resolve()
    })
    socket.on('message', (raw) => {
      try {
        const frame = JSON.parse(raw.toString()) as Command
        const job = jobs.get(frame.id)
        if (frame.type === 'request') {
          if (job || jobs.size >= 32 || !frame.path.startsWith('/remote-gateway/')) {
            socket.send(JSON.stringify({ type: 'error', id: frame.id }))
            return
          }
          const next = { controller: new AbortController(), paused: false }
          jobs.set(frame.id, next)
          void forward(socket, frame, port, credentials.workbenchId, next).finally(() => jobs.delete(frame.id))
        } else if (job) {
          if (frame.type === 'cancel') job.controller.abort()
          else job.paused = frame.type === 'pause'
        }
      } catch {
        stop()
      }
    })
  })
}

async function forward(socket: WebSocket, request: RelayRequest, port: number, workbenchId: string, job: Job): Promise<void> {
  const { id } = request
  const { signal } = job.controller
  const send = (type: string, data: object = {}) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, id, ...data }))
  }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const cancelRead = () => { void reader?.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancelRead, { once: true })
  const timeout = setTimeout(() => job.controller.abort(), 30_000)
  try {
    const response = await fetch(`http://127.0.0.1:${port}${request.path}`, {
      method: request.method,
      headers: { ...request.headers, 'x-pw-proxy': 'relay', 'x-pw-workbench-id': workbenchId },
      body: request.body === null ? undefined : Buffer.from(request.body, 'base64'),
      redirect: 'error',
      signal,
    })
    const sse = response.headers.get('content-type')?.startsWith('text/event-stream') === true
    // 附件、下载也要走中继：把真实内容类型带过去，不能一律当 JSON。
    const contentType = (response.headers.get('content-type') ?? '').slice(0, 200)
    // SSE 由网关心跳及服务器端的逐请求空闲计时保护，不能套用普通请求总时限。
    if (sse) clearTimeout(timeout)
    send('head', { status: response.status, sse, contentType })
    reader = response.body?.getReader()
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      for (let offset = 0; offset < value.length; offset += 65_536) {
        while (job.paused || socket.bufferedAmount > 512 * 1024) {
          await sleep(15, undefined, { signal })
        }
        if (signal.aborted) return
        send('data', { body: Buffer.from(value.subarray(offset, offset + 65_536)).toString('base64') })
      }
    }
    send(signal.aborted ? 'error' : 'end')
  } catch {
    send('error')
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancelRead)
  }
}
