import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { selectMemoryContext, Workbench } from '../index.js'

const root = resolve('fixture')
const note = (id, text, weight = 50) => ({ id, text, kind: 'note', weight })

function inject(wb, query, sessionId = 's1') {
  const agent = { session: { id: sessionId, header: { cwd: resolve(root, 'app') } } }
  const messages = [{ role: 'user', content: [{ type: 'text', text: query }] }]
  const result = wb.injectMemoryContext({ agent, messages, step: 1 }, { kind: 'enter', messages })
  return result.messages[1]?.content[0].text
}

test('检索优先相关性，同等命中比较权重，一星和归档不返回，二星不靠扩词唤起', () => {
  const items = [
    { ...note('unrelated', 'unrelated', 100), kind: 'rule' },
    { ...note('weak', 'debian', 22), rating: 2 },
    { ...note('rejected', 'alpha beta', 100), rating: 1 },
    { ...note('archived', 'alpha beta', 100), status: 'archived' },
    note('light', 'alpha', 45), note('heavy', 'alpha', 95), note('both', 'alpha beta', 40),
  ]
  const rows = selectMemoryContext({ items }, 'alpha beta', Date.now(), ['debian'])
  assert.deepEqual(rows.map(item => item.id), ['both', 'heavy', 'light', 'unrelated'])
  assert.equal(selectMemoryContext({ items }, 'debian')[0].id, 'weak')
})

test('快照覆盖第 500 条，评分更新后同一会话及新会话均不再注入低分条目', () => {
  const wb = new Workbench({}, {})
  const items = Array.from({ length: 499 }, (_, index) => note(`m${index}`, `other${index}`))
  items.push(note('last', 'alpha'))
  assert.equal(wb.setMemoryContext({ root, items }), 500)
  assert.match(inject(wb, 'alpha'), /alpha/)
  wb.setMemoryContext({ root, items: [
    { ...note('last', 'alpha'), rating: 1 }, { ...note('second', 'beta'), rating: 1 },
    { ...note('third', 'gamma'), status: 'archived' },
  ] })
  assert.equal(inject(wb, 'alpha beta gamma'), undefined)
  assert.equal(inject(wb, 'alpha beta gamma', 's2'), undefined)
  assert.equal(wb.memoryInjectionTraces.length, 1)
})

test('注入事件按项目和全局分组，只上报字数预算内的实际条目，保留原 trace', () => {
  const wb = new Workbench({}, {})
  const events = []
  wb.broadcast = event => events.push(event)
  const long = '内容'.repeat(280)
  wb.setMemoryContext({ root, items: [note('p', 'alpha ' + long, 90)] })
  wb.setMemoryContext({ scope: 'global', items: [
    note('dup', 'alpha ' + long, 99),
    ...Array.from({ length: 4 }, (_, i) => note(`g${i}`, `alpha ${i}` + long)),
  ] })
  const text = inject(wb, 'alpha')
  assert.deepEqual(events, [{
    type: 'memory-injection', sessionId: 's1', root, projectIds: ['p'], globalIds: ['g0', 'g1', 'g2'],
    at: wb.memoryInjectionTraces[0].at,
  }])
  assert.equal(wb.memoryInjectionTraces[0].chars, text.length)
  assert.deepEqual(wb.memoryInjectionTraces[0].ids, ['p', 'g0', 'g1', 'g2'])
  assert.match(inject(wb, 'alpha'), /alpha 3/)
  assert.deepEqual(events[1].globalIds, ['g3'])
  assert.equal(inject(wb, 'alpha'), undefined)
  assert.equal(events.length, 2)
})

test('纯全局记忆注入事件的项目根为空', () => {
  const wb = new Workbench({}, {})
  const events = []
  wb.broadcast = event => events.push(event)
  wb.setMemoryContext({ scope: 'global', items: [note('g', 'alpha')] })
  inject(wb, 'alpha')
  assert.equal(events[0].root, null)
  assert.deepEqual(events[0].projectIds, [])
  assert.deepEqual(events[0].globalIds, ['g'])
})

test('语义扩词期间更新的一星评分会拦截旧搜索结果和本轮自动注入', async () => {
  const prompts = []
  const wb = new Workbench({
    get: name => name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'test', model: 'test' }) } : null,
    llm: {
      async *stream(request) {
        prompts.push(request.messages[0].content[0].text)
        wb.setMemoryContext({ root, items: [{ ...note('p', 'postgres'), rating: 1 }] })
        yield { type: 'text-delta', text: '["postgres"]' }
      },
    },
  }, {})
  const items = [note('p', 'postgres'), ...Array.from({ length: 4 }, (_, i) => note(`m${i}`, `other${i}`))]
  wb.setMemoryContext({ root, items })
  assert.deepEqual(await wb.searchMemory(root, '本次使用的数据库 password=example-placeholder'), [])
  assert.doesNotMatch(prompts[0], /example-placeholder/)
  wb.setMemoryContext({ root, items })
  const agent = { session: { id: 's1', header: { cwd: root } } }
  const messages = [{ role: 'user', content: [{ type: 'text', text: '数据库引擎是什么' }] }]
  const decision = { kind: 'enter', messages }
  assert.equal(await wb.injectMemoryContextSemantic({ agent, messages, step: 1 }, decision), decision)
  assert.equal(prompts.length, 2)
  assert.equal(wb.memoryInjectionTraces.length, 0)
})

test('两种宿主会话状态事件均携带会话自己的 cwd', () => {
  const session = { id: 's1', header: { cwd: root } }
  const listeners = new Map()
  const sessions = new Map([[session.id, session]])
  const wb = new Workbench({
    get: name => name === 'sessions' ? sessions : null,
    on: (name, handler) => listeners.set(name, handler),
  }, {})
  const events = []
  wb.broadcast = event => { if (event.type === 'session') events.push(event) }
  wb.subscribeHostEvents()
  listeners.get('api-session/status')('s1', true)
  wb.ingestSessionEvent(session, { seq: 1, type: 'turn/start' })
  wb.ingestSessionEvent(session, { seq: 2, type: 'turn/end' })
  assert.deepEqual(events.map(({ running, cwd }) => [running, cwd]), [[true, root], [true, root], [false, root]])
})
