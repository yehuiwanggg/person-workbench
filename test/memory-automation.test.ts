import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkbenchMemoryService } from '../src/main/workbench/workbench'
import { MemoryScheduler } from '../src/main/workbench/memory/scheduler'
import { MemoryFeedback } from '../src/main/workbench/memory/feedback'

type Body = { sessionId: string; root: string; scope: string; cursor?: string; preferences: string; review: boolean }

async function setup(t: TestContext, reply: (_body: Body) => object | Promise<object>) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-learning-'))
  const root = join(dir, 'project')
  const requests: Body[] = []
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    if (!req.url?.endsWith('/memory/extract')) { res.end('{}'); return }
    const body = JSON.parse(data) as Body
    requests.push(body)
    res.end(JSON.stringify({ sessionId: body.sessionId, cursor: 'cursor-' + requests.length, candidates: [], ...await reply(body) }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('缺少监听端口')
  const create = () => new WorkbenchMemoryService(dir, { enginePort: () => address.port })
  const service = create()
  service.syncProjectContext(root)
  t.after(async () => {
    service.dispose()
    await new Promise<void>(resolve => server.close(() => resolve()))
    assert.ok(dir.startsWith(join(tmpdir(), 'wb-learning-')))
    rmSync(dir, { recursive: true, force: true })
  })
  return { service, root, dir, requests, create }
}

function row(text: string, scope = 'project', patch = {}) {
  return { kind: 'rule', action: 'create', text, scope, userEvidence: true, topic: '约定',
    evidence: [{ type: 'session', quote: text }], ...patch }
}

test('单轮只发一次请求，识别不同范围，重启后接续已保存的增量游标', async t => {
  const { service, root, requests, create } = await setup(t, () => ({ candidates: [
    row('所有项目都使用中文回复', 'global'), row('本项目只运行本地测试'),
    row('当前项目端口为 8080', 'global'), row('没有原话', 'project', { evidence: [] }),
    row('不要保存 password=example'),
  ] }))
  await service.maybeAutoExtract('session-1', join(root, 'src'))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].scope, 'both')
  const { project, global } = service.getOverview(root)
  assert.deepEqual(global.items.map(i => i.text), ['所有项目都使用中文回复'])
  assert.equal(project.items.length, 2)
  service.dispose()
  const next = create()
  try {
    next.syncProjectContext(root)
    await next.maybeAutoExtract('1', root)
    assert.equal(requests[1].cursor, 'cursor-1')
    assert.equal(next.getOverview(root).project.items.length, 2)
  } finally { next.dispose() }
})

test('一星停止使用并抑制改写，恢复可取消反馈，只给实际采用的条目加分', async t => {
  let id = ''
  const { service, root } = await setup(t, () => ({ candidates: [row('提交前必须执行完整的类型检查。')], usedIds: [id] }))
  const item = service.addProjectItem({ root, text: '提交前必须执行完整类型检查', kind: 'rule' }).project.items[0]
  id = item.id
  service.rate(root, id, 1)
  await service.maybeAutoExtract('vote')
  assert.equal(service.getOverview(root).project.items.length, 1)
  assert.equal(service.restore(root, id).project.items[0].learning?.rating, null)
  const event = { root, projectIds: [id, id], globalIds: [], at: Date.now() }
  service.recordInjection(event)
  service.recordInjection(event)
  const shown = service.getOverview(root).project.items[0].learning!
  assert.equal(shown.injectionCount, 1)
  assert.equal(shown.effectiveUseCount, 0)
  await service.maybeAutoExtract('used')
  const adopted = service.getOverview(root).project.items.find(i => i.id === id)!.learning!
  assert.equal(adopted.effectiveUseCount, 1)
  assert.ok(adopted.weight > shown.weight)
})

test('重复评分按最终选择计一次，三条独立反馈才影响同类偏好，不跨项目共享正文', async t => {
  const { service, root, dir, requests } = await setup(t, () => ({}))
  const other = join(dir, 'other')
  const ids = [1, 2, 3].map(n => service.addProjectItem({ root, text: `项目私有内容${n}`, kind: 'note' }).project.items[0].id)
  for (const id of ids) service.rate(root, id, 2)
  await service.maybeAutoExtract('negative')
  assert.match(requests[0].preferences, /从严/)
  for (const id of ids) service.rate(root, id, 5)
  await service.maybeAutoExtract('positive')
  assert.match(requests[1].preferences, /优先/)
  service.syncProjectContext(other)
  await service.maybeAutoExtract('different')
  assert.equal(requests[2].preferences, '')
  assert.doesNotMatch(JSON.stringify(requests[2]), /项目私有内容/)
  assert.equal(new MemoryFeedback(join(dir, 'memory')).supportedAcrossProjects('项目私有内容1'), false)
})

test('后到的模型结果不覆盖改分和已关闭的范围，切换项目也不会串写', async t => {
  let targetId = ''
  const setupResult = await setup(t, body => {
    if (body.sessionId === 'changed') setupResult.service.rate(body.root, targetId, 5)
    if (body.sessionId === 'disabled') setupResult.service.setAutoExtract(body.root, false)
    return { candidates: [targetId ? row('改为运行全部命令', 'project', { targetId, action: 'update' }) : row('只运行测试')] }
  })
  const { service, dir, root } = setupResult
  const other = join(dir, 'other')
  service.syncProjectContext(other)
  await service.maybeAutoExtract('old', root)
  targetId = service.getOverview(root).project.items[0].id
  await service.maybeAutoExtract('changed', root)
  assert.equal(service.getOverview(root).project.items[0].text, '只运行测试')
  targetId = ''
  await service.maybeAutoExtract('disabled', other)
  assert.equal(service.getOverview(other).project.items.length, 0)
})

test('同主题新决定可以替代旧结论，明确要求与不相关条目不可被覆盖', async t => {
  let targetId = ''
  const { service, root } = await setup(t, () => ({ candidates: targetId
    ? [row('数据库改用 PostgreSQL', 'project', { action: 'supersede', targetId })]
    : [row('数据库使用 MySQL'), row('记住每次都要核实工作目录')] }))
  await service.maybeAutoExtract('first')
  targetId = service.getOverview(root).project.items.find(i => i.text.includes('MySQL'))!.id
  await service.maybeAutoExtract('second')
  const items = service.getOverview(root).project.items
  assert.equal(items.find(i => i.id === targetId)?.status, 'superseded')
  assert.equal(items.find(i => i.text.includes('PostgreSQL'))?.supersedes, targetId)
  assert.ok(items.find(i => i.text.includes('记住'))?.learning?.protected)
})

test('后台调度合并冷却期尾轮，并按最具体的项目根分配任务', async () => {
  let count = 0
  const scheduler = new MemoryScheduler(async () => { count++; return false }, 20)
  try {
    const child = join(tmpdir(), 'child')
    scheduler.register(tmpdir())
    scheduler.register(child)
    assert.equal(scheduler.resolve(join(child, 'src'), tmpdir()), child)
    await scheduler.enqueue(child, 'turn')
    await scheduler.enqueue(child, 'turn')
    await scheduler.enqueue(child, 'turn')
    assert.equal(count, 1)
    await delay(65)
    assert.equal(count, 2)
  } finally { scheduler.dispose() }
})

test('独立设计和视频项目登记后各自归属自己的记忆，不借用最近开发项目', async t => {
  const { service, root, dir, requests } = await setup(t, body => ({
    candidates: [row(`${body.root} 的项目约定`)],
  }))
  const design = join(dir, 'Designs', 'Hotel')
  const video = join(dir, 'Videos', 'launch')
  service.registerProjectRoots([design, video])
  await service.maybeAutoExtract('design-turn', design)
  await service.maybeAutoExtract('video-turn', video)
  assert.deepEqual(requests.map(item => item.root), [design, video])
  assert.equal(service.getOverview(design).project.items.length, 1)
  assert.equal(service.getOverview(video).project.items.length, 1)
  assert.equal(service.getOverview(root).project.items.length, 0)
  // 未登记的陌生目录仍不会借用当前开发项目。
  const before = requests.length
  await service.maybeAutoExtract('unknown-turn', join(dir, 'Unknown'))
  assert.equal(requests.length, before)
})

test('项目规则升为全局后，仅来源项目的明确限定可将其收回', async t => {
  let targetId = ''
  const text = '运行测试前检查配置'
  const { service, root, dir } = await setup(t, body => {
    if (body.sessionId === 'seed') return { candidates: [row(text)] }
    const promote = body.sessionId === 'promote'
    const quote = promote ? `以后所有项目都${text}` : `只在这个项目${text}`
    return { candidates: [row(text, promote ? 'global' : 'project', {
      targetId, action: promote ? 'promote' : 'demote', evidence: [{ type: 'session', quote }],
    })] }
  })
  await service.maybeAutoExtract('seed')
  targetId = service.getOverview(root).project.items[0].id
  await service.maybeAutoExtract('promote')
  const promoted = service.getOverview(root)
  assert.equal(promoted.project.items[0].status, 'superseded')
  assert.equal(promoted.global.items[0].status, 'active')
  targetId = promoted.global.items[0].id
  const other = join(dir, 'second')
  service.syncProjectContext(other)
  await service.maybeAutoExtract('wrong-project')
  assert.equal(service.getOverview(other).project.items.length, 0)
  assert.equal(service.getOverview(root).global.items[0].status, 'active')
  await service.maybeAutoExtract('demote', root)
  assert.equal(service.getOverview(root).global.items[0].status, 'superseded')
  assert.equal(service.getOverview(root).project.items.filter(i => i.status === 'active').length, 1)
})

test('三个项目分别认可通用规则才产生跨项目偏好，负反馈可撤销此判断', async t => {
  const { service, dir } = await setup(t, () => ({}))
  const text = '按模块拆分界面组件'
  const shared = () => new MemoryFeedback(join(dir, 'memory')).supportedAcrossProjects(text)
  for (const n of [1, 2, 3]) {
    const project = join(dir, `p-${n}`)
    const id = service.addProjectItem({ root: project, text, kind: 'rule' }).project.items[0].id
    service.rate(project, id, 5)
    assert.equal(shared(), n === 3)
    if (n === 3) service.rate(project, id, 2)
  }
  assert.equal(shared(), false)
})

test('周复查不会重放相同游标的使用反馈，也不会跨范围重复创建规则', async t => {
  let id = ''
  const text = '所有项目在提交前核对变更'
  const { service, root, requests, create } = await setup(t, body => ({
    usedIds: [id], cursor: body.cursor || 'one', candidates: [row(text), row('所有项目的通用说明', 'global')],
  }))
  id = service.addGlobalItem({ text, kind: 'rule' }).global.items[0].id
  service.recordInjection({ root, globalIds: [id], at: Date.now() })
  await service.maybeAutoExtract('review', root)
  assert.equal(service.getOverview(root).project.items.length, 0)
  service.dispose()
  const next = create()
  try {
    next.syncProjectContext(root)
    await next.maybeAutoExtract('review', root)
    assert.equal(requests[1].review, true)
    assert.equal(next.getOverview(root).global.items.find(i => i.id === id)?.learning?.effectiveUseCount, 1)
  } finally { next.dispose() }
})
