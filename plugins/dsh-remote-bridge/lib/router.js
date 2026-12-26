// 调试用 REST 路由。网关接入后由网关做设备认证和 TLS，这里只允许本机回环，
// 且只暴露最小切片：会话列表、时间线、审批待决项、模式切换。

import { timingSafeEqual } from 'node:crypto'
import {
  isJsonRequest,
  isLocalHost,
  isLoopback,
  MAX_UPLOAD_BODY_BYTES,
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
  if (Number.isSafeInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 600) {
    return sendError(res, error.statusCode, error.code || 'workbench_error', error.message || '工作台操作失败')
  }
  // DSH 领域错误（例如 session/steer-unavailable）保留 409 和原始 code，
  // 手机端才能区分“当前轮已不接受插队”和真正的服务端故障。
  if (typeof error?.code === 'string' && error.code.includes('/')) {
    const status = /not[-_]?found/i.test(error.code) ? 404 : 409
    return sendError(res, status, error.code, error.message || '操作未被接受')
  }
  if (error?.code === 'payload_too_large') return sendError(res, 413, error.code, error.message)
  if (error?.code === 'invalid_json') return sendError(res, 400, error.code, error.message)
  if (error?.code === 'bad_query') return sendError(res, 400, error.code, error.message)
  if (error?.code === 'not_found') return sendError(res, 404, error.code, error.message)
  if (error?.code === 'bad_request' || error?.code === 'attachments_unsupported') {
    return sendError(res, 400, error.code, error.message)
  }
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

function addressOptions(url) {
  const parentSessionId = (url.searchParams.get('parent') ?? '').trim()
  const mode = (url.searchParams.get('mode') ?? '').trim()
  return parentSessionId === ''
    ? {}
    : { parentSessionId, ...(mode === 'one-shot' || mode === 'continuable' ? { mode } : {}) }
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

function bearer(req) {
  const header = req.headers?.authorization
  if (typeof header !== 'string') return ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  return match ? match[1] : ''
}

function sameToken(left, right) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function requireBridgeToken(req, res, bridge) {
  if (!bridge.controlToken) return true
  if (sameToken(bearer(req), bridge.controlToken)) return true
  sendError(res, 401, 'unauthorized', '桥访问令牌无效')
  return false
}

// SSE 注释心跳：连接空闲时定期写一行注释，避免中间代理/NAT 把长连接当死连接回收，
// 客户端也能据此判断连接是否还活着。
const SSE_HEARTBEAT_MS = 15_000

function startSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.write('retry: 2000\n\n')
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n')
  }, SSE_HEARTBEAT_MS)
  heartbeat.unref?.()
  const controller = new AbortController()
  const stopHeartbeat = () => clearInterval(heartbeat)
  const abort = () => {
    stopHeartbeat()
    controller.abort(new Error('client disconnected'))
  }
  req.on('close', abort)
  res.on('close', abort)
  return {
    signal: controller.signal,
    send(event, data) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    },
    close() {
      stopHeartbeat()
      req.off('close', abort)
      res.off('close', abort)
      controller.abort(new Error('stream closed'))
    },
  }
}

export async function handleRequest(req, res, bridge) {
  const route = routeOf(req)
  if (route === null) return sendError(res, 404, 'not_found', '未知路径')
  if (!isLoopback(req)) return sendError(res, 403, 'loopback_only', '这个调试端点只接受本机连接')
  if (!isLocalHost(req)) return sendError(res, 403, 'host_denied', 'Host 不是本机地址')
  if (!requireBridgeToken(req, res, bridge)) return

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
          '/sessions/:id/state',
          '/sessions/:id/timeline',
          '/sessions/:id/follow',
          '/sessions/:id/prompt',
          '/sessions/:id/attachments',
          '/sessions/:id/cancel',
          '/sessions/:id/stop',
          '/sessions/:id/subagents',
          '/sessions/:id/images/:attachmentId',
          '/sessions/:id/changes/:seq',
          '/sessions/:id/permission',
          '/sessions/:id/model',
          '/models',
          '/permission-presets',
          '/attentions',
          '/attentions/:id/answer',
          '/questions',
          '/questions/:callId/answer',
          '/mode',
          '/workbench/state',
          '/workbench/action',
          '/workbench/logs',
          '/schedules',
          '/speech/transcribe',
        ],
      })
    }

    if (method === 'POST' && pathname === '/speech/transcribe') {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES)
      return sendJson(res, 200, { ok: true, ...(await bridge.transcribeSpeech(body ?? {})) })
    }

    if (method === 'GET' && pathname === '/schedules') {
      return sendJson(res, 200, { ok: true, items: bridge.listSchedules() })
    }

    if (method === 'POST' && pathname === '/schedules') {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      return sendJson(res, 201, { ok: true, schedule: bridge.createSchedule(body ?? {}) })
    }

    const schedule = pathname.match(/^\/schedules\/([^/]+)$/)
    if (method === 'POST' && schedule) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      return sendJson(res, 200, {
        ok: true,
        schedule: await bridge.updateSchedule(decodeURIComponent(schedule[1]), body ?? {}),
      })
    }
    if (method === 'DELETE' && schedule) {
      return sendJson(res, 200, { ok: true, ...bridge.deleteSchedule(decodeURIComponent(schedule[1])) })
    }

    if (method === 'GET' && pathname === '/workbench/state') {
      return sendJson(res, 200, await bridge.getWorkbenchState())
    }

    if (method === 'POST' && pathname === '/workbench/action') {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      return sendJson(res, 200, { ok: true, ...(await bridge.workbenchAction(body ?? {})) })
    }

    if (method === 'GET' && pathname === '/workbench/logs') {
      return sendJson(res, 200, await bridge.getWorkbenchLogs({
        id: url.searchParams.get('id') || '',
        from: url.searchParams.get('from') || '',
        generation: url.searchParams.get('generation') || '',
        cursor: url.searchParams.get('cursor') || '',
      }))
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

    const archive = pathname.match(/^\/sessions\/([^/]+)$/)
    if (method === 'DELETE' && archive) {
      const result = await bridge.archiveSession(decodeURIComponent(archive[1]))
      return sendJson(res, 200, { ok: true, ...result })
    }

    const rename = pathname.match(/^\/sessions\/([^/]+)\/rename$/)
    if (method === 'POST' && rename) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      const result = await bridge.renameSession(decodeURIComponent(rename[1]), body?.title)
      return sendJson(res, 200, { ok: true, ...result })
    }

    const attachment = pathname.match(/^\/sessions\/([^/]+)\/attachments$/)
    if (method === 'POST' && attachment) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES)
      const result = await bridge.uploadAttachment(decodeURIComponent(attachment[1]), body ?? {})
      return sendJson(res, 201, { ok: true, ...result })
    }

    const timeline = pathname.match(/^\/sessions\/([^/]+)\/timeline$/)
    if (method === 'GET' && timeline) {
      const sessionId = decodeURIComponent(timeline[1])
      const page = await bridge.readTimeline(sessionId, {
        maxMessages: parseSeq(url, 'maxMessages'),
        beforeSeq: parseSeq(url, 'beforeSeq'),
        throughSeq: parseSeq(url, 'throughSeq'),
        ...addressOptions(url),
      })
      return sendJson(res, 200, { ok: true, ...page })
    }

    const state = pathname.match(/^\/sessions\/([^/]+)\/state$/)
    if (method === 'GET' && state) {
      return sendJson(res, 200, { ok: true, state: await bridge.getSessionState(decodeURIComponent(state[1])) })
    }

    const tasks = pathname.match(/^\/sessions\/([^/]+)\/tasks$/)
    if (method === 'GET' && tasks) {
      return sendJson(res, 200, { ok: true, ...(await bridge.listTasks(decodeURIComponent(tasks[1]))) })
    }

    const image = pathname.match(/^\/sessions\/([^/]+)\/images\/([^/]+)$/)
    if (method === 'GET' && image) {
      return sendJson(res, 200, { ok: true, ...(await bridge.readSessionImage(decodeURIComponent(image[1]), decodeURIComponent(image[2]))) })
    }

    const changes = pathname.match(/^\/sessions\/([^/]+)\/changes\/([^/]+)$/)
    if (method === 'GET' && changes) {
      const seq = Number(decodeURIComponent(changes[2]))
      if (!Number.isSafeInteger(seq) || seq < 0) return sendError(res, 400, 'bad_query', 'seq 必须是非负整数')
      return sendJson(res, 200, { ok: true, ...(await bridge.getSessionChanges(decodeURIComponent(changes[1]), seq)) })
    }

    const changesDiff = pathname.match(/^\/sessions\/([^/]+)\/changes\/([^/]+)\/diff\/([^/]+)$/)
    if (method === 'GET' && changesDiff) {
      const seq = Number(decodeURIComponent(changesDiff[2]))
      const index = Number(decodeURIComponent(changesDiff[3]))
      if (!Number.isSafeInteger(seq) || seq < 0) return sendError(res, 400, 'bad_query', 'seq 必须是非负整数')
      if (!Number.isSafeInteger(index) || index < 0) return sendError(res, 400, 'bad_query', 'index 必须是非负整数')
      return sendJson(res, 200, {
        ok: true,
        ...(await bridge.getSessionChangesDiff(decodeURIComponent(changesDiff[1]), seq, index)),
      })
    }

    const subagents = pathname.match(/^\/sessions\/([^/]+)\/subagents$/)
    if (method === 'GET' && subagents) {
      return sendJson(res, 200, { ok: true, ...(await bridge.listSubagents(decodeURIComponent(subagents[1]))) })
    }

    const subagentPrompt = pathname.match(/^\/sessions\/([^/]+)\/subagents\/([^/]+)\/prompt$/)
    if (method === 'POST' && subagentPrompt) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      return sendJson(res, 200, {
        ok: true,
        ...(await bridge.promptSubagent(
          decodeURIComponent(subagentPrompt[1]),
          decodeURIComponent(subagentPrompt[2]),
          body ?? {},
        )),
      })
    }

    const subagentInterrupt = pathname.match(/^\/sessions\/([^/]+)\/subagents\/([^/]+)\/interrupt$/)
    if (method === 'POST' && subagentInterrupt) {
      return sendJson(res, 200, {
        ok: true,
        ...(await bridge.interruptSubagent(
          decodeURIComponent(subagentInterrupt[1]),
          decodeURIComponent(subagentInterrupt[2]),
        )),
      })
    }

    const todos = pathname.match(/^\/sessions\/([^/]+)\/todos$/)
    if (method === 'GET' && todos) {
      return sendJson(res, 200, { ok: true, ...(await bridge.getSessionTodos(decodeURIComponent(todos[1]))) })
    }

    const goal = pathname.match(/^\/sessions\/([^/]+)\/goal$/)
    if (method === 'GET' && goal) {
      return sendJson(res, 200, { ok: true, ...(await bridge.getSessionGoal(decodeURIComponent(goal[1]))) })
    }

    const commands = pathname.match(/^\/sessions\/([^/]+)\/commands$/)
    if (method === 'GET' && commands) {
      return sendJson(res, 200, { ok: true, ...(await bridge.listSessionCommands(decodeURIComponent(commands[1]))) })
    }
    if (method === 'POST' && commands) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      return sendJson(res, 200, {
        ok: true,
        ...(await bridge.executeSessionCommand(decodeURIComponent(commands[1]), body?.line)),
      })
    }

    const queueItem = pathname.match(/^\/sessions\/([^/]+)\/queue\/([^/]+)$/)
    if (method === 'POST' && queueItem) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      return sendJson(res, 200, {
        ok: true,
        ...(await bridge.updateQueue(decodeURIComponent(queueItem[1]), decodeURIComponent(queueItem[2]), body)),
      })
    }

    const follow = pathname.match(/^\/sessions\/([^/]+)\/follow$/)
    if (method === 'GET' && follow) {
      const sessionId = decodeURIComponent(follow[1])
      const stream = startSse(req, res)
      try {
        for await (const frame of bridge.followSession(sessionId, {
          maxMessages: parseSeq(url, 'maxMessages'),
          activate: url.searchParams.get('activate') !== '0',
          ...addressOptions(url),
        }, stream.signal)) {
          stream.send(frame.type, frame)
        }
      } catch (error) {
        if (!stream.signal.aborted) stream.send('error', {
          message: error instanceof Error ? error.message : String(error),
        })
      } finally {
        stream.close()
        res.end()
      }
      return
    }

    const prompt = pathname.match(/^\/sessions\/([^/]+)\/prompt$/)
    if (method === 'POST' && prompt) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      const requestId = typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : body?.requestId
      const result = await bridge.promptSession(decodeURIComponent(prompt[1]), {
        content: body?.content,
        mode: body?.mode,
        requestId,
      })
      return sendJson(res, 202, { ok: true, ...result })
    }

    const cancel = pathname.match(/^\/sessions\/([^/]+)\/cancel$/)
    if (method === 'POST' && cancel) {
      return sendJson(res, 200, { ok: true, ...(await bridge.cancelSession(decodeURIComponent(cancel[1]))) })
    }

    // 停止语义 B：先中断运行中的直接子代理，再取消父轮。
    const stop = pathname.match(/^\/sessions\/([^/]+)\/stop$/)
    if (method === 'POST' && stop) {
      return sendJson(res, 200, { ok: true, ...(await bridge.stopSession(decodeURIComponent(stop[1]))) })
    }

    if (method === 'GET' && pathname === '/models') {
      return sendJson(res, 200, { ok: true, catalog: await bridge.modelCatalog() })
    }

    if (method === 'GET' && pathname === '/permission-presets') {
      return sendJson(res, 200, { ok: true, ...(await bridge.permissionCatalog()) })
    }

    const permission = pathname.match(/^\/sessions\/([^/]+)\/permission$/)
    if (method === 'POST' && permission) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      const result = await bridge.setSessionPermission(decodeURIComponent(permission[1]), body?.preset)
      return sendJson(res, 200, { ok: true, ...result })
    }

    const model = pathname.match(/^\/sessions\/([^/]+)\/model$/)
    if (method === 'POST' && model) {
      if (!isJsonRequest(req)) return sendError(res, 415, 'json_required', '只接受 application/json')
      const body = await readJsonBody(req)
      const result = await bridge.selectSessionModel(decodeURIComponent(model[1]), body ?? {})
      return sendJson(res, 200, { ok: true, ...result })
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
