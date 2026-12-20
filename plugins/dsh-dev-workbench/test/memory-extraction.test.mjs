import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { extractMemoryCandidates, MEMORY_INJECT_MARKER } from '../lib/memory-api.js'

const root = resolve('example-project')
const prompt = '以后所有项目都使用中文回答，默认提供简短结论。'
const answer = '已将项目构建方式改为 Maven。'
const user = (text, kind = 'user') => ({ role: 'user', source: { kind }, content: [{ type: 'text', text }] })
const assistant = text => ({ role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] })
const known = (id, text, scope = 'project', rating = null) => ({ id, scope, kind: 'rule', topic: '偏好', text, rating })
const globalRule = { action: 'create', scope: 'global', kind: 'rule', text: '使用中文回答', quote: '所有项目都使用中文回答' }

function fixture(messages = [user(prompt), assistant(answer)]) {
  const session = { id: 'session-demo', header: { cwd: resolve(root, 'src') }, deriveMessages: () => messages }
  const traces = []
  const wb = { findSession: id => id === session.id ? session : null, memoryInjectionTraces: traces }
  const calls = []
  const run = (result = { candidates: [] }, options = {}) => extractMemoryCandidates({
    llm: { async *stream(request) {
      calls.push(request.messages[0].content[0].text)
      yield { type: 'text-delta', text: typeof result === 'string' ? result : JSON.stringify(result) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } },
  }, wb, { auto: true, root, sessionId: session.id, provider: 'mock', model: 'fake', scope: 'both', ...options })
  return { run, session, messages, traces, calls }
}

test('一次提炼两种范围，携带评分偏好，游标跳过已处理内容', async () => {
  const { run, messages, calls } = fixture()
  const projectFact = { action: 'create', scope: 'project', kind: 'note', text: '用 Maven 构建', quote: answer }
  const first = await run({ candidates: [globalRule, projectFact] }, {
    existing: [known('liked', '按模块拆分', 'global', 5)], preferences: '重视通用开发规范',
  })
  assert.equal(calls.length, 1)
  assert.equal(JSON.parse(calls[0]).existing[0].rating, 5)
  assert.equal(JSON.parse(calls[0]).preferences, '重视通用开发规范')
  assert.deepEqual(first.candidates.map(row => [row.scope, row.userEvidence]), [['global', true], ['project', false]])
  assert.deepEqual(first.candidates[0].evidence, [{ type: 'session', quote: globalRule.quote, sessionId: 'session-demo' }])
  assert.ok(first.cursor && !first.cursor.includes(prompt))
  assert.equal((await run(undefined, { cursor: first.cursor })).cursor, first.cursor)
  assert.equal(calls.length, 1)
  messages.push(user('以后不要输出过多的解释。'))
  const second = await run({ candidates: [globalRule] }, { cursor: first.cursor })
  assert.notEqual(second.cursor, first.cursor)
  assert.deepEqual(second.candidates, [])
  assert.deepEqual(JSON.parse(calls[1]).messages, [{ role: 'user', text: '以后不要输出过多的解释。' }])
})

test('子会话、自动消息、注入上下文、工具和临时命令不产生记忆', async () => {
  const { run, session, calls, messages } = fixture([
    user('项目自动规则', 'project-memory'), user('请每天总结', 'schedule'), assistant('已总结工作进展。'),
    user('助手转发', 'agent-message'), user('【工作台运行提示】工作台运行要求'), user(`${MEMORY_INJECT_MARKER}\n注入内容`),
    user('<system-reminder>提示</system-reminder>'), user('This is an automatically generated checkpoint ...'),
    { role: 'tool', content: [{ type: 'text', text: '工具输出' }] }, user('npm run check'), user('好的'), assistant('收到。'),
  ])
  await run()
  assert.equal(calls.length, 0)
  messages.push(user(prompt))
  session.header.origin = 'subagent'
  assert.deepEqual((await run()).candidates, [])
  assert.equal(calls.length, 0)
  delete session.header.origin
  await run()
  assert.deepEqual(JSON.parse(calls[0]).messages, [{ role: 'user', text: prompt }])
})

test('验证工作目录与范围，单范围提炼不能修改另一范围', async () => {
  const { run, calls } = fixture()
  await assert.rejects(run(undefined, { root: root + '-other', scope: 'global' }), /不属于/)
  await assert.rejects(run(undefined, { root: undefined }), /范围无效/)
  await assert.rejects(run(undefined, { scope: 'all' }), /范围无效/)
  await assert.rejects(run(undefined, { sessionId: '' }), /没有找到/)
  assert.equal(calls.length, 0)
  const project = await run({ candidates: [globalRule] }, { scope: 'project', existing: [known('a', '不同范围', 'global')] })
  assert.deepEqual(project.candidates, [])
  assert.deepEqual(JSON.parse(calls[0]).existing, [])
  const global = await run({ candidates: [globalRule] }, { scope: 'global', root: undefined })
  assert.equal(global.candidates.length, 1)
})

test('全局仅接受用户原话，拦截助手自证、伪造引用、项目私有信息及凭据', async () => {
  const { run, calls } = fixture([user(prompt), assistant(answer), user('这个项目只能使用 MySQL。'),
    user('临时配置 password=example-value，token: test-value'), user('登录 203.0.113.11，密码：测试内容。')])
  const result = await run({ candidates: [
    { ...globalRule, text: '使用 Maven', quote: answer, userEvidence: true },
    { ...globalRule, text: '只用 MySQL', quote: '只能使用 MySQL' },
    { ...globalRule, text: '伪造结论', quote: '用户没有这样说过' },
    { ...globalRule, text: '保存部署地址 203.0.113.11' },
    { ...globalRule, text: '凭据', reason: 'password=example-value' },
    { ...globalRule, text: 'example-project 的偏好' },
    { ...globalRule, text: '账号信息', quote: '临时配置 [已隐藏]' },
    globalRule,
  ] }, { existing: [known('a', '邮箱 example@example.org')], preferences: 'token=example-secret' })
  assert.doesNotMatch(calls[0], /example-value|test-value|203\.0\.113\.11|测试内容|example@example|example-secret/)
  assert.deepEqual(result.candidates.map(item => item.text), [globalRule.text])
})

test('使用和纠正只接受同会话注入 ID 与对应角色的逐字证据，重复请求不计数', async () => {
  const { run, traces } = fixture([user('不对，应该使用 Maven 进行构建。'), assistant(answer)])
  const existing = [known('a', '用 Maven 打包'), known('b', '使用 Gradle 构建'), known('c', '未注入'), known('d', '被注入但没使用')]
  traces.push({ sessionId: 'demo', ids: ['a', 'b', 'd'], at: 12 }, { sessionId: 'other', ids: ['c'], at: 15 })
  const raw = { candidates: [], used: [
    { id: 'a', quote: answer }, { id: 'c', quote: answer }, { id: 'd', quote: '编造回答证据' }, { id: 'b', quote: answer },
  ], corrected: [{ id: 'a', quote: answer }, { id: 'b', quote: '不对，应该使用 Maven' }] }
  const result = await run(raw, { existing })
  assert.deepEqual(result.injectedIds, ['a', 'b', 'd'])
  assert.deepEqual(result.usedIds, ['a'])
  assert.deepEqual(result.correctedIds, ['b'])
  const repeat = await run(raw, { existing, cursor: result.cursor })
  assert.deepEqual(repeat.injectedIds, [])
  assert.deepEqual(repeat.usedIds, [])
})

test('更新、替代、强化与跨范围调整必须指向有效目标并遵守来源约束', async () => {
  const { run } = fixture()
  const existing = [known('a', '偏好使用英文'), known('b', '允许英文回复', 'global')]
  for (const action of ['reinforce', 'merge', 'update', 'supersede', 'promote', 'demote']) {
    const scope = action === 'promote' ? 'global' : 'project'
    const targetId = action === 'demote' ? 'b' : 'a'
    const op = { ...globalRule, action, targetId, scope }
    const result = await run({ candidates: [
      { ...op, targetId: 'missing' }, { ...op, scope: scope === 'global' ? 'project' : 'global' }, op,
    ] }, { existing })
    assert.deepEqual(result.candidates.map(row => [row.action, row.targetId, row.scope]), [[action, targetId, scope]])
  }
})

test('后台复查只允许合并同范围同类型的近似重复项，保留原文，禁止编造证据', async () => {
  const { run } = fixture([])
  const text = '所有功能都需要按模块拆分'
  const existing = [known('a', text, 'project', 5), known('b', text + '。'), known('c', text, 'global'), known('d', '所有功能都不需要按模块拆分')]
  const candidates = ['c', 'd', 'b'].map(sourceId => ({ action: 'merge', sourceId, targetId: 'a', text: '不能覆盖原文' }))
  assert.deepEqual((await run({ candidates }, { existing })).candidates, [])
  const reviewed = await run({ candidates }, { existing, review: true })
  assert.equal(reviewed.candidates.length, 1)
  assert.equal(reviewed.candidates[0].text, text)
  assert.equal(reviewed.candidates[0].sourceId, 'b')
  assert.deepEqual(reviewed.candidates[0].evidence, [])
})

test('超长消息按游标分批，不跳过中间内容，压缩后仅恢复最新一轮', async () => {
  const long = '前'.repeat(24000) + '中'.repeat(20000) + '最后一段'
  const { run, calls, messages } = fixture([user(long), assistant(answer)])
  const first = await run()
  assert.equal(first.hasMore, true)
  const second = await run(undefined, { cursor: first.cursor })
  assert.equal(second.hasMore, false)
  assert.equal(calls.flatMap(call => JSON.parse(call).messages).map(row => row.text).join(''), long + answer)
  messages.splice(0, 2, user('旧消息已被压缩。'), user('新一轮开始。'))
  await run(undefined, { cursor: second.cursor })
  assert.deepEqual(JSON.parse(calls[2]).messages, [{ role: 'user', text: '新一轮开始。' }])
})

test('自动提炼拒绝不完整结果，手动提炼保留候选数组协议', async () => {
  const { run } = fixture()
  await assert.rejects(run('invalid'), /无法解析/)
  await assert.rejects(run({}), /格式不正确/)
  const manual = await run([globalRule], { auto: false })
  assert.equal(manual.candidates[0].evidence[0].sessionId, 'session-demo')
  assert.equal(manual.candidates[0].provenance, 'inferred')
  assert.equal(manual.transcript.messages, 2)
  assert.equal(manual.model.model, 'fake')
})

test('60 条摘要共享长度预算，单纯复述和肯定反馈不记作实际使用与纠正', async () => {
  const { run, calls, traces } = fixture([user('做得不错，保持这个习惯。'), assistant('使用中文进行回答。')])
  const existing = Array.from({ length: 59 }, (_, i) => known(String(i), '长正文'.repeat(200)))
  existing.push(known('last', '使用中文进行回答'))
  traces.push({ sessionId: 'demo', ids: ['last'], at: 15 })
  const result = await run({
    candidates: [], used: [{ id: 'last', quote: '使用中文进行回答。' }], corrected: [{ id: 'last', quote: '做得不错，保持这个习惯。' }],
  }, { existing })
  const input = JSON.parse(calls[0])
  assert.equal(input.existing.length, 60)
  assert.equal(input.existing[0].id, 'last')
  assert.ok(input.existing.reduce((sum, entry) => sum + entry.text.length, 0) <= 15000)
  assert.deepEqual(result.usedIds, [])
  assert.deepEqual(result.correctedIds, [])
})
