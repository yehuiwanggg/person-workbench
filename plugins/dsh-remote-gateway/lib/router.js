// 手机 App 的本地网关。M2 只承担三件事：把 Vite H5 / App 的 HTTP 请求
// 转成带 control token 的桥请求、给浏览器补齐 CORS、把桥的 SSE 原样转出。
// 设备认证与 TLS 在后续阶段接入，这版强制只接受本机回环来源。
import { hostname } from 'node:os'
import { GatewayError } from './errors.js'
import { isLoopbackAddress } from './access.js'

export const PREFIX = '/remote-gateway'
const VERSION = '0.1.0'
const MAX_BODY_BYTES = 1024 * 1024

function defaultOrigins() {
  const configured = process.env.PERSON_WORKBENCH_GATEWAY_ORIGINS
  if (typeof configured === 'string' && configured.trim() !== '') {
    return configured.split(',').map((item) => item.trim()).filter(Boolean)
  }
  return [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
    'capacitor://localhost',
    'ionic://localhost',
  ]
}

function isLoopback(req) {
  return isLoopbackAddress(req?.socket?.remoteAddress)
}

function routeOf(req) {
  const raw = req.url || ''
  const index = raw.indexOf('?')
  const pathname = index >= 0 ? raw.slice(0, index) : raw
  if (!pathname.startsWith(PREFIX)) return null
  const rest = pathname.slice(PREFIX.length) || '/'
  if (rest !== '/' && !rest.startsWith('/')) return null
  return { pathname: rest, url: new URL(raw, 'http://127.0.0.1') }
}

function corsHeaders(req) {
  const origin = req.headers?.origin
  if (typeof origin !== 'string' || origin === '') return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,Idempotency-Key,X-Request-Id',
    'Access-Control-Expose-Headers': 'X-Request-Id',
    'Access-Control-Max-Age': '600',
    'Access-Control-Allow-Private-Network': 'true',
    Vary: 'Origin',
  }
}

function sendJson(req, res, status, payload) {
  if (res.headersSent || res.writableEnded) return
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...corsHeaders(req),
  })
  res.end(body)
}

function sendError(req, res, status, code, message) {
  sendJson(req, res, status, { ok: false, error: { code, message } })
}

function parseSeq(url, name) {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return undefined
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) throw new GatewayError(400, 'bad_query', `${name} 必须是非负整数`)
  return value
}

function startSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...corsHeaders(req),
  })
  res.write('retry: 2000\n\n')
  const controller = new AbortController()
  const abort = () => controller.abort(new Error('client disconnected'))
  res.on('close', abort)
  return {
    signal: controller.signal,
    send(event, data) {
      res.write(`event: ${event}\ndata: ${data}\n\n`)
    },
    close() {
      res.off('close', abort)
      controller.abort(new Error('stream closed'))
    },
  }
}

function cleanSessionId(value) {
  if (typeof value !== 'string' || value.trim() === '') throw new GatewayError(400, 'bad_request', 'sessionId 不能为空')
  return value
}

async function readJson(req, upstream) {
  const body = await upstream.readBody(req)
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new GatewayError(400, 'bad_request', '请求体必须是 JSON 对象')
  }
  return body
}

export async function handleRequest(req, res, upstream, access = null) {
  const origin = req.headers?.origin
  const lanEnabled = access ? access.isLanEnabled() : false
  // 局域网模式下 App 的原生请求没有 Origin，H5 调试页可能带局域地址来源；
  // 这里只做浏览器 CORS 兼容，真正的访问控制由 GatewayAccess 的令牌负责。
  if (
    typeof origin === 'string' &&
    origin !== '' &&
    !lanEnabled &&
    !defaultOrigins().includes(origin)
  ) {
    return sendError(req, res, 403, 'origin_denied', '这个来源不在网关允许列表')
  }
  // CORS 预检必须在校验局域网令牌之前放行：浏览器发 OPTIONS 时不带 Authorization，
  // 如果先要求令牌，H5/调试基座里的所有带自定义头的请求都会在预检阶段失败。
  const method = req.method || 'GET'
  if (method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req))
    res.end()
    return
  }

  if (access) {
    const decision = access.check(req)
    if (!decision.ok) return sendError(req, res, decision.status, decision.code, decision.message)
  } else if (!isLoopback(req)) {
    return sendError(req, res, 403, 'loopback_only', '网关只接受本机连接')
  }

  const route = routeOf(req)
  if (route === null) return sendError(req, res, 404, 'not_found', '未知路径')
  const { pathname, url } = route

  try {
    if (method === 'GET' && pathname === '/health') {
      let bridge
      try {
        bridge = { available: true, health: await upstream.health() }
      } catch (error) {
        bridge = { available: false, error: error instanceof Error ? error.message : String(error) }
      }
      return sendJson(req, res, 200, {
        ok: true,
        gateway: VERSION,
        workbench: { id: hostname(), name: hostname(), platform: process.platform },
        bridge,
      })
    }

    if (method === 'GET' && pathname === '/workbench') {
      return sendJson(req, res, 200, {
        ok: true,
        workbench: { id: hostname(), name: hostname(), platform: process.platform, gateway: VERSION },
      })
    }

    if (method === 'GET' && pathname === '/sessions') {
      return sendJson(req, res, 200, await upstream.listSessions())
    }

    if (method === 'POST' && pathname === '/sessions') {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 201, await upstream.createSession({ workspaceId: body.workspaceId }))
    }

    const state = pathname.match(/^\/sessions\/([^/]+)\/state$/)
    if (method === 'GET' && state) {
      return sendJson(req, res, 200, await upstream.getSessionState(cleanSessionId(decodeURIComponent(state[1]))))
    }

    const timeline = pathname.match(/^\/sessions\/([^/]+)\/timeline$/)
    if (method === 'GET' && timeline) {
      return sendJson(req, res, 200, await upstream.readTimeline(decodeURIComponent(timeline[1]), {
        maxMessages: parseSeq(url, 'maxMessages'),
        beforeSeq: parseSeq(url, 'beforeSeq'),
        throughSeq: parseSeq(url, 'throughSeq'),
      }))
    }

    const follow = pathname.match(/^\/sessions\/([^/]+)\/follow$/)
    if (method === 'GET' && follow) {
      const sessionId = decodeURIComponent(follow[1])
      const stream = startSse(req, res)
      try {
        for await (const frame of upstream.followSession(sessionId, {
          maxMessages: parseSeq(url, 'maxMessages'),
          activate: url.searchParams.get('activate') !== '0',
          signal: stream.signal,
        })) {
          stream.send(frame.event, frame.data)
        }
      } catch (error) {
        if (!stream.signal.aborted) stream.send('error', JSON.stringify({
          code: error instanceof GatewayError ? error.code : 'stream_error',
          message: error instanceof Error ? error.message : String(error),
        }))
      } finally {
        stream.close()
        res.end()
      }
      return
    }

    const prompt = pathname.match(/^\/sessions\/([^/]+)\/prompt$/)
    if (method === 'POST' && prompt) {
      const body = await readJson(req, upstream)
      const requestId = typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : typeof body.requestId === 'string' ? body.requestId : undefined
      return sendJson(req, res, 202, await upstream.promptSession(decodeURIComponent(prompt[1]), {
        content: body.content,
        mode: body.mode,
        requestId,
      }))
    }

    const cancel = pathname.match(/^\/sessions\/([^/]+)\/cancel$/)
    if (method === 'POST' && cancel) {
      return sendJson(req, res, 200, await upstream.cancelSession(decodeURIComponent(cancel[1])))
    }

    if (method === 'GET' && pathname === '/models') {
      return sendJson(req, res, 200, await upstream.modelCatalog())
    }

    if (method === 'GET' && pathname === '/permission-presets') {
      return sendJson(req, res, 200, await upstream.permissionCatalog())
    }

    const permission = pathname.match(/^\/sessions\/([^/]+)\/permission$/)
    if (method === 'POST' && permission) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.setSessionPermission(
        cleanSessionId(decodeURIComponent(permission[1])),
        body.preset,
      ))
    }

    const model = pathname.match(/^\/sessions\/([^/]+)\/model$/)
    if (method === 'POST' && model) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.selectSessionModel(
        cleanSessionId(decodeURIComponent(model[1])),
        { provider: body.provider, model: body.model, reasoningEffort: body.reasoningEffort },
      ))
    }

    return sendError(req, res, 404, 'not_found', '未知路径')
  } catch (error) {
    if (res.headersSent) return
    if (error instanceof GatewayError) return sendError(req, res, error.status, error.code, error.message)
    return sendError(req, res, 500, 'internal_error', error instanceof Error ? error.message : String(error))
  }
}

export { MAX_BODY_BYTES }
