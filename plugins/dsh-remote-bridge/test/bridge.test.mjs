import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { normalizeEvent, RemoteBridge, textOf } from '../lib/bridge.js'

function fakeHost({ sessions = [], records = [], frames = [], descendants = [], onAnswer = async () => true } = {}) {
  const listeners = new Map()
  const answerCalls = []
  const promptCalls = []
  const cancelCalls = []
  const interruptCalls = []
  const updateQueueCalls = []
  // listSessions 补 lastReplyAt 会调 events；记下每次请求，断言缓存/上限用。
  const eventCalls = []
  const services = {
    approval: { request: async () => 'unavailable' },
    userQuestions: {
      answer: async (agent, callId, answer) => {
        answerCalls.push({ agent, callId, answer })
        return onAnswer(agent, callId, answer)
      },
    },
    workspaceRegistry: { list: () => [] },
    attachments: {
      readImage: async (ref) => ({ ref, data: Uint8Array.from([1, 2, 3]) }),
    },
    workspaceChanges: {
      summary: (sessionId, seq) => ({
        turn: 1,
        cwd: 'D:\\\\work\\\\a',
        total: 2,
        added: 5,
        deleted: 2,
        files: [
          { path: 'src/a.ts', display: 'src/a.ts', added: 3, deleted: 1 },
          { path: 'src/b.ts', display: 'src/b.ts', added: 2, deleted: 1 },
        ],
      }),
    },
    subagents: {
      listDescendants: async () => descendants,
      interruptByUser: (childSessionId) => {
        interruptCalls.push(childSessionId)
        return { accepted: true }
      },
    },
    modelController: {
      catalog: async () => ({
        default: { provider: 'deepseek', model: 'chat' },
        routableProviders: ['deepseek'],
        groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'chat', name: 'Chat' }] }],
        failures: [],
      }),
    },
    sessionController: {
      list: async () => ({ items: sessions }),
      events: async (request) => {
        eventCalls.push(request)
        return { records, hasMore: false, cursor: 3 }
      },
      state: async () => ({
        cursor: 9,
        active: true,
        running: false,
        queue: [{ id: 'q1', placement: 'queued', content: [{ type: 'text', text: '排队' }] }],
        pendingInput: ['approval'],
      }),
      projections: async (request) => ({
        kind: 'sequenced',
        asOfSeq: 1,
        values: request.sessionId === 'child-1'
          ? { subagentTiming: { settledMs: 3000, lastTurnCompleted: true } }
          : {
            todos: [
              { content: '已完成的事', status: 'completed' },
              { content: '正在做的事', status: 'in_progress' },
              { content: '还没开始的事', status: 'pending' },
            ],
            subagentCatalog: [
              { id: 'child-1', createdAt: 1000, mode: 'continuable', label: '探索', name: 'explore' },
            ],
          },
      }),
      prompt: async (request) => {
        promptCalls.push(request)
        return { accepted: true }
      },
      cancel: async (request) => {
        cancelCalls.push(request)
        return { accepted: true }
      },
      updateQueue: async (request) => {
        updateQueueCalls.push(request)
        return { accepted: true }
      },
      follow: async function* () {
        for (const frame of frames) yield frame
      },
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
  return { ctx, listeners, services, answerCalls, promptCalls, cancelCalls, interruptCalls, updateQueueCalls, eventCalls }
}

test('health 报告服务和模式', () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  bridge.start()
  const health = bridge.health()
  assert.equal(health.ok, true)
  assert.equal(health.mode, 'passthrough')
  assert.equal(health.services.sessionController, true)
  assert.equal(health.services.modelCatalog, true)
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
      model: null,
      permission: null,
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
          type: 'user/message',
          seq: 2,
          time: 2,
          data: { content: '<system-reminder>宿主注入</system-reminder>' },
        },
      },
      {
        type: 'event',
        event: {
          type: 'user/message',
          seq: 3,
          time: 3,
          data: { content: '<hindsight_page_refresh>宿主记忆提示</hindsight_page_refresh>' },
        },
      },
      {
        type: 'event',
        event: {
          type: 'user/message',
          seq: 4,
          time: 4,
          data: { content: '【工作台运行提示】宿主项目说明' },
        },
      },
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 5,
          time: 5,
          data: { message: { content: [{ type: 'text', text: '好' }, { type: 'image' }] } },
        },
      },
      { type: 'event', event: { type: 'approval/asked', seq: 6, time: 6, data: { toolName: 'bash' } } },
      { type: 'gap', seq: 7 },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const page = await bridge.readTimeline('session-a', { maxMessages: 10 })
  assert.equal(page.sessionId, 'session-a')
  assert.equal(page.cursor, 3)
  assert.equal(page.hasMore, false)
  assert.deepEqual(page.items.map((item) => item.kind), ['user', 'assistant', 'approval'])
  assert.equal(page.items[1].text, '好\n[图片]')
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

test('sessionView 带出模型选择，切模型后取 next', async () => {
  const { ctx } = fakeHost({
    sessions: [{
      sessionId: 's1',
      updatedAt: 1,
      projections: { values: { title: 'T', modelSelection: { lastUsed: { provider: 'a', model: 'old' }, next: { provider: 'b', model: 'new', reasoningEffort: 'high' } } } },
    }],
  })
  const bridge = new RemoteBridge(ctx)
  const [item] = await bridge.listSessions()
  assert.deepEqual(item.model, { provider: 'b', model: 'new', reasoningEffort: 'high' })
  bridge.dispose()
})

test('getSessionState 归一队列表和 pendingInput', async () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  const state = await bridge.getSessionState('s1')
  assert.equal(state.cursor, 9)
  assert.equal(state.active, true)
  assert.deepEqual(state.pendingInput, ['approval'])
  assert.equal(state.queue[0].id, 'q1')
  bridge.dispose()
})

test('promptSession 校验内容并传 requestId/mode', async () => {
  const { ctx, promptCalls } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  const result = await bridge.promptSession('s1', {
    content: [{ type: 'text', text: '继续' }],
    mode: 'steer',
    requestId: 'req-1',
  })
  assert.equal(result.accepted, true)
  assert.equal(promptCalls[0].requestId, 'req-1')
  assert.equal(promptCalls[0].mode, 'steer')
  assert.deepEqual(promptCalls[0].content, [{ type: 'text', text: '继续' }])
  await assert.rejects(
    bridge.promptSession('s1', { content: [{ type: 'image', data: 'x' }] }),
    (error) => error.code === 'attachments_unsupported',
  )
  await assert.rejects(bridge.promptSession('s1', { content: [] }), /content 必须是非空数组/)
  bridge.dispose()
})

test('cancelSession 转发到 DSH', async () => {
  const { ctx, cancelCalls } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  assert.deepEqual(await bridge.cancelSession('s1'), { accepted: true })
  assert.deepEqual(cancelCalls, [{ sessionId: 's1' }])
  bridge.dispose()
})

test('modelCatalog 归一 provider 分组', async () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  const catalog = await bridge.modelCatalog()
  assert.deepEqual(catalog.default, { provider: 'deepseek', model: 'chat' })
  assert.equal(catalog.groups[0].models[0].name, 'Chat')
  bridge.dispose()
})

test('permissionCatalog 归一预设表', async () => {
  const { ctx, services } = fakeHost()
  services.permissionPresets = {
    set: () => {},
    catalog: async () => ({
      options: [
        { value: 'workspace-write', name: 'workspace-write', description: '写工作区' },
        { value: 'danger-full-access', name: 'danger-full-access' },
      ],
      defaultPreset: 'workspace-write',
    }),
  }
  const bridge = new RemoteBridge(ctx)
  assert.deepEqual(await bridge.permissionCatalog(), {
    options: [
      { value: 'workspace-write', name: 'workspace-write', description: '写工作区' },
      { value: 'danger-full-access', name: 'danger-full-access' },
    ],
    defaultPreset: 'workspace-write',
  })
  bridge.dispose()
})

test('setSessionPermission 把权限写进会话，并拒绝未知预设', async () => {
  const { ctx, services } = fakeHost()
  const session = { header: { id: 'session-a' } }
  const calls = []
  services.permissionPresets = {
    names: ['workspace-write', 'danger-full-access'],
    catalog: async () => ({ options: [], defaultPreset: 'workspace-write' }),
    set: (target, preset) => {
      calls.push({ target, preset })
    },
    current: () => 'danger-full-access',
  }
  services.sessionController.resolveAgent = async () => ({ agent: { session } })
  const bridge = new RemoteBridge(ctx)
  assert.deepEqual(await bridge.setSessionPermission('session-a', 'danger-full-access'), {
    sessionId: 'session-a',
    current: 'danger-full-access',
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].target, session)
  assert.equal(calls[0].preset, 'danger-full-access')
  await assert.rejects(bridge.setSessionPermission('session-a', 'read-only'), /没有这个权限选项/)
  bridge.dispose()
})

test('setSessionPermission 在会话不存在时给出明确错误', async () => {
  const { ctx, services } = fakeHost()
  services.permissionPresets = { names: ['workspace-write'], catalog: async () => ({ options: [], defaultPreset: 'workspace-write' }), set: () => {}, current: () => 'workspace-write' }
  services.sessionController.resolveAgent = async () => ({ error: { code: 'not_found' } })
  const bridge = new RemoteBridge(ctx)
  await assert.rejects(bridge.setSessionPermission('missing', 'workspace-write'), /会话不存在或不可用/)
  bridge.dispose()
})

test('listSessions 隐藏已归档会话', async () => {
  const { ctx, services } = fakeHost({
    sessions: [
      { sessionId: 'session-live', projections: { values: { title: '正常' } } },
      { sessionId: 'session-archived', projections: { values: { title: '已删' } } },
    ],
  })
  services.workspaceRegistry.archivedSessionIds = ['session-archived']
  const bridge = new RemoteBridge(ctx)
  const items = await bridge.listSessions()
  assert.deepEqual(items.map((item) => item.id), ['session-live'])
  bridge.dispose()
})

// lastReplyAt：手机端按「最后一轮 AI 回复完成时间」排序，但 DSH 的 updatedAt 是
// lastPromptAt（用户最后发话的时间）。桥只能读会话尾部事件补这个字段，下面覆盖
// turn/end、assistant/message 回退、缓存、运行中和失败隔离几条路径。

test('listSessions 用最新 turn/end 时间补 lastReplyAt', async () => {
  const { ctx, eventCalls } = fakeHost({
    sessions: [{ sessionId: 'session-a', updatedAt: 500, projections: { values: { title: '修登录' } } }],
    records: [
      { type: 'event', event: { type: 'user/message', seq: 1, time: 450, data: { content: '继续' } } },
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 2,
          time: 460,
          data: { message: { content: [{ type: 'text', text: '好' }] } },
        },
      },
      { type: 'event', event: { type: 'turn/end', seq: 3, time: 470, data: { turn: 1 } } },
      { type: 'event', event: { type: 'turn/end', seq: 4, time: 490, data: { turn: 2 } } },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const [item] = await bridge.listSessions()
  // updatedAt 语义不变，lastReplyAt 是额外字段。
  assert.equal(item.updatedAt, 500)
  assert.equal(item.lastReplyAt, 490)
  assert.equal(eventCalls.length, 1)
  assert.equal(eventCalls[0].address.kind, 'session')
  assert.equal(eventCalls[0].address.sessionId, 'session-a')
  assert.equal(eventCalls[0].maxMessages, 20)
  bridge.dispose()
})

test('listSessions 在 updatedAt 不变时复用缓存，不再读事件', async () => {
  const { ctx, eventCalls } = fakeHost({
    sessions: [{ sessionId: 'session-a', updatedAt: 500 }],
    records: [{ type: 'event', event: { type: 'turn/end', seq: 1, time: 490, data: { turn: 1 } } }],
  })
  const bridge = new RemoteBridge(ctx)
  const [first] = await bridge.listSessions()
  const [second] = await bridge.listSessions()
  assert.equal(first.lastReplyAt, 490)
  assert.equal(second.lastReplyAt, 490)
  assert.equal(eventCalls.length, 1)
  bridge.dispose()
})

test('updatedAt 变化后重新读事件，拿到新的回复时间', async () => {
  const sessions = [{ sessionId: 's1', updatedAt: 100 }]
  const { ctx, services, eventCalls } = fakeHost({ sessions })
  services.sessionController.events = async (request) => {
    eventCalls.push(request)
    return {
      records: [
        { type: 'event', event: { type: 'turn/end', seq: 1, time: 200 + eventCalls.length, data: {} } },
      ],
      hasMore: false,
    }
  }
  const bridge = new RemoteBridge(ctx)
  assert.equal((await bridge.listSessions())[0].lastReplyAt, 201)
  assert.equal((await bridge.listSessions())[0].lastReplyAt, 201)
  assert.equal(eventCalls.length, 1)
  // 用户又发了一条消息：updatedAt 变了，缓存失效，必须重算。
  sessions[0] = { sessionId: 's1', updatedAt: 150 }
  assert.equal((await bridge.listSessions())[0].lastReplyAt, 202)
  assert.equal(eventCalls.length, 2)
  bridge.dispose()
})

test('运行中的会话不读事件也不带 lastReplyAt，跑完后强制重算', async () => {
  const sessions = [{ sessionId: 's-run', updatedAt: 10, running: true }]
  const { ctx, eventCalls } = fakeHost({
    sessions,
    records: [{ type: 'event', event: { type: 'turn/end', seq: 1, time: 99, data: {} } }],
  })
  const bridge = new RemoteBridge(ctx)
  const [running] = await bridge.listSessions()
  assert.equal(eventCalls.length, 0)
  assert.equal('lastReplyAt' in running, false)
  // 同一轮里 running 从 true 变 false：缓存里记着 running=true，必须重算。
  sessions[0] = { sessionId: 's-run', updatedAt: 10, running: false }
  const [done] = await bridge.listSessions()
  assert.equal(eventCalls.length, 1)
  assert.equal(done.lastReplyAt, 99)
  bridge.dispose()
})

test('没有 turn/end 时退回最新 assistant/message 时间', async () => {
  const { ctx } = fakeHost({
    sessions: [{ sessionId: 's2', updatedAt: 10 }],
    records: [
      {
        type: 'event',
        event: { type: 'assistant/message', seq: 1, time: 7, data: { message: { content: [{ type: 'text', text: 'a' }] } } },
      },
      {
        type: 'event',
        event: { type: 'assistant/message', seq: 2, time: 9, data: { message: { content: [{ type: 'text', text: 'b' }] } } },
      },
      { type: 'event', event: { type: 'tool/end', seq: 3, time: 11, data: { toolName: 'bash' } } },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const [item] = await bridge.listSessions()
  assert.equal(item.lastReplyAt, 9)
  bridge.dispose()
})

test('没有任何回复事件时不设 lastReplyAt', async () => {
  const { ctx, eventCalls } = fakeHost({ sessions: [{ sessionId: 's3', updatedAt: 10 }] })
  const bridge = new RemoteBridge(ctx)
  const [item] = await bridge.listSessions()
  assert.equal(eventCalls.length, 1)
  assert.equal('lastReplyAt' in item, false)
  bridge.dispose()
})

test('单个会话读事件失败不影响列表，其他会话照常返回', async () => {
  const { ctx, services, eventCalls } = fakeHost({
    sessions: [
      { sessionId: 'bad', updatedAt: 1 },
      { sessionId: 'good', updatedAt: 2 },
    ],
  })
  services.sessionController.events = async (request) => {
    eventCalls.push(request)
    if (request.address.sessionId === 'bad') throw new Error('events boom')
    return { records: [{ type: 'event', event: { type: 'turn/end', seq: 1, time: 42, data: {} } }] }
  }
  const bridge = new RemoteBridge(ctx)
  const items = await bridge.listSessions()
  assert.equal(items.length, 2)
  assert.equal('lastReplyAt' in items[0], false)
  assert.equal(items[1].lastReplyAt, 42)
  bridge.dispose()
})

test('一次 listSessions 最多补算 40 个会话，超出的不设字段', async () => {
  const sessions = Array.from({ length: 45 }, (_, index) => ({ sessionId: `s-${index}`, updatedAt: index + 1 }))
  const { ctx, services, eventCalls } = fakeHost({ sessions })
  services.sessionController.events = async (request) => {
    eventCalls.push(request)
    return { records: [{ type: 'event', event: { type: 'turn/end', seq: 1, time: 777, data: {} } }] }
  }
  const bridge = new RemoteBridge(ctx)
  const items = await bridge.listSessions()
  assert.equal(items.length, 45)
  assert.equal(eventCalls.length, 40)
  assert.equal(items.filter((item) => item.lastReplyAt === 777).length, 40)
  assert.equal('lastReplyAt' in items[44], false)
  bridge.dispose()

  // 上限可配置，方便测试和小机器。
  const tiny = new RemoteBridge(ctx, { maxReplyProbes: 2 })
  const before = eventCalls.length
  const limited = await tiny.listSessions()
  assert.equal(eventCalls.length - before, 2)
  assert.equal(limited.filter((item) => item.lastReplyAt === 777).length, 2)
  tiny.dispose()
})

test('archiveSession 调 workspaceRegistry 并返回归档状态', async () => {
  const { ctx, services } = fakeHost()
  const calls = []
  services.workspaceRegistry.archivedSessionIds = []
  services.workspaceRegistry.archiveSession = async (sessionId, options) => {
    calls.push({ sessionId, options })
    services.workspaceRegistry.archivedSessionIds.push(sessionId)
  }
  const bridge = new RemoteBridge(ctx)
  assert.deepEqual(await bridge.archiveSession('session-a'), { sessionId: 'session-a', archived: true })
  assert.deepEqual(calls, [{ sessionId: 'session-a', options: { stopActivity: true } }])
  bridge.dispose()
})

test('uploadAttachment 通过 fileUploads 上传并返回 receipt', async () => {
  const { ctx, services } = fakeHost()
  const calls = []
  services.sessionController.resolveAgent = async () => ({ agent: { session: { header: { id: 's1' } } } })
  services.fileUploads = {
    upload: async (agent, request, signal) => {
      calls.push({ agent, request, signal })
      return { receiptId: 'receipt-1' }
    },
  }
  const bridge = new RemoteBridge(ctx)
  assert.deepEqual(await bridge.uploadAttachment('s1', { name: 'a.txt', data: Buffer.from('hello').toString('base64') }), {
    sessionId: 's1',
    receiptId: 'receipt-1',
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].request.name, 'a.txt')
  bridge.dispose()
})

test('textOf 文件消息保留名称且不重复补附件标记', () => {
  assert.equal(
    textOf([{ type: 'text', text: '看一下\n[文件] report.pdf' }, { type: 'file', receiptId: 'r1' }]),
    '看一下\n[文件] report.pdf',
  )
  assert.equal(
    textOf([{ type: 'text', text: '看一下' }, { type: 'file', receiptId: 'r1' }]),
    '看一下\n[文件]',
  )
})

test('normalizeEvent 只把真实用户输入当作 user 消息', () => {
  const injected = normalizeEvent({
    type: 'user/message',
    seq: 1,
    data: {
      content: [{ type: 'text', text: '项目记忆（自动注入）：…' }],
      source: { kind: 'project-memory' },
    },
  })
  assert.equal(injected, null)

  const jobNotice = normalizeEvent({
    type: 'user/message',
    seq: 2,
    data: {
      content: [{ type: 'text', text: 'background job pwsh-1 finished [status: completed].' }],
      source: { kind: 'tool-jobs' },
    },
  })
  assert.equal(jobNotice, null)

  const user = normalizeEvent({
    type: 'user/message',
    seq: 3,
    data: {
      content: [{ type: 'text', text: '帮我改一下' }],
      source: { kind: 'user' },
    },
  })
  assert.equal(user.kind, 'user')
  assert.equal(user.text, '帮我改一下')
})

test('normalizeEvent 提取思考正文和工具调用/结果', () => {
  const assistant = normalizeEvent({
    type: 'assistant/message',
    seq: 1,
    data: {
      message: {
        content: [
          { type: 'reasoning', text: '<signature>sig</signature>先分析一下' },
          { type: 'text', text: '答案' },
        ],
      },
    },
  })
  assert.equal(assistant.text, '答案')
  assert.equal(assistant.reasoning, '先分析一下')

  const call = normalizeEvent({
    type: 'tool/call',
    seq: 2,
    data: { turn: 1, callId: 'call-1', name: 'bash', arguments: '{"command":"npm test"}' },
  })
  assert.equal(call.kind, 'tool')
  assert.equal(call.status, 'running')
  assert.equal(call.toolName, 'bash')
  assert.equal(call.callId, 'call-1')

  const result = normalizeEvent({
    type: 'tool/result',
    seq: 3,
    data: { turn: 1, message: { toolCallId: 'call-1', isError: false, content: [{ type: 'text', text: 'ok' }] } },
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.toolName, 'bash')
})

test('normalizeEvent 把模型额度不足等 turn/end 失败保留为 error 条目', () => {
  const quota = normalizeEvent({
    type: 'turn/end',
    seq: 10,
    time: 1234,
    data: {
      turn: 2,
      reason: { kind: 'error', error: { message: 'quota exhausted', code: 'QUOTA' } },
    },
  })
  assert.equal(quota.kind, 'error')
  assert.equal(quota.status, 'error')
  assert.equal(quota.code, 'QUOTA')
  assert.equal(quota.text, 'quota exhausted')
  assert.equal(quota.turn, 2)

  const interrupted = normalizeEvent({
    type: 'turn/end',
    seq: 11,
    data: { turn: 3, reason: { kind: 'interrupted' } },
  })
  assert.equal(interrupted.kind, 'error')
  assert.equal(interrupted.code, 'INTERRUPTED')

  const signedOut = normalizeEvent({
    type: 'turn/end',
    seq: 12,
    data: { turn: 4, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'deepseek-account/signed-out' } } },
  })
  assert.equal(signedOut.kind, 'error')
  assert.equal(signedOut.code, 'ACCOUNT_SIGNED_OUT')

  const userStopped = normalizeEvent({
    type: 'turn/end',
    seq: 13,
    data: { turn: 5, reason: { kind: 'aborted', reason: { kind: 'user' } } },
  })
  assert.equal(userStopped.kind, 'status')
  assert.equal(userStopped.text, '本轮结束')

  const completed = normalizeEvent({
    type: 'turn/end',
    seq: 14,
    data: { turn: 6, reason: { kind: 'completed' } },
  })
  assert.equal(completed.kind, 'status')
})

test('normalizeEvent 把模型请求重试保留为 retry 条目', () => {
  const retry = normalizeEvent({
    type: 'llm/retry',
    seq: 20,
    time: 2000,
    data: {
      retryId: 'r1',
      turn: 1,
      step: 2,
      provider: 'magpie',
      mode: 'normal',
      policyKey: '[]',
      retry: 1,
      maxRetries: 5,
      delayMs: 500,
      failure: { message: 'rate limited', code: 'RATE_LIMIT' },
    },
  })
  assert.equal(retry.kind, 'retry')
  assert.equal(retry.code, 'RATE_LIMIT')
  assert.equal(retry.text, 'rate limited')
  assert.equal(retry.retry, 1)
  assert.equal(retry.maxRetries, 5)
  assert.equal(retry.turn, 1)
})

test('followSession 把快照记录和事件归一成稳定帧', async () => {
  const { ctx } = fakeHost({
    frames: [
      {
        type: 'snapshot',
        cursor: 3,
        hasMore: false,
        records: [{ type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { content: '你好' } } }],
      },
      { type: 'event', event: { type: 'assistant/message', seq: 2, time: 2, data: { message: { content: [{ type: 'text', text: '收到' }] } } } },
      { type: 'event', event: { type: 'context/injected', seq: 3, time: 3, data: {} } },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const frames = []
  for await (const frame of bridge.followSession('s1', {})) frames.push(frame)
  assert.equal(frames.length, 2)
  assert.equal(frames[0].type, 'snapshot')
  assert.equal(frames[0].items[0].kind, 'user')
  assert.equal(frames[1].type, 'event')
  assert.equal(frames[1].item.kind, 'assistant')
  bridge.dispose()
})
test('listTasks 只返回直接子任务且过滤已结束项', async () => {
  const { ctx } = fakeHost({
    records: [{ type: 'turn/start', time: 1_700_000_000_000, seq: 1 }],
    sessions: [
      {
        sessionId: 'session-root',
        running: true,
        updatedAt: 200,
        projections: { values: { title: '主会话' } },
      },
      {
        sessionId: 'session-running',
        running: true,
        updatedAt: 120,
        parentSessionId: 'session-root',
        origin: 'subagent',
        projections: { values: { title: '修复附件读取' } },
      },
      {
        sessionId: 'session-done',
        running: false,
        updatedAt: 110,
        parentSessionId: 'session-root',
        origin: 'subagent',
        projections: { values: { title: '已结束任务' } },
      },
    ],
    descendants: [
      { kind: 'child', id: 'session-running', depth: 1, parentId: 'session-root', activity: 'running', createdAt: 1000, mode: 'continuable', label: '修复附件读取' },
      { kind: 'child', id: 'session-done', depth: 1, parentId: 'session-root', activity: 'inactive', createdAt: 900, mode: 'continuable', label: '已结束任务' },
      { kind: 'child', id: 'session-grandchild', depth: 2, parentId: 'session-running', activity: 'running', createdAt: 800, mode: 'one-shot', label: '孙任务' },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const result = await bridge.listTasks('session-root')
  assert.equal(result.sessionId, 'session-root')
  assert.equal(result.tasks.length, 1)
  assert.equal(result.tasks[0].id, 'session-running')
  assert.equal(result.tasks[0].title, '修复附件读取')
  assert.equal(result.tasks[0].running, true)
  assert.equal(result.tasks[0].createdAt, 1_700_000_000_000)
  bridge.dispose()
})

test('getSessionTodos 读取 todos projection 并归一状态', async () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  const result = await bridge.getSessionTodos('session-root')
  assert.equal(result.sessionId, 'session-root')
  assert.deepEqual(result.todos, [
    { content: '已完成的事', status: 'completed' },
    { content: '正在做的事', status: 'in_progress' },
    { content: '还没开始的事', status: 'pending' },
  ])
  bridge.dispose()
})

test('updateQueue 支持编辑、删除、插队三种动作', async () => {
  const { ctx, updateQueueCalls } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  await bridge.updateQueue('session-root', 'q1', { action: 'edit', text: ' 改过的排队 ' })
  await bridge.updateQueue('session-root', 'q1', { action: 'remove' })
  await bridge.updateQueue('session-root', 'q1', { action: 'steer' })
  assert.equal(updateQueueCalls.length, 3)
  assert.deepEqual(updateQueueCalls[0], {
    sessionId: 'session-root',
    itemId: 'q1',
    action: { kind: 'edit', content: [{ type: 'text', text: '改过的排队' }] },
  })
  assert.deepEqual(updateQueueCalls[1].action, { kind: 'remove' })
  assert.deepEqual(updateQueueCalls[2].action, { kind: 'steer' })
  await assert.rejects(() => bridge.updateQueue('session-root', 'q1', { action: 'edit', text: '  ' }))
  bridge.dispose()
})

test('stopSession 先中断运行中的直接子代理再取消父轮', async () => {
  const { ctx, cancelCalls, interruptCalls } = fakeHost({
    descendants: [
      { kind: 'child', id: 'c1', depth: 1, activity: 'running' },
      { kind: 'child', id: 'c2', depth: 1, activity: 'inactive' },
      { kind: 'child', id: 'c3', depth: 2, activity: 'running' },
    ],
  })
  const bridge = new RemoteBridge(ctx)
  const result = await bridge.stopSession('s1')
  assert.deepEqual(interruptCalls, ['c1'])
  assert.deepEqual(cancelCalls, [{ sessionId: 's1' }])
  assert.equal(result.interrupted, 1)
  bridge.dispose()
})

test('listSubagents 返回直接子代理状态与耗时', async () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  const result = await bridge.listSubagents('session-root')
  assert.deepEqual(result.children, [{
    id: 'child-1',
    label: '探索',
    name: 'explore',
    mode: 'continuable',
    createdAt: 1000,
    status: 'completed',
    durationMs: 3000,
  }])
  bridge.dispose()
})

test('readTimeline 子会话使用 durable 父地址', async () => {
  const { ctx, eventCalls } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  await bridge.readTimeline('child-1', { parentSessionId: 'parent-1', mode: 'continuable', maxMessages: 5 })
  assert.deepEqual(eventCalls.at(-1).address, {
    kind: 'subagent',
    parentSessionId: 'parent-1',
    childSessionId: 'child-1',
    mode: 'continuable',
  })
  bridge.dispose()
})

test('readSessionImage 用时间线缓存引用读字节', async () => {
  const { ctx } = fakeHost({
    records: [{
      type: 'event',
      event: {
        type: 'assistant/message',
        seq: 1,
        time: 1,
        data: { message: { content: [{ type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', width: 2, height: 3 } }] } },
      },
    }],
  })
  const bridge = new RemoteBridge(ctx)
  await bridge.readTimeline('session-a', { maxMessages: 10 })
  const result = await bridge.readSessionImage('session-a', 'img-1')
  assert.equal(result.mediaType, 'image/png')
  assert.equal(result.data, 'AQID')
  bridge.dispose()
})

test('assistant 正文里的工作区图片转为 imageRefs，并保留越界/非图片原文', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pw-bridge-image-'))
  const outside = join(tmpdir(), `pw-bridge-outside-${process.pid}-${Date.now()}.png`)
  try {
    mkdirSync(join(root, 'shots'))
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const imagePath = join(root, 'shots', 'preview.png')
    const textPath = join(root, 'shots', 'notes.txt')
    writeFileSync(imagePath, bytes)
    writeFileSync(textPath, 'not an image')
    writeFileSync(outside, bytes)
    const slash = (value) => value.replace(/\\/g, '/')
    const records = [
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 2,
          time: 2,
          data: { message: { content: [{ type: 'text', text: `看截图：\n\n![预览](${slash(imagePath)})\n\n![外链](http://example.com/a.png)\n![外部](${slash(outside)})\n![文本](${slash(textPath)})` }] } },
        },
      },
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 3,
          time: 3,
          data: { message: { content: [{ type: 'text', text: '相对路径：![相对](shots/preview.png)' }] } },
        },
      },
    ]
    const { ctx } = fakeHost({ sessions: [{ sessionId: 'session-a', cwd: root }], records })
    const bridge = new RemoteBridge(ctx)
    const page = await bridge.readTimeline('session-a', { maxMessages: 10 })
    const first = page.items[0]
    const second = page.items[1]
    assert.equal(first.imageRefs?.length, 1)
    assert.match(first.imageRefs[0].attachmentId, /^file-[0-9a-f]{24}$/)
    assert.equal(first.imageRefs[0].mediaType, 'image/png')
    assert.equal(first.imageRefs[0].name, 'preview.png')
    assert.ok(!first.text.includes('preview.png'))
    assert.ok(first.text.includes('看截图'))
    assert.ok(first.text.includes('![外链](http://example.com/a.png)'))
    assert.ok(first.text.includes('![外部]('))
    assert.ok(first.text.includes('![文本]('))

    assert.equal(second.imageRefs?.length, 1)
    assert.equal(second.imageRefs[0].attachmentId, first.imageRefs[0].attachmentId)
    assert.equal(second.text, '相对路径：')

    const fetched = await bridge.readSessionImage('session-a', first.imageRefs[0].attachmentId)
    assert.equal(fetched.mediaType, 'image/png')
    assert.equal(fetched.data, bytes.toString('base64'))
    await assert.rejects(
      () => bridge.readSessionImage('session-b', first.imageRefs[0].attachmentId),
      (error) => error.code === 'image_not_cached',
    )
    bridge.dispose()
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { force: true })
  }
})

test('getSessionChanges 返回一轮的改动清单', async () => {
  const { ctx } = fakeHost()
  const bridge = new RemoteBridge(ctx)
  const result = await bridge.getSessionChanges('session-a', 7)
  assert.equal(result.total, 2)
  assert.deepEqual(result.files.map((file) => file.display), ['src/a.ts', 'src/b.ts'])
  bridge.dispose()
})
