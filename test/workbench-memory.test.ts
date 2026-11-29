import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectMemoryStore, projectMemoryKey } from '../src/main/project-memory'
import { WorkbenchMemoryService } from '../src/main/workbench'

function sessionEvidence(quote: string): { type: 'session'; quote: string } {
  return { type: 'session', quote }
}

function createStore(): { dir: string; root: string; store: ProjectMemoryStore; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'pw-project-memory-'))
  const root = join(dir, 'project')
  mkdirSync(root, { recursive: true })
  return {
    dir,
    root,
    store: new ProjectMemoryStore(join(dir, 'store')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('项目记忆按项目隔离并可增删改查', () => {
  const fixture = createStore()
  try {
    const added = fixture.store.add({
      root: fixture.root,
      kind: 'decision',
      topic: '架构',
      text: '记忆按项目根目录隔离',
    })
    assert.equal(added.items.length, 1)
    assert.equal(added.items[0].text, '记忆按项目根目录隔离')
    assert.equal(added.items[0].topic, '架构')

    const persisted = fixture.store.read(fixture.root)
    assert.equal(persisted.items.length, 1)
    assert.equal(persisted.available, true)

    const updated = fixture.store.update({
      root: fixture.root,
      id: added.items[0].id,
      kind: 'rule',
      text: '项目记忆不能跨项目读取',
    })
    assert.equal(updated.items[0].kind, 'rule')
    assert.equal(updated.items[0].text, '项目记忆不能跨项目读取')

    const otherRoot = join(fixture.dir, 'other')
    mkdirSync(otherRoot)
    assert.equal(fixture.store.read(otherRoot).items.length, 0)

    const deleted = fixture.store.delete(fixture.root, added.items[0].id)
    assert.equal(deleted.items.length, 1)
    assert.equal(deleted.items[0].status, 'deleted')
  } finally {
    fixture.cleanup()
  }
})

test('项目记忆拒绝重复内容、未知类型和越界文本', () => {
  const fixture = createStore()
  try {
    const input = { root: fixture.root, kind: 'note' as const, text: ' 同一条  记忆 ' }
    fixture.store.add(input)
    assert.throws(
      () => fixture.store.add({ ...input, text: '同一条 记忆' }),
      /已存在相同内容的记忆/,
    )
    assert.throws(
      () => fixture.store.add({ ...input, kind: 'other' as never, text: '另一条' }),
      /未知记忆类型/,
    )
    assert.throws(
      () => fixture.store.add({ ...input, text: '   ' }),
      /记忆内容不能为空/,
    )
    assert.equal(fixture.store.read(fixture.root).items.length, 1)
  } finally {
    fixture.cleanup()
  }
})

test('项目记忆自动提炼开关按项目持久化，普通写操作不会关闭它', () => {
  const fixture = createStore()
  try {
    assert.equal(fixture.store.read(fixture.root).autoExtract, false)
    assert.equal(fixture.store.setAutoExtract(fixture.root, true).autoExtract, true)
    fixture.store.add({ root: fixture.root, kind: 'note', text: '开关不应被写记忆重置' })
    assert.equal(fixture.store.read(fixture.root).autoExtract, true)
    const otherRoot = join(fixture.dir, 'other-auto')
    mkdirSync(otherRoot)
    assert.equal(fixture.store.read(otherRoot).autoExtract, false)
    assert.equal(fixture.store.setAutoExtract(fixture.root, false).autoExtract, false)
  } finally {
    fixture.cleanup()
  }
})

test('项目记忆文件损坏时返回不可用，不抛出到页面', () => {
  const fixture = createStore()
  try {
    fixture.store.add({ root: fixture.root, kind: 'note', text: '先写一条' })
    const files = fixture.dir
    const storeDir = join(files, 'store')
    const hashFile = readFileSync(join(storeDir, readdirName(storeDir)), 'utf8')
    assert.ok(hashFile.includes('先写一条'))
    writeFileSync(join(storeDir, readdirName(storeDir)), '{bad json', 'utf8')
    const broken = fixture.store.read(fixture.root)
    assert.equal(broken.available, false)
    assert.match(broken.error ?? '', /JSON|Unexpected|格式/)
  } finally {
    fixture.cleanup()
  }
})

function readdirName(dir: string): string {
  // 测试只需要目录里唯一的项目记忆文件，避免把 hash 规则复制一份到测试里。
  const name = readdirSync(dir).find(item => item.endsWith('.json'))
  if (!name) throw new Error('没有找到项目记忆文件')
  return name
}

test('提炼候选先进入待确认列表，接受后才成为正式记忆', () => {
  const fixture = createStore()
  try {
    const pending = fixture.store.addCandidates(fixture.root, [
      {
        kind: 'rule',
        text: '只做本地项目记忆',
        topic: '范围',
        reason: '用户明确要求',
        evidence: [sessionEvidence('只做本地项目记忆')],
      },
      {
        kind: 'decision',
        text: '先做手动提炼',
        topic: '方案',
        reason: '可控',
        evidence: [sessionEvidence('先做手动提炼')],
      },
      { kind: 'bad', text: '未知类型应忽略' },
      {
        kind: 'rule',
        text: '只做本地项目记忆',
        evidence: [sessionEvidence('重复')],
      },
    ], 'session-1')
    assert.equal(pending.items.length, 0)
    assert.equal(pending.candidates.length, 2)
    assert.equal(pending.candidates[0].sourceSessionId, 'session-1')
    assert.equal(pending.candidates[0].reason, '用户明确要求')

    const accepted = fixture.store.acceptCandidate(fixture.root, pending.candidates[0].id)
    assert.equal(accepted.items.length, 1)
    assert.equal(accepted.items[0].text, '只做本地项目记忆')
    assert.equal(accepted.candidates.length, 1)

    const dismissed = fixture.store.dismissCandidate(fixture.root, accepted.candidates[0].id)
    assert.equal(dismissed.candidates.length, 0)
    assert.equal(dismissed.items.length, 1)
  } finally {
    fixture.cleanup()
  }
})

test('候选去重会同时避开正式记忆和待确认候选', () => {
  const fixture = createStore()
  try {
    fixture.store.add({ root: fixture.root, kind: 'note', text: '已经确认的事实' })
    const pending = fixture.store.addCandidates(fixture.root, [
      { kind: 'note', text: '已经确认的事实', evidence: [sessionEvidence('已经确认的事实')] },
      { kind: 'note', text: '新的候选', evidence: [sessionEvidence('新的候选')] },
    ])
    assert.equal(pending.candidates.length, 1)
    assert.equal(pending.candidates[0].text, '新的候选')

    // 编辑/新增正式记忆不能把待确认候选一起覆盖掉。
    const added = fixture.store.add({ root: fixture.root, kind: 'rule', text: '新增规则' })
    assert.equal(added.candidates.length, 1)
    assert.equal(fixture.store.read(fixture.root).candidates.length, 1)
  } finally {
    fixture.cleanup()
  }
})

test('新记忆带来源、证据和进度有效期', () => {
  const fixture = createStore()
  try {
    const added = fixture.store.add({
      root: fixture.root,
      kind: 'gotcha',
      topic: '构建',
      text: 'Windows PowerShell 5.1 的中文弯引号会导致脚本解析失败',
      evidence: [sessionEvidence('中文弯引号导致脚本解析失败')],
      provenance: 'observed',
    })
    const item = added.items[0]
    assert.equal(item.provenance, 'observed')
    assert.equal(item.evidence[0].type, 'session')
    assert.equal(item.evidence[0].quote, '中文弯引号导致脚本解析失败')
    assert.equal(item.status, 'active')
    assert.equal(item.confirmedByUser, true)

    const progress = fixture.store.add({
      root: fixture.root,
      kind: 'progress',
      text: 'v3 数据契约已升级',
    })
    const progressItem = progress.items.find(entry => entry.kind === 'progress')
    assert.ok(progressItem?.validUntil)
    assert.ok(Date.parse(progressItem!.validUntil!) > Date.now())
    assert.equal(progressItem?.evidence[0].type, 'manual')
    assert.equal(progressItem?.evidence[0].excerpt, '手工添加')
  } finally {
    fixture.cleanup()
  }
})

test('无证据候选不进入审核，旧 v2 记忆迁移为 legacy 并保留手工证据', () => {
  const fixture = createStore()
  try {
    const pending = fixture.store.addCandidates(fixture.root, [
      { kind: 'note', text: '没有证据的候选' },
    ])
    assert.equal(pending.candidates.length, 0)

    // 手写 v2 文件，模拟升级前的历史数据。
    const storeDir = join(fixture.dir, 'store')
    mkdirSync(storeDir, { recursive: true })
    const legacyRoot = join(fixture.dir, 'legacy-project')
    mkdirSync(legacyRoot)
    writeFileSync(join(storeDir, `${projectMemoryKey(legacyRoot)}.json`), JSON.stringify({
      version: 2,
      root: legacyRoot,
      items: [{ id: 'old-1', kind: 'note', text: '旧版记忆', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }],
    }), 'utf8')
    const legacy = fixture.store.read(legacyRoot)
    assert.equal(legacy.items[0].provenance, 'legacy')
    assert.equal(legacy.items[0].status, 'active')
    assert.equal(legacy.items[0].evidence[0].type, 'manual')
  } finally {
    fixture.cleanup()
  }
})

test('更新会保留旧版本，接受同主题候选要求显式替代', () => {
  const fixture = createStore()
  try {
    const first = fixture.store.add({
      root: fixture.root,
      kind: 'decision',
      topic: '记忆方案',
      text: '先只做候选审核',
    })
    const updated = fixture.store.update({
      root: fixture.root,
      id: first.items[0].id,
      text: '先只做候选审核，再做注入',
    })
    assert.equal(updated.items[0].revisions.length, 1)
    assert.equal(updated.items[0].revisions[0].text, '先只做候选审核')

    const pending = fixture.store.addCandidates(fixture.root, [{
      kind: 'decision',
      topic: '记忆方案',
      text: '改为直接自动写入',
      evidence: [sessionEvidence('改为直接自动写入')],
    }])
    assert.throws(
      () => fixture.store.acceptCandidate(fixture.root, pending.candidates[0].id),
      /已有记忆，请确认是否替代/,
    )
    const accepted = fixture.store.acceptCandidate(fixture.root, pending.candidates[0].id, { supersede: true })
    const old = accepted.items.find(item => item.id === first.items[0].id)
    const next = accepted.items.find(item => item.text === '改为直接自动写入')
    assert.equal(old?.status, 'superseded')
    assert.equal(next?.status, 'active')
    assert.equal(next?.supersedes, first.items[0].id)
  } finally {
    fixture.cleanup()
  }
})

test('自动提炼只在项目开关打开且冷却结束后触发', async () => {
  const fixture = createStore()
  let extracts = 0
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/memory/extract')) extracts += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, sessionId: 'session-test', candidates: [] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const service = new WorkbenchMemoryService(fixture.dir, {
    projectMemoryDir: join(fixture.dir, 'service-store'),
    enginePort: () => port,
  })
  try {
    service.syncProjectContext(fixture.root)
    await service.maybeAutoExtract('session-test')
    assert.equal(extracts, 0, '默认关闭时不能自动提炼')

    service.setAutoExtract(fixture.root, true)
    await service.maybeAutoExtract('session-test')
    assert.equal(extracts, 1)
    // 2 分钟冷却：紧接着的 turn end 不能连续打模型。
    await service.maybeAutoExtract('session-test')
    assert.equal(extracts, 1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fixture.cleanup()
  }
})