// 调试用 REST 路由。网关接入后由网关做设备认证和 TLS，这里只允许本机回环，
// 且只暴露最小切片：会话列表、时间线、审批待决项、模式切换。

import {
  isJsonRequest,
  isLocalHost,
  isLoopback,
  readJsonBody,
  sendError,
  sendJson,
} from './http.js'

const PREFIX = '/remote-bridge'

function routeOf(req) {
  const url = new URL(req.url || '/', 'http://localhost')
  if (!url.pathname.startsWith(PREFIX)) return null
  const pathname = url.pathname.slice(PREFIX.length) || '/'
  return { url, pathname }
}

function invalid(res, error) {
  if (error?.code === 'payload_too_large') return sendError(res, 413, error.code, error.message)
  if (error?.code === 'invalid_json') return sendError(res, 400, error.code, error.message)
  if (error?.code === 'bad_query') return sendError(res, 400, error.code, error.message)
  return sendError(res, 500, 'internal_error', error instanceof Error ? error.message : String(error))
}

function attentionError(res, result) {
  if (result.code === 'not_found') return sendError(res, 404, result.code, '待决事项不存在')
  if (result.code === 'settled') return sendError(res, 409, result.code, '待决事项已结算')
  if (result.code === 'not_owner') return sendError(res, 409, result.code, '当前归属方不是这个设备')
  if (result.code === 'bad_decision') return sendError(res, 400, result.code, 'decision 必须是 allow / reject / cancel')
  if (result.code === 'wrong_kind') return sendError(res, 409, result.code, '这条待决事项不是该动作的类型')
  if (result.code === 'bad_owner') return sendError(res, 400, result.code, 'owner 必须是 bridge / phone / desktop')
  return sendError(res, 500, 'internal_error', '未知的待决事项错误')
}

function answerError(res, result) {
  if (result.code === 'not_found') return sendError(res, 404, result.code, '待决事项不存在')
  if (result.code === 'settled') return sendError(res, 409, result.code, '待决事项已结算')
  if (result.code === 'not_owner') return sendError(res, 409, result.code, '当前归属方不是这个设备')
  if (result.code === 'wrong_kind') return sendError(res, 409, result.code, '这条待决事项不是提问')
  if (result.code === 'not_continued') return sendError(res, 409, result.code, result.message || '这条提问不在可补答状态')
  if (result.code === 'answer_failed') return sendError(res, 409, result.code, result.message || 'DSH 拒绝这次补答')
  return sendError(res, 400, result.code || 'invalid_answer', result.message || '答案不合法')
}

function parseSeq(url, name) {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) {
    const error = new Error(`${name} 必须是非负整数`)
    error.code = 'bad_query'
    throw error
  }
  return value
}

export async function handleRequest(req, res, bridge) {
  const route = routeOf(req)
  if (route === null) return sendError(res, 404, 'not_found', '未知路径')
  if (!isLoopback(req)) return sendError(res, 403, 'loopback_only', '这个调试端点只接受本机连接')
  if (!isLocalHost(req)) return sendError(res, 403, 'host_denied', 'Host 不是本机地址')

  const { url, pathname } = route
  const method = req.method || 'GET'

  try {
    if (method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, bridge.health())
    }

    if (method === 'GET' && pathname === '/') {
      return sendJson(res, 200, {
        ok: true,
        plugin: 'dsh-remote-bridge',
        endpoints: [
          '/health',
          '/sessions',
          '/sessions/:id/timeline',
          '/attentions',
          '/attentions/:id/answer',
          '/questions',
          '/questions/:callId/answer',
          '/mode',
        ],
      })
    }

    if (method === 'GET' && pathname === '/sessions') {
      return sendJson(res, 200, { ok: true, items: await bridge.listSessions() })
    }

    if (method === 'POST' && pathname === '/sessions') {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      const session = await bridge.createSession(body ?? {})
      return sendJson(res, 201, { ok: true, session })
    }

    const timeline = pathname.match(/^\/sessions\/([^/]+)\/timeline$/)
    if (method === 'GET' && timeline) {
      const sessionId = decodeURIComponent(timeline[1])
      const page = await bridge.readTimeline(sessionId, {
        maxMessages: parseSeq(url, 'maxMessages'),
        beforeSeq: parseSeq(url, 'beforeSeq'),
        throughSeq: parseSeq(url, 'throughSeq'),
      })
      return sendJson(res, 200, { ok: true, ...page })
    }

    if (method === 'GET' && pathname === '/attentions') {
      return sendJson(res, 200, { ok: true, items: bridge.attentions.list() })
    }

    const answer = pathname.match(/^\/attentions\/([^/]+)\/answer$/)
    if (method === 'POST' && answer) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      if (!Array.isArray(body?.answers)) return sendError(res, 400, 'bad_request', '缺少 answers 数组')
      const by = typeof body?.by === 'string' && body.by !== '' ? body.by : undefined
      const result = bridge.answerAttention(decodeURIComponent(answer[1]), body.answers, by)
      if (!result.ok) return answerError(res, result)
      return sendJson(res, 200, { ok: true, attention: result.attention })
    }

    if (method === 'GET' && pathname === '/questions') {
      return sendJson(res, 200, { ok: true, items: bridge.listContinued() })
    }

    const continued = pathname.match(/^\/questions\/([^/]+)\/answer$/)
    if (method === 'POST' && continued) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      if (!Array.isArray(body?.answers)) return sendError(res, 400, 'bad_request', '缺少 answers 数组')
      const result = await bridge.answerContinued(decodeURIComponent(continued[1]), body.answers)
      if (!result.ok) return answerError(res, result)
      return sendJson(res, 200, { ok: true, accepted: true })
    }

    const decide = pathname.match(/^\/attentions\/([^/]+)\/decide$/)
    if (method === 'POST' && decide) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      const decision = body?.decision
      if (typeof decision !== 'string') return sendError(res, 400, 'bad_request', '缺少 decision')
      const by = typeof body?.by === 'string' && body.by !== '' ? body.by : undefined
      const result = bridge.attentions.decide(decodeURIComponent(decide[1]), decision, by)
      if (!result.ok) return attentionError(res, result)
      return sendJson(res, 200, { ok: true, attention: result.attention })
    }

    const transfer = pathname.match(/^\/attentions\/([^/]+)\/transfer$/)
    if (method === 'POST' && transfer) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      if (typeof body?.to !== 'string') return sendError(res, 400, 'bad_request', '缺少 to')
      const result = bridge.attentions.transfer(decodeURIComponent(transfer[1]), body.to)
      if (!result.ok) return attentionError(res, result)
      return sendJson(res, 200, { ok: true, attention: result.attention })
    }

    if (method === 'POST' && pathname === '/mode') {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      try {
        const mode = bridge.setMode(body?.mode)
        return sendJson(res, 200, { ok: true, mode })
      } catch (error) {
        return sendError(res, 400, 'bad_mode', error instanceof Error ? error.message : String(error))
      }
    }

    return sendError(res, 404, 'not_found', `未知路径：${method} ${pathname}`)
  } catch (error) {
    if (error?.code === 'bad_query') return invalid(res, error)
    return invalid(res, error)
  }
}

export { PREFIX }