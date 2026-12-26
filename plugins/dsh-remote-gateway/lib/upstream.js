// 网关到本地桥的 HTTP 客户端。所有调用都带 control.json 里的 Bearer token；
// 这个 token 只在本机进程之间流动，永远不回给手机或浏览器。
import { GatewayError } from './errors.js'

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const MAX_BODY_BYTES = 1024 * 1024

function joinUrl(port, pathname) {
  return `http://127.0.0.1:${port}/remote-bridge${pathname}`
}

async function readError(response) {
  try {
    const body = await response.json()
    return {
      code: typeof body?.error?.code === 'string' ? body.error.code : 'upstream_error',
      message: typeof body?.error?.message === 'string' ? body.error.message : `本地桥返回 HTTP ${response.status}`,
    }
  } catch {
    return { code: 'upstream_error', message: `本地桥返回 HTTP ${response.status}` }
  }
}

export class BridgeUpstream {
  constructor(reader, options = {}) {
    this.reader = reader
    this.timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 10_000
  }

  async #request(pathname, init = {}, timeoutMs = this.timeoutMs) {
    const control = this.reader.read()
    const controller = new AbortController()
    // 用 AbortSignal.any 而不是监听器：请求返回后 SSE 的响应体仍在流式读取，
    // 调用方断开时信号必须继续传到 fetch，否则上游连接会一直挂到桥退出。
    const signal = init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error('upstream_timeout')), timeoutMs) : null
    try {
      const response = await fetch(joinUrl(control.port, pathname), {
        ...init,
        signal,
        headers: {
          Authorization: `Bearer ${control.token}`,
          ...(init.headers ?? {}),
        },
      })
      if (!response.ok) {
        const error = await readError(response)
        throw new GatewayError(response.status, error.code, error.message)
      }
      return response
    } catch (error) {
      if (error instanceof GatewayError) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (controller.signal.aborted && controller.signal.reason instanceof Error) {
        const reason = controller.signal.reason.message
        if (reason === 'upstream_timeout') throw new GatewayError(504, 'bridge_timeout', '本地桥响应超时')
      }
      throw new GatewayError(502, 'bridge_unreachable', `连接本地桥失败：${message}`)
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  async #json(pathname, init = {}, timeoutMs = this.timeoutMs) {
    const response = await this.#request(pathname, init, timeoutMs)
    return response.json()
  }

  health() {
    return this.#json('/health')
  }

  listSessions() {
    // 桥会给最多 40 条会话串行补「最后回复时间」，首屏可能超过默认 10 秒；
    // 这里单独放宽，避免引擎刚启动时列表必 504。
    return this.#json('/sessions', {}, 60_000)
  }

  createSession(options = {}) {
    return this.#json('/sessions', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(options),
    })
  }

  archiveSession(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
  }

  renameSession(sessionId, title) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/rename`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ title }),
    })
  }

  uploadAttachment(sessionId, file = {}) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/attachments`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ name: file.name, data: file.data, mediaType: file.mediaType }),
    }, 120_000)
  }

  getSessionState(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/state`)
  }

  getSessionTasks(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/tasks`)
  }

  getSessionImage(sessionId, attachmentId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(attachmentId)}`, {}, 60_000)
  }

  getSessionChanges(sessionId, seq) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/changes/${seq}`)
  }

  getSessionChangesDiff(sessionId, seq, index) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/changes/${seq}/diff/${index}`)
  }

  getSessionSubagents(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/subagents`)
  }

  promptSubagent(parentSessionId, childSessionId, body = {}) {
    return this.#json(
      `/sessions/${encodeURIComponent(parentSessionId)}/subagents/${encodeURIComponent(childSessionId)}/prompt`,
      { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) },
    )
  }

  interruptSubagent(parentSessionId, childSessionId) {
    return this.#json(
      `/sessions/${encodeURIComponent(parentSessionId)}/subagents/${encodeURIComponent(childSessionId)}/interrupt`,
      { method: 'POST' },
    )
  }

  getSessionTodos(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/todos`)
  }

  getSessionGoal(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/goal`)
  }

  listSessionCommands(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/commands`)
  }

  executeSessionCommand(sessionId, line) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/commands`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ line }),
    })
  }

  updateQueue(sessionId, itemId, body = {}) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(itemId)}`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    })
  }

  readTimeline(sessionId, options = {}) {
    const query = new URLSearchParams()
    if (Number.isSafeInteger(options.maxMessages)) query.set('maxMessages', String(options.maxMessages))
    if (Number.isSafeInteger(options.beforeSeq)) query.set('beforeSeq', String(options.beforeSeq))
    if (Number.isSafeInteger(options.throughSeq)) query.set('throughSeq', String(options.throughSeq))
    if (typeof options.parentSessionId === 'string' && options.parentSessionId !== '') query.set('parent', options.parentSessionId)
    if (typeof options.mode === 'string' && options.mode !== '') query.set('mode', options.mode)
    const suffix = query.size > 0 ? `?${query}` : ''
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/timeline${suffix}`)
  }

  promptSession(sessionId, options = {}) {
    const requestId = typeof options.requestId === 'string' ? options.requestId : ''
    const headers = { ...JSON_HEADERS }
    if (requestId !== '') headers['Idempotency-Key'] = requestId
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: options.content, mode: options.mode, requestId }),
    }, 35_000)
  }

  cancelSession(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/cancel`, { method: 'POST' })
  }

  stopSession(sessionId) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST' })
  }

  modelCatalog() {
    return this.#json('/models')
  }

  permissionCatalog() {
    return this.#json('/permission-presets')
  }

  setSessionPermission(sessionId, preset) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/permission`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ preset }),
    })
  }

  selectSessionModel(sessionId, selection = {}) {
    return this.#json(`/sessions/${encodeURIComponent(sessionId)}/model`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(selection),
    })
  }

  listAttentions() {
    return this.#json('/attentions')
  }

  answerAttention(attentionId, answers) {
    return this.#json(`/attentions/${encodeURIComponent(attentionId)}/answer`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ answers }),
    })
  }

  decideAttention(attentionId, decision) {
    return this.#json(`/attentions/${encodeURIComponent(attentionId)}/decide`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ decision }),
    })
  }

  listQuestions() {
    return this.#json('/questions')
  }

  answerQuestion(callId, answers) {
    return this.#json(`/questions/${encodeURIComponent(callId)}/answer`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ answers }),
    })
  }

  setMode(mode) {
    return this.#json('/mode', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ mode }),
    })
  }

  getWorkbenchState() {
    return this.#json('/workbench/state', {}, 60_000)
  }

  workbenchAction(body = {}) {
    return this.#json('/workbench/action', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ action: body.action, id: body.id }),
    }, 120_000)
  }

  getWorkbenchLogs(query = {}) {
    const params = new URLSearchParams()
    if (typeof query.id === 'string' && query.id !== '') params.set('id', query.id)
    if (typeof query.from === 'string' && query.from !== '') params.set('from', query.from)
    if (typeof query.generation === 'string' && query.generation !== '') params.set('generation', query.generation)
    if (typeof query.cursor === 'string' && query.cursor !== '') params.set('cursor', query.cursor)
    const suffix = params.size > 0 ? `?${params}` : ''
    return this.#json(`/workbench/logs${suffix}`)
  }

  listSchedules() {
    return this.#json('/schedules')
  }

  createSchedule(body = {}) {
    return this.#json('/schedules', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
  }

  updateSchedule(id, body = {}) {
    return this.#json(`/schedules/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    })
  }

  deleteSchedule(id) {
    return this.#json(`/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  transcribeSpeech(body = {}) {
    return this.#json('/speech/transcribe', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    }, 130_000)
  }

  async *followSession(sessionId, options = {}) {
    const query = new URLSearchParams()
    if (Number.isSafeInteger(options.maxMessages)) query.set('maxMessages', String(options.maxMessages))
    if (options.activate === false) query.set('activate', '0')
    if (typeof options.parentSessionId === 'string' && options.parentSessionId !== '') query.set('parent', options.parentSessionId)
    if (typeof options.mode === 'string' && options.mode !== '') query.set('mode', options.mode)
    const suffix = query.size > 0 ? `?${query}` : ''
    const response = await this.#request(
      `/sessions/${encodeURIComponent(sessionId)}/follow${suffix}`,
      { headers: { Accept: 'text/event-stream' }, signal: options.signal },
      0,
    )
    if (response.body === null) throw new GatewayError(502, 'bridge_unreachable', '本地桥没有返回流')
    yield* parseSse(response.body)
  }

  async readBody(request, limit = MAX_BODY_BYTES) {
    let size = 0
    const chunks = []
    for await (const chunk of request) {
      size += chunk.length
      if (size > limit) throw new GatewayError(413, 'payload_too_large', `请求体超过 ${Math.floor(limit / 1024 / 1024)} MB`)
      chunks.push(chunk)
    }
    if (size === 0) return null
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new GatewayError(400, 'invalid_json', '请求体不是合法 JSON')
    }
  }
}

async function* parseSse(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  let event = 'message'
  let data = []
  const emit = () => {
    if (data.length === 0) return null
    const frame = { event, data: data.join('\n') }
    event = 'message'
    data = []
    return frame
  }
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      let line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line === '') {
        const frame = emit()
        if (frame !== null) yield frame
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).trimStart())
      }
      index = buffer.indexOf('\n')
    }
  }
  buffer += decoder.decode()
  if (buffer !== '') {
    const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  const last = emit()
  if (last !== null) yield last
}
