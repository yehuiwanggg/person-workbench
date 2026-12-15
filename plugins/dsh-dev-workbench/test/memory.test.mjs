import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryTranscript, parseMemoryCandidates, parseMemorySemanticTerms, redactMemorySecrets, selectMemoryContext, formatMemoryContext, formatMemoryContextWithUsed, memoryPathInside, Workbench } from '../index.js'

function sessionWith(messages) {
  return {
    deriveMessages() {
      return messages
    },
  }
}

function message(role, text) {
  return { role, content: [{ type: 'text', text }] }
}

test('memoryTranscript keeps user and assistant text and drops tool blocks', () => {
  const session = sessionWith([
    message('user', '以后这个项目只用本地项目记忆。'),
    { role: 'assistant', content: [{ type: 'tool-call', name: 'read' }, { type: 'text', text: '收到。' }] },
    { role: 'tool', content: [{ type: 'text', text: '不应出现' }] },
  ])
  const result = memoryTranscript(session)
  assert.equal(result.messages, 2)
  assert.match(result.text, /用户：以后这个项目只用本地项目记忆/)
  assert.match(result.text, /助手：收到/)
  assert.doesNotMatch(result.text, /不应出现/)
  assert.equal(result.truncated, false)
})

test('memoryTranscript drops host-injected reminders and time samples', () => {
  const session = sessionWith([
    { role: 'user', content: [{ type: 'text', text: '<system-reminder>\n系统注入\n</system-reminder>' }] },
    { role: 'user', content: [{ type: 'text', text: '<hindsight_pages>记忆提示</hindsight_pages>' }] },
    { role: 'user', content: [{ type: 'text', text: 'Time sampled while preparing turn 1' }] },
    message('user', '真正想记住的需求'),
  ])
  const result = memoryTranscript(session)
  assert.equal(result.messages, 1)
  assert.equal(result.text, '用户：真正想记住的需求')
})

test('memoryTranscript redacts likely secrets before model input', () => {
  const redacted = redactMemorySecrets('apiKey=sk-12345678901234567890 token: abcdefghijklmnopqrstuvwxyz')
  assert.doesNotMatch(redacted, /12345678901234567890/)
  assert.doesNotMatch(redacted, /abcdefghijklmnopqrstuvwxyz/)
  assert.match(redacted, /已隐藏/)
})

test('memoryTranscript truncates long conversations but keeps head and tail', () => {
  const messages = []
  for (let index = 0; index < 100; index += 1) {
    messages.push(message(index % 2 ? 'assistant' : 'user', `第${index}条 ${'内容'.repeat(200)}`))
  }
  const result = memoryTranscript(sessionWith(messages))
  assert.equal(result.truncated, true)
  assert.match(result.text, /第0条/)
  assert.match(result.text, /第99条/)
  assert.match(result.text, /中间省略/)
  assert.ok(result.text.length <= 24000)
})

test('parseMemoryCandidates accepts a fenced array and deduplicates', () => {
  const rows = parseMemoryCandidates('```json\n[\n'
    + '{"kind":"rule","text":"只做本地记忆","topic":"范围","reason":"用户明确要求"},\n'
    + '{"kind":"rule","text":"只做本地记忆","topic":"重复","reason":"重复"},\n'
    + '{"kind":"decision","text":"先做手动提炼","topic":"方案","reason":"可控"},\n'
    + '{"kind":"bad","text":"忽略","topic":"","reason":""}\n'
    + ']\n```')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].kind, 'rule')
  assert.equal(rows[0].text, '只做本地记忆')
  assert.equal(rows[1].kind, 'decision')
})

test('parseMemoryCandidates caps at five and normalizes optional fields', () => {
  const raw = JSON.stringify(Array.from({ length: 8 }, (_, index) => ({
    kind: 'note',
    text: `记忆 ${index}`,
    topic: index === 0 ? ' 主题 ' : undefined,
    reason: index === 0 ? ' 原因 ' : undefined,
  })))
  const rows = parseMemoryCandidates(raw)
  assert.equal(rows.length, 5)
  assert.equal(rows[0].topic, '主题')
  assert.equal(rows[0].reason, '原因')
  assert.equal(rows[1].topic, null)
})

test('parseMemoryCandidates rejects empty and non-array output', () => {
  assert.throws(() => parseMemoryCandidates(''), /没有返回内容/)
  assert.throws(() => parseMemoryCandidates('{"ok":true}'), /不是 JSON 数组/)
  assert.throws(() => parseMemoryCandidates('[bad json]'), /无法解析/)
})

test('parseMemoryCandidates only keeps quotes that exist verbatim in the transcript', () => {
  const transcript = '用户：以后这个项目只用本地项目记忆。\n\n助手：收到，先做候选审核。'
  const rows = parseMemoryCandidates(JSON.stringify([
    {
      kind: 'gotcha',
      text: 'Windows 脚本中文弯引号会解析失败',
      topic: '脚本',
      reason: '以后要避开',
      quote: '先做候选审核',
    },
    {
      kind: 'rule',
      text: '只做本地项目记忆',
      topic: '范围',
      reason: '用户明确要求',
      quote: '这句话不在会话里',
    },
    {
      kind: 'decision',
      text: '先做候选审核',
      topic: '流程',
      reason: '可控',
      quote: '先做候选审核。',
    },
  ]), transcript)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].kind, 'gotcha')
  assert.equal(rows[0].evidence[0].quote, '先做候选审核')
  assert.equal(rows[1].kind, 'decision')
  assert.equal(rows[1].provenance, 'inferred')
})

test('parseMemoryCandidates drops candidates without a quote when transcript is provided', () => {
  const rows = parseMemoryCandidates(JSON.stringify([
    { kind: 'rule', text: '没有原话', topic: '范围', reason: '不可核对' },
  ]), '用户：随便说一句。')
  assert.equal(rows.length, 0)
})

test('memoryPathInside matches nested projects but not sibling prefixes', () => {
  assert.equal(memoryPathInside('D:\\project\\person-workbench\\src', 'D:\\project\\person-workbench'), true)
  assert.equal(memoryPathInside('D:\\project\\person-workbench', 'D:\\project\\person-workbench'), true)
  assert.equal(memoryPathInside('D:\\project\\person-workbench-other', 'D:\\project\\person-workbench'), false)
  assert.equal(memoryPathInside('D:\\project\\other', 'D:\\project\\person-workbench'), false)
})

test('selectMemoryContext ranks matching active memory and drops expired entries', () => {
  const now = Date.now()
  const context = {
    items: [
      { id: '1', kind: 'rule', text: '只用本地记忆，不接云端 token', topic: '存储', status: 'active', updatedAt: new Date(now - 3000).toISOString(), validUntil: null },
      { id: '2', kind: 'progress', text: '构建已经通过', topic: '进度', status: 'active', updatedAt: new Date(now - 2000).toISOString(), validUntil: null },
      { id: '3', kind: 'note', text: '这条已过期，不应该注入', topic: '旧', status: 'active', updatedAt: new Date(now - 1000).toISOString(), validUntil: new Date(now - 500).toISOString() },
      { id: '4', kind: 'rule', text: '已替代的旧规则', topic: '存储', status: 'superseded', updatedAt: new Date(now - 1000).toISOString(), validUntil: null },
    ],
  }
  const selected = selectMemoryContext(context, '本地记忆放哪里')
  assert.equal(selected.length, 1)
  assert.equal(selected[0].id, '1')
  assert.equal(formatMemoryContext(selected).includes('本地记忆'), true)
})

test('parseMemorySemanticTerms keeps clean short terms and ignores malformed output', () => {
  const raw = `\`\`\`json\n${JSON.stringify(['pnpm', '依赖安装', ' pnpm ', 'npm', '长'.repeat(30)])}\n\`\`\``
  assert.deepEqual(parseMemorySemanticTerms(raw), ['pnpm', '依赖安装', 'npm'])
  assert.deepEqual(parseMemorySemanticTerms('不是数组'), [])
  assert.deepEqual(parseMemorySemanticTerms('{"terms":["x"]}'), [])
})

test('selectMemoryContext uses semantic terms when the query has no literal overlap', () => {
  const now = Date.now()
  const context = {
    items: [
      { id: 'pnpm', kind: 'note', text: '项目统一使用 pnpm 9，不要执行 npm install', topic: '依赖', status: 'active', updatedAt: new Date(now).toISOString(), validUntil: null },
      { id: 'other', kind: 'note', text: '首页配色使用米白', topic: '设计', status: 'active', updatedAt: new Date(now).toISOString(), validUntil: null },
    ],
  }
  const literal = selectMemoryContext(context, '装包命令是什么')
  assert.equal(literal.some(item => item.id === 'pnpm'), false)
  const semantic = selectMemoryContext(context, '装包命令是什么', now, ['pnpm', 'npm', '安装', '依赖'])
  assert.equal(semantic[0].id, 'pnpm')
})

test('formatMemoryContext caps the injected text', () => {
  const items = Array.from({ length: 8 }, (_, index) => ({
    kind: 'note',
    text: `很长的一条项目记忆 ${index} ${'内容'.repeat(300)}`,
    topic: '测试',
    status: 'active',
    updatedAt: new Date().toISOString(),
    validUntil: null,
  }))
  const text = formatMemoryContext(items)
  assert.ok(text.length <= 1500)
  assert.match(text, /记忆（自动注入/)
})

test('formatMemoryContextWithUsed only reports entries that actually fit', () => {
  const items = [
    { id: 'empty', kind: 'note', text: '   ', topic: '', updatedAt: new Date().toISOString() },
    { id: 'rule', kind: 'rule', text: `规则 ${'规'.repeat(100)}`, topic: '约束', updatedAt: new Date().toISOString() },
    { id: 'progress', kind: 'progress', text: `进度 ${'进'.repeat(100)}`, topic: '进度', updatedAt: new Date().toISOString() },
  ]
  const formatted = formatMemoryContextWithUsed(items, 120)
  assert.equal(formatted.usedItems.length, 1)
  assert.equal(formatted.usedItems[0].id, 'rule')
  assert.match(formatted.text, /规则/)
  assert.doesNotMatch(formatted.text, /进度/)
  assert.deepEqual(formatMemoryContextWithUsed(items, 0), { text: '', usedItems: [] })
})

test('injectMemoryContextSemantic injects a semantically matched memory', async () => {
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'test', model: 'test' }) }
      }
      if (name === 'llm') {
        return {
          stream: () => (async function* () {
            yield { type: 'text-delta', text: '["pnpm","依赖安装","安装","npm"]' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })(),
        }
      }
      return null
    },
  }
  const wb = new Workbench(ctx, {})
  const items = [
    { id: 'pnpm', kind: 'note', text: '项目统一使用 pnpm 9，不要执行 npm install', topic: '依赖', status: 'active', updatedAt: new Date().toISOString(), validUntil: null },
    { id: 'b', kind: 'note', text: '首页背景使用米白色', topic: '设计', status: 'active', updatedAt: new Date().toISOString(), validUntil: null },
    { id: 'c', kind: 'note', text: '登录页已经完成', topic: '进度', status: 'active', updatedAt: new Date().toISOString(), validUntil: null },
    { id: 'd', kind: 'note', text: '使用 SQLite 保存本地数据', topic: '存储', status: 'active', updatedAt: new Date().toISOString(), validUntil: null },
    { id: 'e', kind: 'note', text: '提交前先跑检查', topic: '流程', status: 'active', updatedAt: new Date().toISOString(), validUntil: null },
  ]
  assert.equal(wb.setMemoryContext({ root: 'D:\\project', items }), 5)
  const original = { id: 'u1', role: 'user', content: [{ type: 'text', text: '装包命令是什么？' }] }
  const payload = {
    agent: { session: { header: { cwd: 'D:\\project\\person-workbench' } } },
    messages: [original],
    step: 1,
  }
  const decision = { kind: 'enter', messages: [original] }
  const injected = await wb.injectMemoryContextSemantic(payload, decision)
  assert.equal(injected.messages.length, 2)
  assert.match(injected.messages[1].content[0].text, /pnpm 9/)
  assert.match(injected.messages[1].content[0].text, /记忆（自动注入/)
})

test('injection only marks entries that fit the character budget', () => {
  const wb = new Workbench({}, {})
  const items = Array.from({ length: 5 }, (_, index) => ({
    id: `n${index}`,
    kind: 'rule',
    text: `第 ${index} 条 ${'内容'.repeat(300)}`,
    topic: '预算',
    status: 'active',
    updatedAt: new Date().toISOString(),
    validUntil: null,
  }))
  assert.equal(wb.setMemoryContext({ root: 'D:\\project', items }), 5)
  const original = { id: 'u1', role: 'user', content: [{ type: 'text', text: '继续' }] }
  const payload = {
    agent: { session: { id: 's1', header: { id: 's1', cwd: 'D:\\project\\person-workbench' } } },
    messages: [original],
    step: 1,
  }
  const injected = wb.injectMemoryContext(payload, { kind: 'enter', messages: [original] })
  assert.equal(injected.messages.length, 2)
  const state = wb.memoryInjectionState('s1')
  assert.ok(state.injectedIds.size > 0)
  assert.ok(state.injectedIds.size < 5)
  const trace = wb.memoryInjectionTraces.at(-1)
  assert.equal(trace.ids.length, state.injectedIds.size)
  assert.deepEqual(new Set(trace.ids), state.injectedIds)
})

test('injectMemoryContext adds one user message on the first step and respects project roots', () => {
  const wb = new Workbench({}, {})
  assert.equal(wb.setMemoryContext({
    root: 'D:\\project',
    items: [{
      id: 'm1',
      kind: 'rule',
      text: '只用本地项目记忆',
      topic: '存储',
      status: 'active',
      updatedAt: new Date().toISOString(),
      validUntil: null,
    }],
  }), 1)
  const original = { id: 'u1', role: 'user', content: [{ type: 'text', text: '本地记忆怎么存？' }] }
  const payload = {
    agent: { session: { header: { cwd: 'D:\\project\\person-workbench' } } },
    messages: [original],
    step: 1,
  }
  const decision = { kind: 'enter', messages: [original] }
  const injected = wb.injectMemoryContext(payload, decision)
  assert.equal(injected.messages.length, 2)
  assert.match(injected.messages[1].content[0].text, /只用本地项目记忆/)
  assert.equal(wb.injectMemoryContext({ ...payload, step: 2 }, decision), decision)
  assert.equal(
    wb.injectMemoryContext({
      ...payload,
      agent: { session: { header: { cwd: 'D:\\project-other' } } },
    }, decision),
    decision,
  )
})

test('follow-up memory injection only adds related unseen items and records traces', () => {
  const wb = new Workbench({}, {})
  const now = Date.now()
  const items = Array.from({ length: 6 }, (_, index) => ({
    id: `r${index + 1}`,
    kind: 'rule',
    text: `第${index + 1}条规则 m${index + 1}`,
    topic: '规则',
    status: 'active',
    updatedAt: new Date(now + index).toISOString(),
    validUntil: null,
  }))
  assert.equal(wb.setMemoryContext({ root: 'D:\\project', items }), 6)

  const agent = { session: { id: 'session-followup', header: { cwd: 'D:\\project\\app' } } }
  const firstUser = { id: 'u1', role: 'user', content: [{ type: 'text', text: '先看一下项目约束' }] }
  const first = wb.injectMemoryContext(
    { agent, messages: [firstUser], step: 1 },
    { kind: 'enter', messages: [firstUser] },
  )
  assert.equal(first.messages.length, 2)
  assert.equal(wb.memoryInjectionStates.get('session-followup').injectedIds.size, 5)
  assert.equal(wb.memoryInjectionTraces[0].mode, 'initial')
  assert.equal(wb.memoryInjectionTraces[0].ids.length, 5)

  const secondUser = { id: 'u2', role: 'user', content: [{ type: 'text', text: 'm1 怎么处理' }] }
  const second = wb.injectMemoryContext(
    { agent, messages: [secondUser], step: 1 },
    { kind: 'enter', messages: [secondUser] },
  )
  assert.equal(second.messages.length, 2)
  const secondText = second.messages[1].content[0].text
  assert.match(secondText, /第1条规则/)
  assert.doesNotMatch(secondText, /第6条规则/)
  assert.equal(wb.memoryInjectionTraces[1].mode, 'followup')
  assert.deepEqual(wb.memoryInjectionTraces[1].ids, ['r1'])

  const thirdUser = { id: 'u3', role: 'user', content: [{ type: 'text', text: '完全无关的新问题' }] }
  const third = wb.injectMemoryContext(
    { agent, messages: [thirdUser], step: 1 },
    { kind: 'enter', messages: [thirdUser] },
  )
  assert.equal(third.messages.length, 1)
  assert.equal(wb.memoryInjectionTraces.length, 2)
})

test('memory selection options exclude ids and limit text size', () => {
  const now = Date.now()
  const context = {
    items: [
      { id: 'a', kind: 'note', text: 'alpha 记忆', status: 'active', updatedAt: new Date(now).toISOString() },
      { id: 'b', kind: 'note', text: 'alpha 第二条', status: 'active', updatedAt: new Date(now).toISOString() },
    ],
  }
  const selected = selectMemoryContext(context, 'alpha', now, [], {
    limit: 1,
    excludeIds: new Set(['a']),
    relatedOnly: true,
  })
  assert.deepEqual(selected.map(item => item.id), ['b'])
  const long = Array.from({ length: 8 }, (_, index) => ({
    kind: 'note',
    text: `很长的记忆 ${index} ${'内容'.repeat(200)}`,
  }))
  assert.ok(formatMemoryContext(long, 800).length <= 800)
})

test('global memory merges with project memory, dedupes text, and applies without a project snapshot', () => {
  const wb = new Workbench({}, {})
  const now = new Date().toISOString()
  const item = (id, kind, text, topic = '通用') => ({
    id, kind, text, topic, status: 'active', updatedAt: now, validUntil: null,
  })
  assert.equal(wb.setMemoryContext({
    scope: 'global',
    items: [item('g1', 'rule', '所有项目都用 pnpm 9 安装依赖')],
  }), 1)
  assert.equal(wb.setMemoryContext({
    root: 'D:\\project',
    items: [
      item('p1', 'note', '项目统一用蓝色主题'),
      item('dup', 'rule', '所有项目都用 pnpm 9 安装依赖'),
    ],
  }), 2)

  const agent = { session: { header: { cwd: 'D:\\project\\app' } } }
  const user = { id: 'u1', role: 'user', content: [{ type: 'text', text: '蓝色主题和 pnpm 依赖怎么处理？' }] }
  const decision = { kind: 'enter', messages: [user] }
  const injected = wb.injectMemoryContext({ agent, messages: [user], step: 1 }, decision)
  const text = injected.messages[1].content[0].text
  assert.match(text, /所有项目都用 pnpm 9 安装依赖/)
  assert.match(text, /项目统一用蓝色主题/)
  assert.equal(text.split('所有项目都用 pnpm 9 安装依赖').length - 1, 1)

  const other = new Workbench({}, {})
  assert.equal(other.setMemoryContext({
    scope: 'global',
    items: [item('g2', 'rule', '全局规则：回答保持简洁')],
  }), 1)
  const otherAgent = { session: { header: { cwd: 'D:\\other\\app' } } }
  const otherUser = { id: 'u2', role: 'user', content: [{ type: 'text', text: '回答简洁吗？' }] }
  const injectedOther = other.injectMemoryContext(
    { agent: otherAgent, messages: [otherUser], step: 1 },
    { kind: 'enter', messages: [otherUser] },
  )
  assert.equal(injectedOther.messages.length, 2)
  assert.match(injectedOther.messages[1].content[0].text, /全局规则：回答保持简洁/)
})

test('injectLaunchHint tells the model to start projects via the workbench once per project', () => {
  const wb = new Workbench({}, {})
  // 没有推过快照（非工作台项目）不注入。
  const original = { id: 'u1', role: 'user', content: [{ type: 'text', text: '帮我把项目跑起来' }] }
  const offProject = wb.injectLaunchHint(
    { agent: { session: { header: { cwd: 'D:\\other\\app' } } }, step: 1 },
    { kind: 'enter', messages: [original] },
  )
  assert.equal(offProject.messages.length, 1)

  // 工作台管理的项目（推过快照）才注入运行提示。
  assert.equal(wb.setMemoryContext({
    root: 'D:\\project',
    items: [{ id: 'm1', kind: 'rule', text: '随便一条', status: 'active', updatedAt: new Date().toISOString(), validUntil: null }],
  }), 1)
  const agent = { session: { header: { cwd: 'D:\\project\\person-workbench' } } }
  const first = wb.injectLaunchHint({ agent, step: 1 }, { kind: 'enter', messages: [original] })
  assert.equal(first.messages.length, 2)
  const text = first.messages[1].content[0].text
  assert.match(text, /工作台运行提示/)
  assert.match(text, /启动/)
  assert.equal(first.messages[1].source.kind, 'workbench-launch-hint')

  // 同一项目根再进入会话不重复注入（按根一次性）。
  const again = wb.injectLaunchHint({ agent, step: 1 }, { kind: 'enter', messages: [original] })
  assert.equal(again.messages.length, 1)

  // 非首步骤不注入。
  const wb2 = new Workbench({}, {})
  wb2.setMemoryContext({ root: 'D:\\project', items: [{ id: 'x', kind: 'rule', text: 't', status: 'active', updatedAt: new Date().toISOString(), validUntil: null }] })
  const step2 = wb2.injectLaunchHint({ agent, step: 2 }, { kind: 'enter', messages: [original] })
  assert.equal(step2.messages.length, 1)
})