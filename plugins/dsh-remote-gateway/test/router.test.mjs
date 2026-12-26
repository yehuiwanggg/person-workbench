import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { request as httpRequest } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { handleRequest, PREFIX } from '../lib/router.js'
import { GatewayAccess } from '../lib/access.js'
import { GatewayError } from '../lib/errors.js'

function fakeUpstream(overrides = {}) {
  const calls = []
  return {
    calls,
    health: async () => ({ ok: true, plugin: 'dsh-remote-bridge', version: '0.2.0' }),
    listSessions: async () => ({ ok: true, items: [{ sessionId: 's1', title: '一个会话' }] }),
    createSession: async (options) => ({ ok: true, sessionId: 's2', workspaceId: options.workspaceId }),
    getSessionState: async (sessionId) => ({ ok: true, sessionId, running: false }),
    readTimeline: async (sessionId, options) => ({ ok: true, sessionId, options, items: [] }),
    promptSession: async (sessionId, options) => {
      calls.push({ kind: 'prompt', sessionId, options })
      return { ok: true, accepted: true, requestId: options.requestId }
    },
    cancelSession: async (sessionId) => ({ ok: true, sessionId, accepted: true }),
    stopSession: async (sessionId) => ({ ok: true, sessionId, accepted: true, interrupted: 0 }),
    modelCatalog: async () => ({ ok: true, groups: [] }),
    listAttentions: async () => ({ ok: true, items: [{ id: 'a1', kind: 'question', status: 'pending' }] }),
    getSessionGoal: async (sessionId) => ({
      ok: true,
      sessionId,
      goal: { objective: '接完 MQTT 告警', phase: 'active', roundsStarted: 1 },
    }),
    listSessionCommands: async (sessionId) => ({
      ok: true,
      sessionId,
      commands: [{ name: 'goal', description: 'Set or view the goal' }],
    }),
    executeSessionCommand: async (sessionId, line) => {
      calls.push({ kind: 'command', sessionId, line })
      return { ok: true, sessionId, accepted: true, commandId: 'cmd-1' }
    },
    answerAttention: async (attentionId, answers) => ({ ok: true, attentionId, answers }),
    decideAttention: async (attentionId, decision) => ({ ok: true, attentionId, decision }),
    listQuestions: async () => ({ ok: true, items: [] }),
    answerQuestion: async (callId, answers) => ({ ok: true, callId, answers }),
    setMode: async (mode) => ({ ok: true, mode }),
    getWorkbenchState: async () => ({ ok: true, projects: [], servers: [], jobs: [] }),
    workbenchAction: async (body) => {
      calls.push({ kind: 'workbench-action', body })
      return { ok: true, action: body.action, id: body.id }
    },
    getWorkbenchLogs: async (query) => {
      calls.push({ kind: 'workbench-logs', query })
      return { ok: true, lines: [] }
    },
    getSessionChangesDiff: async (sessionId, seq, index) => ({
      ok: true, sessionId, seq, index, kind: 'text', hunks: [],
    }),
    getWorkbenchState: async () => ({
      ok: true,
      projects: [],
      servers: [{ id: 'p1', port: 5173, status: 'running' }],
      jobs: [],
    }),
    promptSubagent: async (parentId, childId, body) => {
      calls.push({ kind: 'subagent-prompt', parentId, childId, body })
      return { ok: true, accepted: true, messageId: 'msg-1' }
    },
    interruptSubagent: async (parentId, childId) => {
      calls.push({ kind: 'subagent-interrupt', parentId, childId })
      return { ok: true, accepted: true }
    },
    listSchedules: async () => ({ ok: true, items: [{ id: 'sch-1' }] }),
    createSchedule: async (body) => {
      calls.push({ kind: 'schedule-create', body })
      return { ok: true, schedule: { id: 'sch-2', ...body } }
    },
    updateSchedule: async (id, body) => {
      calls.push({ kind: 'schedule-update', id, body })
      return { ok: true, schedule: { id, ...body } }
    },
    deleteSchedule: async (id) => {
      calls.push({ kind: 'schedule-delete', id })
      return { ok: true, deleted: true }
    },
    transcribeSpeech: async (body) => {
      calls.push({ kind: 'speech', body })
      return { ok: true, text: '你好世界' }
    },
    async *followSession(sessionId, options) {
      calls.push({ kind: 'follow', sessionId, options })
      yield { event: 'snapshot', data: JSON.stringify({ type: 'snapshot', sessionId }) }
    },
    async readBody(request) {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      if (chunks.length === 0) return null
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    },
    ...overrides,
  }
}

async function withServer(upstream, callback, access = null) {
  const server = createServer((req, res) => {
    void handleRequest(req, res, upstream, access)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await callback({ port })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('health 返回网关和桥的可用性', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`)
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.gateway, '0.1.1')
    assert.equal(body.bridge.available, true)
    assert.equal(body.bridge.health.version, '0.2.0')
  })
})

test('只允许白名单浏览器来源', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const denied = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`, {
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(denied.status, 403)
    // 默认不再放行任意 localhost dev 端口：本机页面不能直接驱动 Agent。
    const devOrigin = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`, {
      headers: { Origin: 'http://localhost:5173' },
    })
    assert.equal(devOrigin.status, 403)
    const allowed = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`, {
      headers: { Origin: 'capacitor://localhost' },
    })
    assert.equal(allowed.status, 200)
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'capacitor://localhost')
  })
})

test('OPTIONS 预检返回 204 和 CORS 头', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/prompt`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5174',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,idempotency-key',
      },
    })
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5174')
    assert.match(response.headers.get('access-control-allow-headers') ?? '', /Idempotency-Key/i)
  })
})

test('局域网令牌缺失时仍放行 CORS 预检', async () => {
  const access = {
    isLanEnabled: () => true,
    check: () => ({ ok: false, status: 401, code: 'unauthorized', message: '局域网访问令牌无效' }),
  }
  await withServer(fakeUpstream(), async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/prompt`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5174',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,authorization',
      },
    })
    assert.equal(response.status, 204)
    assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5174')
    assert.match(response.headers.get('access-control-allow-headers') ?? '', /Authorization/i)
  }, access)
})

test('会话列表和状态代理到桥', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const list = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions`)
    assert.equal(list.status, 200)
    const listBody = await list.json()
    assert.equal(listBody.items[0].sessionId, 's1')

    const state = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/state`)
    assert.equal(state.status, 200)
    assert.equal((await state.json()).running, false)
  })
})

test('设备页路由代理工作台状态、动作与日志', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const state = await fetch(`http://127.0.0.1:${port}${PREFIX}/workbench/state`)
    assert.equal(state.status, 200)
    assert.equal((await state.json()).servers[0].status, 'running')

    const action = await fetch(`http://127.0.0.1:${port}${PREFIX}/workbench/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'restart', id: 'p1' }),
    })
    assert.equal(action.status, 200)
    assert.deepEqual(upstream.calls.find((call) => call.kind === 'workbench-action').body, { action: 'restart', id: 'p1' })

    const logs = await fetch(`http://127.0.0.1:${port}${PREFIX}/workbench/logs?id=p1&cursor=5`)
    assert.equal(logs.status, 200)
    assert.deepEqual(upstream.calls.find((call) => call.kind === 'workbench-logs').query, {
      id: 'p1', from: '', generation: '', cursor: '5',
    })
  })
})

test('文件对比路由代理到桥并拒绝非法序号', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const ok = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/changes/3/diff/1`)
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).index, 1)

    const bad = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/changes/-1/diff/1`)
    assert.equal(bad.status, 400)
  })
})

test('子智能体续聊与中断代理到桥', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const prompt = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/subagents/c1/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '继续', delivery: 'steer' }),
    })
    assert.equal(prompt.status, 200)
    assert.equal((await prompt.json()).messageId, 'msg-1')
    assert.deepEqual(upstream.calls.find((call) => call.kind === 'subagent-prompt').body, { text: '继续', delivery: 'steer' })

    const stop = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/subagents/c1/interrupt`, { method: 'POST' })
    assert.equal(stop.status, 200)
    assert.equal(upstream.calls.find((call) => call.kind === 'subagent-interrupt').childId, 'c1')
  })
})

test('短时预览只允许打开正在运行的服务端口', async () => {
  const upstream = fakeUpstream()
  const preview = {
    opened: [],
    async open(input) {
      this.opened.push(input)
      return { token: 'tok', expiresAt: 123, ttlSec: 600, urls: ['http://192.168.1.2:8793/_open/tok'] }
    },
  }
  const server = createServer((req, res) => {
    void handleRequest(req, res, upstream, null, preview)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const ok = await fetch(`http://127.0.0.1:${port}${PREFIX}/preview/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ port: 5173, ttlSec: 600 }),
    })
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).token, 'tok')
    assert.deepEqual(preview.opened[0], { port: 5173, ttlSec: 600 })

    const notRunning = await fetch(`http://127.0.0.1:${port}${PREFIX}/preview/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ port: 8080 }),
    })
    assert.equal(notRunning.status, 409)
    assert.equal((await notRunning.json()).error.code, 'preview_not_running')

    const badPort = await fetch(`http://127.0.0.1:${port}${PREFIX}/preview/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ port: 0 }),
    })
    assert.equal(badPort.status, 400)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('定时任务路由代理到桥', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const list = await fetch(`http://127.0.0.1:${port}${PREFIX}/schedules`)
    assert.equal(list.status, 200)
    assert.equal((await list.json()).items[0].id, 'sch-1')

    const created = await fetch(`http://127.0.0.1:${port}${PREFIX}/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 's1', prompt: '写日报', kind: 'daily', time: '09:00' }),
    })
    assert.equal(created.status, 201)
    assert.equal(upstream.calls.find((call) => call.kind === 'schedule-create').body.prompt, '写日报')

    const paused = await fetch(`http://127.0.0.1:${port}${PREFIX}/schedules/sch-2`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pause' }),
    })
    assert.equal(paused.status, 200)
    assert.equal(upstream.calls.find((call) => call.kind === 'schedule-update').body.action, 'pause')

    const removed = await fetch(`http://127.0.0.1:${port}${PREFIX}/schedules/sch-2`, { method: 'DELETE' })
    assert.equal(removed.status, 200)
    assert.equal(upstream.calls.find((call) => call.kind === 'schedule-delete').id, 'sch-2')
  })
})

test('语音转写路由代理到桥', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/speech/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: 'AAAA', format: 'aac' }),
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).text, '你好世界')
    assert.equal(upstream.calls.find((call) => call.kind === 'speech').body.format, 'aac')
  })
})

test('prompt 透传 Idempotency-Key 并返回 202', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'req-1' },
      body: JSON.stringify({ content: [{ type: 'text', text: '你好' }], mode: 'queue' }),
    })
    assert.equal(response.status, 202)
    const body = await response.json()
    assert.equal(body.requestId, 'req-1')
    assert.equal(upstream.calls[0].options.requestId, 'req-1')
  })
})

test('prompt 拒绝非对象请求体', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['not-an-object']),
    })
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, 'bad_request')
  })
})

test('follow 把桥的 SSE 帧转发给客户端', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/follow?maxMessages=5`)
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.match(text, /event: snapshot/)
    assert.match(text, /"sessionId":"s1"/)
    assert.equal(upstream.calls.find((call) => call.kind === 'follow').options.maxMessages, 5)
  })
})

test('问题队列、答案和 bridge 模式都代理到本地桥', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const attentions = await fetch(`http://127.0.0.1:${port}${PREFIX}/attentions`)
    assert.equal(attentions.status, 200)
    assert.equal((await attentions.json()).items[0].id, 'a1')

    const answers = [{ id: 'q1', selected: ['先出设计稿'] }]
    const answered = await fetch(`http://127.0.0.1:${port}${PREFIX}/attentions/a1/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers }),
    })
    assert.equal(answered.status, 200)
    assert.deepEqual((await answered.json()).answers, answers)

    const decided = await fetch(`http://127.0.0.1:${port}${PREFIX}/attentions/a1/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'allow' }),
    })
    assert.equal(decided.status, 200)
    assert.equal((await decided.json()).decision, 'allow')

    const mode = await fetch(`http://127.0.0.1:${port}${PREFIX}/mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'bridge' }),
    })
    assert.equal(mode.status, 200)
    assert.equal((await mode.json()).mode, 'bridge')
  })
})

test('桥不可用时 health 仍返回 200，业务接口返回 503', async () => {
  const upstream = fakeUpstream({
    health: async () => { throw new GatewayError(503, 'bridge_unavailable', '未就绪') },
    listSessions: async () => { throw new GatewayError(503, 'bridge_unavailable', '未就绪') },
  })
  await withServer(upstream, async ({ port }) => {
    const health = await fetch(`http://127.0.0.1:${port}${PREFIX}/health`)
    assert.equal(health.status, 200)
    assert.equal((await health.json()).bridge.available, false)

    const sessions = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions`)
    assert.equal(sessions.status, 503)
    assert.equal((await sessions.json()).error.code, 'bridge_unavailable')
  })
})

/** 原生客户端没有 Origin/Sec-Fetch，用裸 http 请求模拟（fetch 会自动带 sec-fetch-mode）。 */
function nativeGet(port, path) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method: 'GET' }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    request.on('error', reject)
    request.end()
  })
}

test('中继转发的请求按远端校验，关闭局域网也不能靠回环绕过令牌', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-access-'))
  const access = new GatewayAccess(dir)
  await withServer(
    fakeUpstream(),
    async ({ port }) => {
      assert.equal(await nativeGet(port, `${PREFIX}/sessions`), 200)

      const relayed = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions`, {
        headers: { 'x-pw-proxy': 'relay' },
      })
      assert.equal(relayed.status, 401)
    },
    access,
  )
})

test('stop 转发到桥的停止路由', async () => {
  await withServer(fakeUpstream(), async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/stop`, { method: 'POST' })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.accepted, true)
  })
})

test('goal 与命令列表/执行都代理到桥', async () => {
  const upstream = fakeUpstream()
  await withServer(upstream, async ({ port }) => {
    const goal = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/goal`)
    assert.equal(goal.status, 200)
    const goalBody = await goal.json()
    assert.equal(goalBody.goal.objective, '接完 MQTT 告警')

    const listed = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/commands`)
    assert.equal(listed.status, 200)
    assert.deepEqual((await listed.json()).commands.map((item) => item.name), ['goal'])

    const executed = await fetch(`http://127.0.0.1:${port}${PREFIX}/sessions/s1/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ line: '/goal 接完 MQTT 告警' }),
    })
    assert.equal(executed.status, 200)
    const executedBody = await executed.json()
    assert.equal(executedBody.accepted, true)
    assert.deepEqual(upstream.calls.at(-1), { kind: 'command', sessionId: 's1', line: '/goal 接完 MQTT 告警' })
  })
})
