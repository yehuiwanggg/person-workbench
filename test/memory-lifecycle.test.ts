import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { DAY, learningFor } from '../src/main/workbench/memory/lifecycle'
import { MAX_PROJECT_ITEMS, ProjectMemoryStore, projectMemoryKey } from '../src/main/workbench/project-memory'

function setup(t: TestContext, global = false) {
  const dir = mkdtempSync(join(tmpdir(), 'pw-memory-v5-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = global ? null : join(dir, 'project')
  const file = join(dir, root ? `${projectMemoryKey(root)}.json` : 'global.json')
  const store = new ProjectMemoryStore(dir, { global })
  const add = (text: string) => store.addAutoItems(root, [
    { kind: 'note', text, evidence: [{ type: 'session', quote: text }] },
  ]).items.find(item => item.text === text)!
  return { dir, root, file, store, add }
}

test('新全局和项目默认自动写入，维护空库不创建文件', t => {
  for (const global of [false, true]) {
    const { root, store, file } = setup(t, global)
    const empty = store.read(root)
    assert.ok(empty.autoWrite && empty.autoExtract)
    assert.equal(store.maintain(root).changed, false)
    assert.equal(existsSync(file), false)
  }
})

test('V4 旧文件读取不改盘，首次维护备份原文并按 V6 默认开启自动开关，不按历史年龄批量归档', t => {
  const { root, store, file, dir } = setup(t)
  const legacy = JSON.stringify({
    version: 4, autoExtract: false, autoWrite: false, root,
    items: [{
      id: 'legacy', text: '项目中的旧笔记', kind: 'note', status: 'active',
      provenance: 'inferred', confirmedByUser: false, updatedAt: '2000-01-01T00:00:00Z',
    }],
  })
  writeFileSync(file, legacy)
  const backup = join(dir, '.v6-backup', basename(file))
  assert.equal(store.read(root).items[0].learning?.rating, null)
  assert.equal(existsSync(backup), false)
  assert.ok(store.read(root).autoExtract && store.read(root).autoWrite)
  const now = Date.now()
  assert.equal(store.maintain(root, now).archived, 0)
  const current = store.read(root)
  assert.equal(current.items[0].learning?.observedAt, new Date(now).toISOString())
  assert.equal(current.items[0].learning?.sourceProjectId, projectMemoryKey(root!))
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 6)
  assert.ok(current.autoExtract && current.autoWrite)
  store.rate(root, 'legacy', 4)
  assert.equal(readFileSync(backup, 'utf8'), legacy)
})

test('V5 旧默认关闭迁移为全开；写入 V6 后用户手动关闭会被保留', t => {
  const first = setup(t)
  writeFileSync(first.file, JSON.stringify({
    version: 5, autoExtract: false, autoWrite: false, root: first.root, items: [], candidates: [],
  }))
  assert.ok(first.store.read(first.root).autoExtract && first.store.read(first.root).autoWrite)
  first.store.maintain(first.root)
  const upgraded = JSON.parse(readFileSync(first.file, 'utf8'))
  assert.equal(upgraded.version, 6)
  assert.equal(upgraded.autoExtract, true)
  assert.equal(upgraded.autoWrite, true)

  const second = setup(t)
  writeFileSync(second.file, JSON.stringify({
    version: 6, autoExtract: false, autoWrite: false, root: second.root, items: [], candidates: [],
  }))
  const disabled = second.store.read(second.root)
  assert.equal(disabled.autoExtract, false)
  assert.equal(disabled.autoWrite, false)
  second.store.maintain(second.root)
  const kept = JSON.parse(readFileSync(second.file, 'utf8'))
  assert.equal(kept.autoExtract, false)
  assert.equal(kept.autoWrite, false)
})

test('损坏条目和未知未来版本拒绝自动覆盖', t => {
  const { root, store, file } = setup(t)
  for (const data of [{ version: 7, items: [] }, { version: 6, items: [null] }]) {
    const raw = JSON.stringify(data)
    writeFileSync(file, raw)
    assert.equal(store.read(root).available, false)
    assert.throws(() => store.maintain(root))
    assert.throws(() => store.mutateItems(root, () => []))
    assert.equal(readFileSync(file, 'utf8'), raw)
  }
})

test('评分立即生效，一星归档后允许改分、撤销和恢复，拒绝非法评分', t => {
  const { store, root, add } = setup(t)
  const item = add('业务规则')
  for (const rating of [0, -1, 6, '5', 1.5, undefined, NaN]) {
    assert.throws(() => store.rate(root, item.id, rating), /评分/)
  }
  assert.throws(() => store.rate(root, 'missing', 1), /不存在/)
  const scores = [1, 2, 3, 4, 5].map(rating => {
    const current = store.rate(root, item.id, rating).items[0]
    assert.equal(current.status, rating === 1 ? 'archived' : 'active')
    assert.equal(current.learning?.protected, rating === 5)
    assert.equal(current.updatedAt, item.updatedAt)
    return current.learning!.weight
  })
  assert.equal(scores[0], 0)
  assert.ok(scores.every((score, index) => !index || scores[index - 1] < score))
  store.rate(root, item.id, 1)
  const restored = store.restore(root, item.id).items[0]
  assert.equal(restored.status, 'active')
  assert.equal(restored.learning?.protected, false)
  assert.equal(restored.learning?.rating, null)
  assert.equal(restored.learning?.archivedAt, null)
  assert.equal(store.maintain(root).archived, 0)
  store.rate(root, item.id, 1)
  assert.equal(store.rate(root, item.id, null).items[0].status, 'active')
  store.delete(root, item.id)
  assert.throws(() => store.rate(root, item.id, 4), /删除/)
})

test('仅有效使用提高权重，纠正与时间降低权重，批量整理不覆盖候选和开关', t => {
  const { store, root, add } = setup(t)
  const item = add('常见问题')
  store.setAutoWrite(root, false)
  store.addCandidates(root, [{ kind: 'note', text: '候选', evidence: [{ type: 'session', quote: '候选' }] }])
  const learning = item.learning!
  const injected = { ...learning, injectionCount: 50, lastInjectedAt: new Date().toISOString() }
  assert.equal(learningFor({ ...item, learning: injected }).weight, learning.weight)
  const changed = store.mutateItems(root, items => items.map(row => ({
    ...row, learning: { ...injected, effectiveUseCount: 4, lastUsedAt: new Date().toISOString() },
  })))
  assert.equal(changed.candidates[0].text, '候选')
  assert.ok(changed.autoExtract && !changed.autoWrite)
  const used = changed.items[0].learning!
  assert.ok(used.weight > learning.weight)
  assert.ok(learningFor({ ...item, learning: { ...used, correctionCount: 2 } }).weight < used.weight)
  assert.ok(learningFor(changed.items[0], Date.now() + 100 * DAY).weight < used.weight)
})

test('低权重且超过 60 天无人使用才归档，30 天后先模拟，次日复查清除', t => {
  const { store, root, add, dir, file } = setup(t, true)
  const item = add('短期低分笔记')
  store.rate(root, item.id, 2)
  store.mutateItems(root, rows => rows.map(row => ({ ...row, learning: { ...row.learning!, correctionCount: 5 } })))
  const now = Date.now()
  assert.equal(store.maintain(root, now + 59 * DAY).archived, 0)
  assert.equal(store.maintain(root, now + 61 * DAY).archived, 1)
  assert.equal(store.maintain(root, now + 90 * DAY).simulated, 0)
  assert.equal(store.maintain(root, now + 91 * DAY).simulated, 1)
  assert.equal(store.maintain(root, now + 91 * DAY).changed, false)
  assert.ok(readFileSync(file, 'utf8').includes(item.text))
  const resumed = new ProjectMemoryStore(dir, { global: true })
  assert.equal(resumed.maintain(root, now + 92 * DAY).removed, 1)
  assert.equal(resumed.read(root).items.length, 0)
  assert.equal(readFileSync(file, 'utf8').includes(item.text), false)
})

test('已预演的一星条目恢复后不会被旧预演删除', t => {
  const { store, root, add } = setup(t, true)
  const item = add('仍然有效')
  store.rate(root, item.id, 1)
  const now = Date.now()
  assert.equal(store.maintain(root, now + 31 * DAY).simulated, 1)
  store.restore(root, item.id)
  assert.equal(store.maintain(root, now + 32 * DAY).removed, 0)
  assert.equal(store.read(root).items[0].status, 'active')
})

test('手工、明确要求、五星不能被长期闲置自动清除，过期内容不因评分复活', t => {
  const { store, root, add } = setup(t, true)
  store.add({ root, kind: 'note', text: '手工' })
  const explicit = add('用户明确要求')
  store.mutateItems(root, items => items.map(row => row.id === explicit.id ? { ...row, provenance: 'explicit' } : row))
  store.rate(root, explicit.id, 5)
  store.rate(root, explicit.id, null)
  const protectedItem = add('提炼时明确要求保留')
  store.mutateItems(root, items => items.map(row => row.id === protectedItem.id
    ? { ...row, learning: { ...row.learning!, protected: true } } : row))
  const five = add('五星')
  store.rate(root, five.id, 5)
  const expired = store.add({ root, kind: 'progress', text: '旧进度', validUntil: '2000-01-01' })
    .items.find(row => row.text === '旧进度')!
  assert.equal(store.rate(root, expired.id, 5).items.find(row => row.id === expired.id)?.status, 'expired')
  const now = Date.now()
  assert.equal(store.maintain(root, now + 1000 * DAY).archived, 0)
  assert.equal(store.read(root).items.every(row => row.learning?.protected), true)
})

test('项目久未开启时衰减较慢，持续活跃时才正常遗忘', t => {
  const { store, root, add } = setup(t)
  add('架构笔记')
  const now = Date.now()
  assert.equal(store.maintain(root, now + 150 * DAY).archived, 0)
  for (const day of [170, 190, 210]) store.maintain(root, now + day * DAY)
  assert.equal(store.read(root).items[0].status, 'archived')
})

test('归档和墓碑不挤掉 500 条活跃记忆，容量超额整批拒绝并保留原文', t => {
  const { store, root, file, add } = setup(t)
  const template = add('模板')
  store.mutateItems(root, () => [
    { ...template, id: 'archive', status: 'archived' },
    { ...template, id: 'deleted', status: 'deleted' },
    ...Array.from({ length: MAX_PROJECT_ITEMS }, (_, index) => ({ ...template, id: `${index}`, text: `记录 ${index}` })),
  ])
  const before = readFileSync(file, 'utf8')
  assert.throws(() => store.mutateItems(root, items => [...items, template]), /500/)
  assert.throws(() => store.restore(root, 'archive'), /500/)
  assert.throws(() => add('超过容量'), /500/)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.equal(store.read(root).items.length, MAX_PROJECT_ITEMS + 2)
  store.delete(root, '0')
  assert.equal(add('新记录').status, 'active')
  assert.ok(store.read(root).items.some(item => item.text === `记录 ${MAX_PROJECT_ITEMS - 1}`))
})
