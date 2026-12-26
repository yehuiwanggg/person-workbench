import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'

import { handleRequest } from '../lib/router.js'

function fakeBridge() {
  const calls = []
  return {
    controlToken: 'test-token',
    calls,
    health: () => ({ ok: true, plugin: 'dsh-remote-bridge' }),
    listSessions: async () => [],
    getSessionState: async (sessionId) => ({ sessionId, running: false }),
    promptSession: async (sessionId, options) => {
      calls.push({ sessionId, options })
      return { accepted: true, requestId: options.requestId }
    },
    cancelSession: async (sessionId) => {
      calls.push({ sessionId, cancel: true })
      return { accepted: true }
    },
    stopSession: async (sessionId) => {
      calls.push({ sessionId, stop: true })
      return { accepted: true, interrupted: 0 }
    },
    modelCatalog: async () => ({ default: null, groups: [] }),
    getSessionGoal: async (sessionId) => ({
      sessionId,
      goal: { objective: '接完 MQTT 告警', phase: 'active', roundsStarted: 2 },
    }),
    listSessionCommands: async (sessionId) => ({
      sessionId,
      commands: [{ name: 'goal', description: 'Set or view the goal' }, { name: 'plan', description: 'Enter plan mode' }],
    }),
    executeSessionCommand: async (sessionId, line) => {
      calls.push({ sessionId, line })
      return { sessionId, accepted: true, commandId: 'cmd-1' }
    },
    async *followSession() {
      yield { type: 'snapshot', sessionId: 's1', cursor: 1, hasMore: false, items: [] }
      yield { type: 'event', sessionId: 's1', item: { seq: 1, kind: 'assistant', text: 'ok' } }
    },
    getWorkbenchState: async () => ({ ok: true, projects: [], servers: [], jobs: [] }),
    workbenchAction: async (body) => {
      calls.push({ kind: 'workbench-action', body })
      return { ok: true, action: body.action }
    },
    getWorkbenchLogs: async (query) => ({ ok: true, lines: [], cursor: 0, query }),
    getSessionChangesDiff: async (sessionId, seq, index) => ({
      kind: 'text', path: 'src/a.ts', display: 'src/a.ts', before: true, after: true, hunks: [], coarse: false,
      sessionId, seq, index,
    }),
    listSchedules: () => [{ id: 'sch-1', sessionId: 's1', title: '日报', prompt: '写日报', kind: 'daily', time: '09:00' }],
    createSchedule: (input) => {
      calls.push({ kind: 'schedule-create', input })
      return { id: 'sch-2', ...input }
    },
    updateSchedule: async (id, input) => {
      calls.push({ kind: 'schedule-update', id, input })
      return { id, ...input }
    },
    deleteSchedule: (id) => {
      calls.push({ kind: 'schedule-delete', id })
      return { deleted: true }
    },
    transcribeSpeech: async (input) => {
      calls.push({ kind: 'speech', input })
      return { text: '你好世界', audioSeconds: 1.2, inferenceSeconds: 0.4 }
    },
    promptSubagent: async (parentId, childId, input) => {
      calls.push({ kind: 'subagent-prompt', parentId, childId, input })
      return { accepted: true, messageId: 'msg-1' }
    },
    interruptSubagent: async (parentId, childId) => {
      calls.push({ kind: 'subagent-interrupt', parentId, childId })
      return { accepted: true }
    },
    attentions: { list: () => [], decide: () => ({ ok: false, code: 'not_found' }), transfer: () => ({ ok: false, code: 'not_found' }) },
  }
}

async function withServer(run) {
  const bridge = fakeBridge()
  const server = createServer((req, res) => handleRequest(req, res, bridge))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await run({ port, bridge })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function auth(token) {
  return { Authorization: `Bearer ${token}` }
}

test('控制文件 token 是硬门槛', async () => {
  await withServer(async ({ port }) => {
    const denied = await fetch(`http://127.0.0.1:${port}/remote-bridge/health`)
    assert.equal(denied.status, 401)
    const ok = await fetch(`http://127.0.0.1:${port}/remote-bridge/health`, { headers: auth('test-token') })
    assert.equal(ok.status, 200)
  })
})

test('设备页路由读取工作台状态、转发动作和日志查询', async () => {
  await withServer(async ({ port, bridge }) => {
    const state = await fetch(`http://127.0.0.1:${port}/remote-bridge/workbench/state`, { headers: auth('test-token') })
    assert.equal(state.status, 200)
    assert.deepEqual((await state.json()).projects, [])

    const action = await fetch(`http://127.0.0.1:${port}/remote-bridge/workbench/action`, {
      method: 'POST',
      headers: { ...auth('test-token'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'build', id: 'p1' }),
    })
    assert.equal(action.status, 200)
    assert.equal(bridge.calls.find((call) => call.kind === 'workbench-action').body.id, 'p1')

    const logs = await fetch(
      `http://127.0.0.1:${port}/remote-bridge/workbench/logs?id=p1&from=10&generation=g1&cursor=3`,
      { headers: auth('test-token') },
    )
    assert.equal(logs.status, 200)
    assert.deepEqual((await logs.json()).query, { id: 'p1', from: '10', generation: 'g1', cursor: '3' })
  })
})

test('文件对比路由校验参数并返回 diff', async () => {
  await withServer(async ({ port }) => {
    const ok = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/changes/7/diff/2`, {
      headers: auth('test-token'),
    })
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.equal(body.seq, 7)
    assert.equal(body.index, 2)
    assert.equal(body.kind, 'text')

    const bad = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/changes/x/diff/2`, {
      headers: auth('test-token'),
    })
    assert.equal(bad.status, 400)
  })
})

test('子智能体续聊与中断路由转发到桥', async () => {
  await withServer(async ({ port, bridge }) => {
    const prompt = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/subagents/c1/prompt`, {
      method: 'POST',
      headers: { ...auth('test-token'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '继续', delivery: 'queue' }),
    })
    assert.equal(prompt.status, 200)
    assert.equal((await prompt.json()).messageId, 'msg-1')
    assert.deepEqual(
      bridge.calls.find((call) => call.kind === 'subagent-prompt'),
      { kind: 'subagent-prompt', parentId: 's1', childId: 'c1', input: { text: '继续', delivery: 'queue' } },
    )

    const stop = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/subagents/c1/interrupt`, {
      method: 'POST',
      headers: auth('test-token'),
    })
    assert.equal(stop.status, 200)
    assert.equal((await stop.json()).accepted, true)
    assert.equal(bridge.calls.find((call) => call.kind === 'subagent-interrupt').childId, 'c1')
  })
})

test('DSH 领域错误保留 409 与原始错误码', async () => {
  await withServer(async ({ port, bridge }) => {
    bridge.updateQueue = async () => {
      const error = new Error('current turn no longer accepts steering')
      error.code = 'session/steer-unavailable'
      throw error
    }
    const response = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/queue/q1`, {
      method: 'POST',
      headers: { ...auth('test-token'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'steer' }),
    })
    assert.equal(response.status, 409)
    const body = await response.json()
    assert.equal(body.error.code, 'session/steer-unavailable')
  })
})

test('定时任务路由列出、创建、操作与删除', async () => {
  await withServer(async ({ port, bridge }) => {
    const headers = { ...auth('test-token'), 'Content-Type': 'application/json' }
    const list = await fetch(`http://127.0.0.1:${port}/remote-bridge/schedules`, { headers: auth('test-token') })
    assert.equal(list.status, 200)
    assert.equal((await list.json()).items[0].id, 'sch-1')

    const created = await fetch(`http://127.0.0.1:${port}/remote-bridge/schedules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId: 's1', prompt: '写周报', kind: 'daily', time: '18:00' }),
    })
    assert.equal(created.status, 201)
    assert.equal(bridge.calls.find((call) => call.kind === 'schedule-create').input.prompt, '写周报')

    const paused = await fetch(`http://127.0.0.1:${port}/remote-bridge/schedules/sch-2`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'pause' }),
    })
    assert.equal(paused.status, 200)
    assert.deepEqual(bridge.calls.find((call) => call.kind === 'schedule-update'), {
      kind: 'schedule-update', id: 'sch-2', input: { action: 'pause' },
    })

    const removed = await fetch(`http://127.0.0.1:${port}/remote-bridge/schedules/sch-2`, {
      method: 'DELETE',
      headers: auth('test-token'),
    })
    assert.equal(removed.status, 200)
    assert.equal(bridge.calls.find((call) => call.kind === 'schedule-delete').id, 'sch-2')
  })
})

test('语音转写路由转发音频并返回文本', async () => {
  await withServer(async ({ port, bridge }) => {
    const response = await fetch(`http://127.0.0.1:${port}/remote-bridge/speech/transcribe`, {
      method: 'POST',
      headers: { ...auth('test-token'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: 'AAAA', format: 'aac', language: 'zh' }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.text, '你好世界')
    assert.equal(bridge.calls.find((call) => call.kind === 'speech').input.format, 'aac')
  })
})

test('prompt 使用幂等键并返回 202', async () => {
  await withServer(async ({ port, bridge }) => {
    const response = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/prompt`, {
      method: 'POST',
      headers: { ...auth('test-token'), 'Content-Type': 'application/json', 'Idempotency-Key': 'req-9' },
      body: JSON.stringify({ content: [{ type: 'text', text: '继续' }], mode: 'steer' }),
    })
    assert.equal(response.status, 202)
    assert.deepEqual(bridge.calls[0], {
      sessionId: 's1',
      options: { content: [{ type: 'text', text: '继续' }], mode: 'steer', requestId: 'req-9' },
    })
  })
})

test('follow 以 SSE 返回快照和事件帧', async () => {
  await withServer(async ({ port }) => {
    const controller = new AbortController()
    const response = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/follow`, {
      headers: auth('test-token'),
      signal: controller.signal,
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') || '', /text\/event-stream/)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    while (!text.includes('event: event')) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    controller.abort()
    assert.match(text, /event: snapshot/)
    assert.match(text, /"kind":"assistant"/)
  })
})


test('stop 走停止语义 B 的路由', async () => {
  await withServer(async ({ port, bridge }) => {
    const response = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/stop`, {
      method: 'POST',
      headers: auth('test-token'),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.accepted, true)
    assert.deepEqual(bridge.calls.at(-1), { sessionId: 's1', stop: true })
  })
})

test('goal 路由返回当前目标', async () => {
  await withServer(async ({ port }) => {
    const response = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/goal`, { headers: auth('test-token') })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.goal.objective, '接完 MQTT 告警')
    assert.equal(body.goal.phase, 'active')
  })
})

test('commands 路由列出命令并转发执行', async () => {
  await withServer(async ({ port, bridge }) => {
    const listed = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/commands`, { headers: auth('test-token') })
    assert.equal(listed.status, 200)
    const list = await listed.json()
    assert.deepEqual(list.commands.map((item) => item.name), ['goal', 'plan'])

    const executed = await fetch(`http://127.0.0.1:${port}/remote-bridge/sessions/s1/commands`, {
      method: 'POST',
      headers: { ...auth('test-token'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ line: '/goal 接完 MQTT 告警' }),
    })
    assert.equal(executed.status, 200)
    const body = await executed.json()
    assert.equal(body.accepted, true)
    assert.deepEqual(bridge.calls.at(-1), { sessionId: 's1', line: '/goal 接完 MQTT 告警' })
  })
})
