// 手机 App 的本地网关。M2 只承担三件事：把 Vite H5 / App 的 HTTP 请求
// 转成带 control token 的桥请求、给浏览器补齐 CORS、把桥的 SSE 原样转出。
// 设备认证与 TLS 在后续阶段接入，这版强制只接受本机回环来源。
import { hostname } from 'node:os'
import { GatewayError } from './errors.js'
import { isLoopbackAddress } from './access.js'
import { ControlPlaneKeys, issueDeviceToken, saveDeviceToken } from './device-tokens.js'

export const PREFIX = '/remote-gateway'
const VERSION = '0.1.1'
const MAX_BODY_BYTES = 1024 * 1024
// 20 MB 原文件转 base64 约 27 MB；给文件上传单独放宽，其他接口仍保持 1 MB。
const MAX_UPLOAD_BODY_BYTES = 32 * 1024 * 1024
// 控制面公钥缓存跨请求共用，避免每次配对都去拉 JWKS。
const controlPlaneKeys = new ControlPlaneKeys()

function defaultOrigins() {
  const configured = process.env.PERSON_WORKBENCH_GATEWAY_ORIGINS
  if (typeof configured === 'string' && configured.trim() !== '') {
    return configured.split(',').map((item) => item.trim()).filter(Boolean)
  }
  // 默认不放行任何 localhost 页面：本机任意 dev 页面都能访问网关会变成 Agent 控制台。
  // 需要 H5 调试时用 PERSON_WORKBENCH_GATEWAY_ORIGINS 显式列出来源，并配设备令牌。
  // 打包进原生 WebView 的页面来源固定，保留；它们同样要带设备令牌。
  return ['capacitor://localhost', 'ionic://localhost']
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
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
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
  if (!Number.isSafeInteger(value) || value < 0) throw new GatewayError(400, 'bad_query', `${name} 必须是非负整数`)
  return value
}

// 手机到网关这一段同样需要心跳，避免运营商/NAT 静默断流后客户端一直等。
const SSE_HEARTBEAT_MS = 15_000

function startSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...corsHeaders(req),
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
  res.on('close', abort)
  return {
    signal: controller.signal,
    send(event, data) {
      res.write(`event: ${event}\ndata: ${data}\n\n`)
    },
    close() {
      stopHeartbeat()
      res.off('close', abort)
      controller.abort(new Error('stream closed'))
    },
  }
}

function cleanSessionId(value) {
  if (typeof value !== 'string' || value.trim() === '') throw new GatewayError(400, 'bad_request', 'sessionId 不能为空')
  return value
}

async function readJson(req, upstream, limit = MAX_BODY_BYTES) {
  const body = await upstream.readBody(req, limit)
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new GatewayError(400, 'bad_request', '请求体必须是 JSON 对象')
  }
  return body
}

// 控制面签发的配对凭证是一次性的：记录已换过令牌的 pairId，
// 抓包重放同一张 grant 不能反复换设备令牌、也不能顶掉手机当前 token。
const consumedPairings = new Map()

function consumePairing(pairId, expSeconds) {
  const now = Date.now()
  for (const [id, expiresAt] of consumedPairings) {
    if (expiresAt <= now) consumedPairings.delete(id)
  }
  if (consumedPairings.has(pairId)) return false
  const expiresAt = Number.isFinite(expSeconds) ? expSeconds * 1000 : now + 5 * 60_000
  consumedPairings.set(pairId, Math.max(expiresAt, now + 60_000))
  return true
}

/**
 * 配对换取设备令牌。
 * 输入是控制面签发的短期 pairingGrant（Bearer），验签通过且 aud 是本机工作台时，
 * 网关签一个长期设备令牌写进 gateway-access.json，并只在这次响应里回给手机（之后只存哈希）。
 */
async function handleDeviceSession(req, res, upstream, access) {
  if (!access) return sendError(req, res, 409, 'not_bound', '网关没有绑定控制面，无法完成配对')
  const policy = access.readPolicy()
  if (!policy.workbenchId || !policy.controlPlaneUrl) {
    return sendError(req, res, 409, 'not_bound', '请先在桌面端「手机远程」里登录控制面并注册工作台')
  }
  const header = req.headers?.authorization
  const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null
  if (!match) return sendError(req, res, 401, 'unauthorized', '缺少配对凭证')
  let payload
  try {
    const base = policy.controlPlaneUrl.replace(/\/+$/, '')
    payload = await controlPlaneKeys.verify(`${base}/cp/v1/jwks`, match[1].trim())
  } catch (error) {
    return sendError(
      req,
      res,
      401,
      'grant_invalid',
      error instanceof Error ? error.message : '配对凭证无效',
    )
  }
  if (payload.aud !== policy.workbenchId) {
    return sendError(req, res, 403, 'invalid_audience', '配对凭证不属于这台工作台')
  }
  const deviceId = typeof payload.sub === 'string' ? payload.sub : ''
  if (deviceId === '') return sendError(req, res, 400, 'bad_grant', '配对凭证缺少设备标识')
  const pairId = typeof payload.pairId === 'string' ? payload.pairId : ''
  if (pairId !== '' && !consumePairing(pairId, payload.exp)) {
    return sendError(req, res, 409, 'pair_already_used', '配对凭证已被使用，请重新发起配对')
  }
  let body = {}
  try {
    body = (await upstream.readBody(req)) ?? {}
  } catch {
    body = {}
  }
  // 验签和读取请求体期间可能已经退出账号或同步了撤销记录。
  const current = access.readPolicy()
  if (current.workbenchId !== policy.workbenchId || current.controlPlaneUrl !== policy.controlPlaneUrl ||
      current.revokedDeviceIds?.includes(deviceId)) {
    return sendError(req, res, 403, 'grant_invalid', '设备授权已失效，请重新配对')
  }
  const token = issueDeviceToken()
  try {
    saveDeviceToken({ file: access.file, deviceId, name: body?.name, token })
  } catch {
    return sendError(req, res, 500, 'store_failed', '保存设备令牌失败')
  }
  return sendJson(req, res, 200, {
    ok: true,
    deviceToken: token,
    deviceId,
    workbenchId: policy.workbenchId,
  })
}

export async function handleRequest(req, res, upstream, access = null, preview = null) {
  const origin = req.headers?.origin
  const lanEnabled = access ? access.isLanEnabled() : false
  const method = req.method || 'GET'
  // CORS 预检先返回：浏览器发 OPTIONS 不带 Authorization，真正的访问控制在下面按令牌判定。
  if (method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(req))
    res.end()
    return
  }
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

  const route = routeOf(req)
  if (route === null) return sendError(req, res, 404, 'not_found', '未知路径')
  const { pathname, url } = route
  // 隧道、公网守护进程和控制面中继都会把来源伪装成 127.0.0.1，必须靠它们打的标记区分出「远端请求」。
  const viaProxy = ['guard', 'relay'].includes(req.headers?.['x-pw-proxy'])

  // 配对换设备令牌：这一步用的是控制面签发的短期 pairingGrant，
  // 走完它就换成网关自己的长期设备令牌，之后手机不再依赖控制面在线。
  const workbenchId = access?.readPolicy?.().workbenchId
  const target = req.headers?.['x-pw-workbench-id']
  if (target && target !== workbenchId) {
    return sendError(req, res, 409, 'workbench_mismatch', '工作台身份不匹配，请检查桌面端绑定')
  }
  if (method === 'POST' && pathname === '/device-session') {
    if (!isLoopback(req) && !viaProxy && !lanEnabled) {
      return sendError(req, res, 403, 'loopback_only', '网关只接受本机连接；请先在桌面端开启局域网访问')
    }
    return handleDeviceSession(req, res, upstream, access)
  }

  if (access) {
    const decision = access.check(req, { remote: viaProxy })
    if (!decision.ok) return sendError(req, res, decision.status, decision.code, decision.message)
  } else if (!isLoopback(req) && !viaProxy) {
    return sendError(req, res, 403, 'loopback_only', '网关只接受本机连接')
  }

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
        workbench: { id: workbenchId || hostname(), name: hostname(), platform: process.platform },
        bridge,
      })
    }

    if (method === 'GET' && pathname === '/workbench') {
      return sendJson(req, res, 200, {
        ok: true,
        workbench: { id: workbenchId || hostname(), name: hostname(), platform: process.platform, gateway: VERSION },
      })
    }

    if (method === 'GET' && pathname === '/workbench/state') {
      return sendJson(req, res, 200, await upstream.getWorkbenchState())
    }

    if (method === 'POST' && pathname === '/workbench/action') {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.workbenchAction({
        action: typeof body?.action === 'string' ? body.action : '',
        id: typeof body?.id === 'string' ? body.id : '',
      }))
    }

    if (method === 'GET' && pathname === '/workbench/logs') {
      return sendJson(req, res, 200, await upstream.getWorkbenchLogs({
        id: url.searchParams.get('id') || '',
        from: url.searchParams.get('from') || '',
        generation: url.searchParams.get('generation') || '',
        cursor: url.searchParams.get('cursor') || '',
      }))
    }

    // 短时预览：只能打开开发工作台里正在运行的服务端口，返回同一局域网可访问的地址。
    if (method === 'POST' && pathname === '/preview/open') {
      if (!preview) return sendError(req, res, 503, 'preview_unavailable', '预览服务没有启动')
      if (access && !lanEnabled) return sendError(req, res, 403, 'loopback_only', '局域网访问已关闭，不能打开手机预览')
      const body = await readJson(req, upstream)
      const port = Number(body?.port)
      if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) {
        return sendError(req, res, 400, 'bad_port', '端口不合法')
      }
      let state
      try {
        state = await upstream.getWorkbenchState()
      } catch {
        return sendError(req, res, 502, 'workbench_unavailable', '无法读取工作台服务状态')
      }
      const running = (Array.isArray(state?.servers) ? state.servers : [])
        .some((server) => Number(server?.port) === port && server?.status === 'running')
      if (!running) return sendError(req, res, 409, 'preview_not_running', '只能预览正在运行的服务')
      try {
        const result = await preview.open({ port, ttlSec: body?.ttlSec })
        return sendJson(req, res, 200, { ok: true, ...result })
      } catch (error) {
        return sendError(req, res, error.statusCode || 500, error.code || 'preview_error', error.message || '打开预览失败')
      }
    }

    if (method === 'GET' && pathname === '/schedules') {
      return sendJson(req, res, 200, await upstream.listSchedules())
    }

    if (method === 'POST' && pathname === '/schedules') {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 201, await upstream.createSchedule(body ?? {}))
    }

    const schedule = pathname.match(/^\/schedules\/([^/]+)$/)
    if (method === 'POST' && schedule) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.updateSchedule(decodeURIComponent(schedule[1]), body ?? {}))
    }
    if (method === 'DELETE' && schedule) {
      return sendJson(req, res, 200, await upstream.deleteSchedule(decodeURIComponent(schedule[1])))
    }

    if (method === 'POST' && pathname === '/speech/transcribe') {
      // 录音 base64 走中继时体积可能超过默认 1 MB，单独放宽到与附件相同的上限。
      const body = await readJson(req, upstream, MAX_UPLOAD_BODY_BYTES)
      return sendJson(req, res, 200, await upstream.transcribeSpeech(body ?? {}))
    }

    if (method === 'GET' && pathname === '/sessions') {
      return sendJson(req, res, 200, await upstream.listSessions())
    }

    if (method === 'POST' && pathname === '/sessions') {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 201, await upstream.createSession({ workspaceId: body.workspaceId }))
    }

    const archive = pathname.match(/^\/sessions\/([^/]+)$/)
    if (method === 'DELETE' && archive) {
      return sendJson(req, res, 200, await upstream.archiveSession(decodeURIComponent(archive[1])))
    }

    const rename = pathname.match(/^\/sessions\/([^/]+)\/rename$/)
    if (method === 'POST' && rename) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.renameSession(
        decodeURIComponent(rename[1]),
        body.title,
      ))
    }

    const attachment = pathname.match(/^\/sessions\/([^/]+)\/attachments$/)
    if (method === 'POST' && attachment) {
      const body = await readJson(req, upstream, MAX_UPLOAD_BODY_BYTES)
      return sendJson(req, res, 201, await upstream.uploadAttachment(
        decodeURIComponent(attachment[1]),
        { name: body.name, data: body.data, mediaType: body.mediaType },
      ))
    }

    const state = pathname.match(/^\/sessions\/([^/]+)\/state$/)
    if (method === 'GET' && state) {
      return sendJson(req, res, 200, await upstream.getSessionState(cleanSessionId(decodeURIComponent(state[1]))))
    }

    const tasks = pathname.match(/^\/sessions\/([^/]+)\/tasks$/)
    if (method === 'GET' && tasks) {
      return sendJson(req, res, 200, await upstream.getSessionTasks(cleanSessionId(decodeURIComponent(tasks[1]))))
    }

    const image = pathname.match(/^\/sessions\/([^/]+)\/images\/([^/]+)$/)
    if (method === 'GET' && image) {
      return sendJson(req, res, 200, await upstream.getSessionImage(
        cleanSessionId(decodeURIComponent(image[1])),
        decodeURIComponent(image[2]),
      ))
    }

    const changes = pathname.match(/^\/sessions\/([^/]+)\/changes\/([^/]+)$/)
    if (method === 'GET' && changes) {
      const seq = Number(decodeURIComponent(changes[2]))
      if (!Number.isSafeInteger(seq) || seq < 0) return sendError(req, res, 400, 'bad_query', 'seq 必须是非负整数')
      return sendJson(req, res, 200, await upstream.getSessionChanges(
        cleanSessionId(decodeURIComponent(changes[1])),
        seq,
      ))
    }

    const changesDiff = pathname.match(/^\/sessions\/([^/]+)\/changes\/([^/]+)\/diff\/([^/]+)$/)
    if (method === 'GET' && changesDiff) {
      const seq = Number(decodeURIComponent(changesDiff[2]))
      const index = Number(decodeURIComponent(changesDiff[3]))
      if (!Number.isSafeInteger(seq) || seq < 0) return sendError(req, res, 400, 'bad_query', 'seq 必须是非负整数')
      if (!Number.isSafeInteger(index) || index < 0) return sendError(req, res, 400, 'bad_query', 'index 必须是非负整数')
      return sendJson(req, res, 200, await upstream.getSessionChangesDiff(
        cleanSessionId(decodeURIComponent(changesDiff[1])),
        seq,
        index,
      ))
    }

    const subagents = pathname.match(/^\/sessions\/([^/]+)\/subagents$/)
    if (method === 'GET' && subagents) {
      return sendJson(req, res, 200, await upstream.getSessionSubagents(cleanSessionId(decodeURIComponent(subagents[1]))))
    }

    const subagentPrompt = pathname.match(/^\/sessions\/([^/]+)\/subagents\/([^/]+)\/prompt$/)
    if (method === 'POST' && subagentPrompt) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.promptSubagent(
        cleanSessionId(decodeURIComponent(subagentPrompt[1])),
        decodeURIComponent(subagentPrompt[2]),
        { text: typeof body?.text === 'string' ? body.text : '', delivery: body?.delivery === 'steer' ? 'steer' : 'queue' },
      ))
    }

    const subagentInterrupt = pathname.match(/^\/sessions\/([^/]+)\/subagents\/([^/]+)\/interrupt$/)
    if (method === 'POST' && subagentInterrupt) {
      return sendJson(req, res, 200, await upstream.interruptSubagent(
        cleanSessionId(decodeURIComponent(subagentInterrupt[1])),
        decodeURIComponent(subagentInterrupt[2]),
      ))
    }

    const todos = pathname.match(/^\/sessions\/([^/]+)\/todos$/)
    if (method === 'GET' && todos) {
      return sendJson(req, res, 200, await upstream.getSessionTodos(cleanSessionId(decodeURIComponent(todos[1]))))
    }

    const goal = pathname.match(/^\/sessions\/([^/]+)\/goal$/)
    if (method === 'GET' && goal) {
      return sendJson(req, res, 200, await upstream.getSessionGoal(cleanSessionId(decodeURIComponent(goal[1]))))
    }

    const commands = pathname.match(/^\/sessions\/([^/]+)\/commands$/)
    if (method === 'GET' && commands) {
      return sendJson(req, res, 200, await upstream.listSessionCommands(cleanSessionId(decodeURIComponent(commands[1]))))
    }
    if (method === 'POST' && commands) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.executeSessionCommand(
        cleanSessionId(decodeURIComponent(commands[1])),
        typeof body?.line === 'string' ? body.line : '',
      ))
    }

    const queueItem = pathname.match(/^\/sessions\/([^/]+)\/queue\/([^/]+)$/)
    if (method === 'POST' && queueItem) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.updateQueue(
        cleanSessionId(decodeURIComponent(queueItem[1])),
        decodeURIComponent(queueItem[2]),
        body,
      ))
    }

    const timeline = pathname.match(/^\/sessions\/([^/]+)\/timeline$/)
    if (method === 'GET' && timeline) {
      return sendJson(req, res, 200, await upstream.readTimeline(decodeURIComponent(timeline[1]), {
        maxMessages: parseSeq(url, 'maxMessages'),
        beforeSeq: parseSeq(url, 'beforeSeq'),
        throughSeq: parseSeq(url, 'throughSeq'),
        ...addressOptions(url),
      }))
    }

    const follow = pathname.match(/^\/sessions\/([^/]+)\/follow$/)
    if (method === 'GET' && follow) {
      const sessionId = decodeURIComponent(follow[1])
      const stream = startSse(req, res)
      // 长连接也必须响应退出、令牌轮换和心跳同步的设备撤销。
      const recheck = access && setInterval(() => {
        if (!access.check(req, { remote: viaProxy }).ok) {
          stream.close()
          res.end()
        }
      }, 5_000)
      recheck?.unref()
      try {
        for await (const frame of upstream.followSession(sessionId, {
          maxMessages: parseSeq(url, 'maxMessages'),
          activate: url.searchParams.get('activate') !== '0',
          signal: stream.signal,
          ...addressOptions(url),
        })) {
          stream.send(frame.event, frame.data)
        }
      } catch (error) {
        if (!stream.signal.aborted) stream.send('error', JSON.stringify({
          code: error instanceof GatewayError ? error.code : 'stream_error',
          message: error instanceof Error ? error.message : String(error),
        }))
      } finally {
        if (recheck) clearInterval(recheck)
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

    // 停止语义 B：bridge 先中断子代理再取消父轮。
    const stop = pathname.match(/^\/sessions\/([^/]+)\/stop$/)
    if (method === 'POST' && stop) {
      return sendJson(req, res, 200, await upstream.stopSession(
        cleanSessionId(decodeURIComponent(stop[1])),
      ))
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

    if (method === 'GET' && pathname === '/attentions') {
      return sendJson(req, res, 200, await upstream.listAttentions())
    }

    const attentionAnswer = pathname.match(/^\/attentions\/([^/]+)\/answer$/)
    if (method === 'POST' && attentionAnswer) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.answerAttention(
        decodeURIComponent(attentionAnswer[1]),
        body.answers,
      ))
    }

    const attentionDecide = pathname.match(/^\/attentions\/([^/]+)\/decide$/)
    if (method === 'POST' && attentionDecide) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.decideAttention(
        decodeURIComponent(attentionDecide[1]),
        body.decision,
      ))
    }

    if (method === 'GET' && pathname === '/questions') {
      return sendJson(req, res, 200, await upstream.listQuestions())
    }

    const questionAnswer = pathname.match(/^\/questions\/([^/]+)\/answer$/)
    if (method === 'POST' && questionAnswer) {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.answerQuestion(
        decodeURIComponent(questionAnswer[1]),
        body.answers,
      ))
    }

    if (method === 'POST' && pathname === '/mode') {
      const body = await readJson(req, upstream)
      return sendJson(req, res, 200, await upstream.setMode(body.mode))
    }

    return sendError(req, res, 404, 'not_found', '未知路径')
  } catch (error) {
    if (res.headersSent) return
    if (error instanceof GatewayError) return sendError(req, res, error.status, error.code, error.message)
    return sendError(req, res, 500, 'internal_error', error instanceof Error ? error.message : String(error))
  }
}

export { MAX_BODY_BYTES }
