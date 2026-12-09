import assert from 'node:assert/strict'
import test from 'node:test'

import { RemoteBridge } from '../lib/bridge.js'

function fakeHost({ sessions = [], records = [], onAnswer = async () => true } = {}) {
  const listeners = new Map()
  const answerCalls = []
  const services = {
    approval: { request: async () => 'unavailable' },
    userQuestions: {
      answer: async (agent, callId, answer) => {
        answerCalls.push({ agent, callId, answer })
        return onAnswer(agent, callId, answer)
      },
    },
    workspaceRegistry: { list: () => [] },
    sessionController: {
      list: async () => ({ items: sessions }),
      events: async () => ({ records, hasMore: false, cursor: 3 }),
    },
  }
  const ctx = {
    on(name, handler, options) {
      listeners.set(name, { handler, options })
      return () => listeners.delete(name)
    },
    get(name) {
      return services[name]
    },
  }
  return { ctx, listeners, services, answerCalls }
}

test('health 报告服务和模式', () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  bridge.start()
  const health = bridge.health()
  assert.equal(health.ok, true)
  assert.equal(health.mode, 'passthrough')
  assert.equal(health.services.sessionController, true)
  assert.equal(health.services.approval, true)
  bridge.dispose()
})

test('listSessions 映射标题和运行态', async () => {
  const { ctx } = fakeHost({
    sessions: [
      {
        sessionId: 'session-a',
        cwd: 'D:\\work\\a',
        running: true,
        blank: false,
        agentAvailable: true,
        updatedAt: 123,
        projections: { values: { title: '修登录' } },
      },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const items = await bridge.listSessions()
  assert.deepEqual(items, [
    {
      id: 'session-a',
      title: '修登录',
      cwd: 'D:\\work\\a',
      running: true,
      blank: false,
      agentAvailable: true,
      updatedAt: 123,
      parentSessionId: undefined,
    },
  ])
  bridge.dispose()
})

test('readTimeline 把消息和审批归一成 item', async () => {
  const { ctx } = fakeHost({
    records: [
      { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { content: '帮我看一下' } } },
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 2,
          time: 2,
          data: { content: [{ type: 'text', text: '好' }, { type: 'image' }] },
        },
      },
      { type: 'event', event: { type: 'approval/asked', seq: 3, time: 3, data: { toolName: 'bash' } } },
      { type: 'gap', seq: 4 },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const page = await bridge.readTimeline('session-a', { maxMessages: 10 })
  assert.equal(page.sessionId, 'session-a')
  assert.equal(page.cursor, 3)
  assert.equal(page.hasMore, false)
  assert.deepEqual(page.items.map((item) => item.kind), ['user', 'assistant', 'approval'])
  assert.equal(page.items[1].images, 1)
  assert.equal(page.items[2].status, 'pending')
  bridge.dispose()
})

test('passthrough 不抢审批，直接委派桌面', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'passthrough' })
  bridge.start()
  let called = 0
  const outcome = await listeners.get('approval/request').handler(
    { toolName: 'bash', agent: { session: { id: 'session-a' } } },
    async () => {
      called += 1
      return 'allowed-once'
    },
  )
  assert.equal(outcome, 'allowed-once')
  assert.equal(called, 1)
  assert.equal(listeners.get('approval/request').options.prepend, true)
  bridge.dispose()
})

test('bridge 模式等待当前 owner 决定，重复决定不再改结果', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge', attentionTimeoutMs: 1000 })
  bridge.start()
  let desktopCalls = 0
  const pending = listeners.get('approval/request').handler(
    { toolName: 'bash', agent: { session: { id: 'session-a' } } },
    async () => {
      desktopCalls += 1
      return 'allowed-once'
    },
  )
  const [attention] = bridge.attentions.list()
  assert.equal(attention.status, 'pending')
  assert.equal(attention.owner, 'bridge')
  const first = bridge.attentions.decide(attention.id, 'allow', 'bridge')
  assert.equal(first.ok, true)
  const second = bridge.attentions.decide(attention.id, 'reject', 'bridge')
  assert.equal(second.code, 'settled')
  assert.equal(await pending, 'allowed-once')
  assert.equal(desktopCalls, 0)
  bridge.dispose()
})

test('bridge 模式超时 fail-closed，不落成 allow', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge', attentionTimeoutMs: 20, unref: false })
  bridge.start()
  const pending = listeners.get('approval/request').handler(
    { toolName: 'bash', agent: { session: { id: 'session-a' } } },
    async () => 'allowed-once',
  )
  assert.equal(await pending, 'unavailable')
  const [attention] = bridge.attentions.list()
  assert.equal(attention.status, 'expired')
  bridge.dispose()
})

test('dispose 卸载监听并清空 pending', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge' })
  bridge.start()
  const pending = listeners.get('approval/request').handler(
    { toolName: 'bash', agent: { session: { id: 'session-a' } } },
    async () => 'allowed-once',
  )
  assert.equal(bridge.attentions.pendingCount(), 1)
  bridge.dispose()
  assert.equal(listeners.size, 0)
  assert.equal(await pending, 'cancelled')
})

test('passthrough 不抢提问，交给桌面', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'passthrough' })
  bridge.start()
  let called = 0
  const answer = await listeners.get('user-questions/request').handler(
    { questions: [{ id: 'q1', question: '选哪个？' }] },
    async () => {
      called += 1
      return { answers: [{ id: 'q1', selected: ['A'] }] }
    },
  )
  assert.equal(called, 1)
  assert.deepEqual(answer, { answers: [{ id: 'q1', selected: ['A'] }] })
  assert.equal(listeners.get('user-questions/request').options.prepend, true)
  bridge.dispose()
})

test('bridge 模式收集提问答案，不调桌面', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge' })
  bridge.start()
  let desktopCalls = 0
  const pending = listeners.get('user-questions/request').handler(
    {
      questions: [
        {
          id: 'q1',
          question: '选哪个？',
          options: [{ label: 'A' }, { label: 'B' }],
          multiSelect: false,
        },
      ],
      agent: { session: { id: 'session-a' } },
    },
    async () => {
      desktopCalls += 1
      return { answers: [{ id: 'q1', selected: ['B'] }] }
    },
  )
  const [attention] = bridge.attentions.list()
  assert.equal(attention.kind, 'question')
  assert.equal(attention.status, 'pending')
  assert.equal(attention.questions[0].id, 'q1')
  const result = bridge.answerAttention(attention.id, [{ id: 'q1', selected: ['A'] }])
  assert.equal(result.ok, true)
  assert.deepEqual(await pending, { answers: [{ id: 'q1', selected: ['A'] }] })
  assert.equal(desktopCalls, 0)
  bridge.dispose()
})

test('非法答案不结算，改对后可继续回答', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge' })
  bridge.start()
  const pending = listeners.get('user-questions/request').handler(
    {
      questions: [{ id: 'q1', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }],
      agent: { session: { id: 'session-a' } },
    },
    async () => ({ answers: [{ id: 'q1', selected: ['A'] }] }),
  )
  const [attention] = bridge.attentions.list()
  const bad = bridge.answerAttention(attention.id, [{ id: 'q1', selected: ['X'] }])
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'invalid_answer')
  assert.equal(bridge.attentions.get(attention.id).status, 'pending')
  const good = bridge.answerAttention(attention.id, [{ id: 'q1', selected: ['B'] }])
  assert.equal(good.ok, true)
  assert.deepEqual(await pending, { answers: [{ id: 'q1', selected: ['B'] }] })
  bridge.dispose()
})

test('timed 提问超时后保留 continued，可补答一次', async () => {
  const { ctx, listeners, answerCalls } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge' })
  bridge.start()
  const controller = new AbortController()
  const pending = listeners.get('user-questions/request').handler(
    {
      questions: [{ id: 'q1', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] }],
      agent: { session: { id: 'session-a' } },
      wait: { callId: 'call-1', timed: true },
      signal: controller.signal,
    },
    async () => ({ answers: [{ id: 'q1', selected: ['A'] }] }),
  )
  const timeout = new Error('timed out')
  timeout.code = 'ASK_TIMED_OUT'
  controller.abort(timeout)
  await assert.rejects(pending, (error) => error === timeout)
  assert.equal(bridge.listContinued().length, 1)
  const result = await bridge.answerContinued('call-1', [{ id: 'q1', selected: ['B'] }])
  assert.equal(result.ok, true)
  assert.equal(answerCalls.length, 1)
  assert.equal(answerCalls[0].callId, 'call-1')
  assert.deepEqual(answerCalls[0].answer, { answers: [{ id: 'q1', selected: ['B'] }] })
  assert.equal(bridge.listContinued().length, 0)
  const again = await bridge.answerContinued('call-1', [{ id: 'q1', selected: ['B'] }])
  assert.equal(again.code, 'not_continued')
  bridge.dispose()
})

test('dispose 时未回答的提问 reject，不把字符串当答案', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge' })
  bridge.start()
  const pending = listeners.get('user-questions/request').handler(
    { questions: [{ id: 'q1', question: '选哪个？' }], agent: { session: { id: 'session-a' } } },
    async () => ({ answers: [{ id: 'q1', selected: ['A'] }] }),
  )
  assert.equal(bridge.attentions.pendingCount(), 1)
  bridge.dispose()
  await assert.rejects(pending, /bridge disposed/)
})

test('多题/多选/自定义答案按 DSH 结构返回，缺题不结算', async () => {
  const { ctx, listeners } = fakeHost()
  const bridge = new RemoteBridge(ctx, { mode: 'bridge' })
  bridge.start()
  const pending = listeners.get('user-questions/request').handler(
    {
      questions: [
        {
          id: 'q1',
          question: '选哪些？',
          options: [{ label: 'A' }, { label: 'B' }],
          multiSelect: true,
          intent: { kind: 'plan-review', approve: 'A' },
        },
        { id: 'q2', question: '补充说明？' },
      ],
      agent: { session: { id: 'session-a' } },
    },
    async () => ({ answers: [] }),
  )
  const [attention] = bridge.attentions.list()
  assert.deepEqual(attention.questions[0].intent, { kind: 'plan-review', approve: 'A' })
  const missing = bridge.answerAttention(attention.id, [{ id: 'q1', selected: ['A', 'B'] }])
  assert.equal(missing.ok, false)
  assert.match(missing.message, /q2/)
  const answer = bridge.answerAttention(attention.id, [
    { id: 'q1', selected: ['A', 'B'] },
    { id: 'q2', selected: [], custom: '就这些' },
  ])
  assert.equal(answer.ok, true)
  assert.deepEqual(await pending, {
    answers: [
      { id: 'q1', selected: ['A', 'B'] },
      { id: 'q2', selected: [], custom: '就这些' },
    ],
  })
  bridge.dispose()
})