import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_PROJECT_CANDIDATES, ProjectMemoryStore, projectMemoryKey } from '../src/main/workbench/project-memory'
import { WorkbenchMemoryService } from '../src/main/workbench/workbench'
import { snapshotMemoryItems } from '../src/main/workbench/memory-snapshot'
import type { ProjectMemoryItem } from '../src/shared/workbench'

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

test('项目记忆自动提炼和自动写入开关按项目持久化，普通写操作不会重置', () => {
  const fixture = createStore()
  try {
    assert.equal(fixture.store.read(fixture.root).autoExtract, true)
    assert.equal(fixture.store.read(fixture.root).autoWrite, true)
    assert.equal(fixture.store.setAutoExtract(fixture.root, true).autoExtract, true)
    assert.equal(fixture.store.setAutoWrite(fixture.root, true).autoWrite, true)
    fixture.store.add({ root: fixture.root, kind: 'note', text: '开关不应被写记忆重置' })
    const afterAdd = fixture.store.read(fixture.root)
    assert.equal(afterAdd.autoExtract, true)
    assert.equal(afterAdd.autoWrite, true)
    const otherRoot = join(fixture.dir, 'other-auto')
    mkdirSync(otherRoot)
    assert.equal(fixture.store.read(otherRoot).autoExtract, true)
    assert.equal(fixture.store.read(otherRoot).autoWrite, true)
    // 关掉自动提炼必须同时关掉自动写入，避免下次打开时悄悄恢复无审核写入。
    const disabled = fixture.store.setAutoExtract(fixture.root, false)
    assert.equal(disabled.autoExtract, false)
    assert.equal(disabled.autoWrite, false)
    assert.throws(
      () => fixture.store.setAutoWrite(fixture.root, true),
      /请先开启自动提炼/,
    )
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

test('候选可以在接受前修改，修改后的内容才写入正式记忆', () => {
  const fixture = createStore()
  try {
    const pending = fixture.store.addCandidates(fixture.root, [{
      kind: 'note',
      topic: '旧主题',
      text: '模型原始措辞',
      evidence: [sessionEvidence('模型原始措辞')],
    }])
    const id = pending.candidates[0].id
    const edited = fixture.store.updateCandidate({
      root: fixture.root,
      id,
      kind: 'rule',
      topic: '项目规则',
      text: '用户改过的正式规则',
    })
    assert.equal(edited.candidates[0].kind, 'rule')
    assert.equal(edited.candidates[0].topic, '项目规则')
    assert.equal(edited.candidates[0].text, '用户改过的正式规则')
    assert.throws(
      () => fixture.store.updateCandidate({ root: fixture.root, id, text: '   ' }),
      /记忆内容不能为空/,
    )
    const accepted = fixture.store.acceptCandidate(fixture.root, id)
    assert.equal(accepted.items[0].kind, 'rule')
    assert.equal(accepted.items[0].text, '用户改过的正式规则')
    assert.equal(accepted.items[0].topic, '项目规则')

    const second = fixture.store.addCandidates(fixture.root, [{
      kind: 'rule',
      text: '第二条候选',
      evidence: [sessionEvidence('第二条候选')],
    }])
    assert.throws(
      () => fixture.store.updateCandidate({
        root: fixture.root,
        id: second.candidates[0].id,
        text: '用户改过的正式规则',
      }),
      /已存在相同内容的记忆/,
    )
  } finally {
    fixture.cleanup()
  }
})

test('自动写入直接成为正式记忆，但跳过无证据、重复和同主题冲突', () => {
  const fixture = createStore()
  try {
    fixture.store.setAutoExtract(fixture.root, true)
    fixture.store.setAutoWrite(fixture.root, true)
    fixture.store.add({
      root: fixture.root,
      kind: 'decision',
      topic: '构建',
      text: '构建统一使用 pnpm',
    })
    const next = fixture.store.addAutoItems(fixture.root, [
      {
        kind: 'rule',
        topic: '依赖',
        text: '本项目使用 pnpm 9 管理依赖',
        evidence: [sessionEvidence('本项目使用 pnpm 9 管理依赖')],
      },
      { kind: 'note', text: '无证据的自动候选' },
      {
        kind: 'decision',
        topic: '构建',
        text: '构建统一使用 pnpm',
        evidence: [sessionEvidence('构建统一使用 pnpm')],
      },
      {
        kind: 'decision',
        topic: '构建',
        text: '构建改用 npm',
        evidence: [sessionEvidence('构建改用 npm')],
      },
      {
        kind: 'gotcha',
        text: 'Windows PowerShell 5.1 不认中文弯引号',
        evidence: [sessionEvidence('Windows PowerShell 5.1 不认中文弯引号')],
      },
    ])
    assert.equal(next.items.length, 3)
    assert.equal(next.candidates.length, 0)
    assert.equal(next.autoWrite, true)
    const inferred = next.items.find(item => item.text === '本项目使用 pnpm 9 管理依赖')
    assert.equal(inferred?.provenance, 'inferred')
    assert.equal(inferred?.confirmedByUser, false)
    assert.equal(inferred?.status, 'active')
    assert.equal(inferred?.evidence[0].quote, '本项目使用 pnpm 9 管理依赖')
    assert.equal(next.items.some(item => item.text === '构建改用 npm'), false)
    assert.equal(next.items.some(item => item.text === '无证据的自动候选'), false)
  } finally {
    fixture.cleanup()
  }
})

test('自动提炼开启自动写入时，turn end 直接把候选写成正式记忆', async () => {
  const fixture = createStore()
  const storeDir = join(fixture.dir, 'service-auto-store')
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    if (request.url?.endsWith('/memory/extract')) {
      response.end(JSON.stringify({
        ok: true,
        sessionId: 'session-auto',
        candidates: [{
          kind: 'rule',
          text: '自动写入也要保留会话证据',
          topic: '自动',
          reason: '测试',
          evidence: [sessionEvidence('自动写入也要保留会话证据')],
        }],
      }))
      return
    }
    response.end(JSON.stringify({ ok: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const service = new WorkbenchMemoryService(fixture.dir, {
    projectMemoryDir: storeDir,
    enginePort: () => port,
  })
  try {
    service.syncProjectContext(fixture.root)
    service.setAutoExtract(fixture.root, true)
    service.setAutoWrite(fixture.root, true)
    await service.maybeAutoExtract('session-auto')
    const project = new ProjectMemoryStore(storeDir).read(fixture.root)
    assert.equal(project.items.length, 1)
    assert.equal(project.candidates.length, 0)
    assert.equal(project.items[0].confirmedByUser, false)
    assert.equal(project.items[0].evidence[0].quote, '自动写入也要保留会话证据')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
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
    service.setGlobalAutoExtract(false)
    service.setAutoExtract(fixture.root, false)
    await service.maybeAutoExtract('session-test')
    assert.equal(extracts, 0, '显式关闭时不能自动提炼')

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

test('记忆快照截断前优先保留规则和决策', () => {
  const now = Date.now()
  const at = (offset: number): string => new Date(now - offset).toISOString()
  const item = (id: string, kind: ProjectMemoryItem['kind'], updatedAt: string): ProjectMemoryItem =>
    ({
      id,
      kind,
      text: id,
      topic: null,
      provenance: 'manual',
      status: 'active',
      evidence: [],
      validUntil: null,
      supersedes: null,
      confirmedByUser: true,
      revisions: [],
      createdAt: updatedAt,
      updatedAt,
    }) as unknown as ProjectMemoryItem
  const items = [
    ...Array.from({ length: 35 }, (_, index) => item(`p${index}`, 'progress', at(index))),
    item('late-rule', 'rule', at(100_000)),
    item('late-decision', 'decision', at(200_000)),
    item('expired-rule', 'rule', at(300_000)),
  ]
  items.at(-1)!.validUntil = at(1)
  assert.equal(snapshotMemoryItems(items, now).length, 37)
  const snapshot = snapshotMemoryItems(items, now, 30)
  assert.equal(snapshot.length, 30)
  assert.deepEqual(snapshot.slice(0, 2).map(entry => entry.id), ['late-rule', 'late-decision'])
  assert.equal(snapshot.some(entry => entry.id === 'expired-rule'), false)
  assert.equal(snapshot.some(entry => entry.id === 'p0'), true)
})

test('全局记忆与项目记忆隔离，并从工作台服务读取', () => {
  const fixture = createStore()
  try {
    const service = new WorkbenchMemoryService(fixture.dir, {
      projectMemoryDir: join(fixture.dir, 'project-store'),
      globalMemoryDir: join(fixture.dir, 'global-store'),
      enginePort: () => null,
    })
    service.addGlobalItem({ kind: 'rule', text: '所有项目统一中文回复' })
    service.addProjectItem({ root: fixture.root, kind: 'note', text: '项目只用自己的构建脚本' })
    const overview = service.getOverview(fixture.root)
    assert.equal(overview.global.items.length, 1)
    assert.equal(overview.global.items[0].text, '所有项目统一中文回复')
    assert.equal(overview.project.items.length, 1)
    assert.equal(overview.project.items[0].text, '项目只用自己的构建脚本')

    const otherRoot = join(fixture.dir, 'other')
    mkdirSync(otherRoot)
    const other = service.getOverview(otherRoot)
    assert.equal(other.project.items.length, 0)
    assert.equal(other.global.items.length, 1)

    service.setGlobalAutoExtract(true)
    service.setGlobalAutoWrite(true)
    const afterToggle = service.getOverview(otherRoot)
    assert.equal(afterToggle.global.autoExtract, true)
    assert.equal(afterToggle.global.autoWrite, true)
    assert.equal(afterToggle.project.autoExtract, true)
  } finally {
    fixture.cleanup()
  }
})

test('全局记忆自动提炼会发送 global 范围并写入全局存储', async () => {
  const fixture = createStore()
  const projectDir = join(fixture.dir, 'global-service-project')
  const globalDir = join(fixture.dir, 'global-service-global')
  const seen: { extractBody: Record<string, unknown> | null } = { extractBody: null }
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url?.endsWith('/memory/extract')) {
        seen.extractBody = JSON.parse(body)
        response.end(JSON.stringify({
          ok: true,
          sessionId: 'global-session',
          candidates: [{
            kind: 'rule',
            text: '所有项目都先跑检查再交付',
            evidence: [sessionEvidence('所有项目都先跑检查再交付')],
          }],
        }))
        return
      }
      response.end(JSON.stringify({ ok: true }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const service = new WorkbenchMemoryService(fixture.dir, {
    projectMemoryDir: projectDir,
    globalMemoryDir: globalDir,
    enginePort: () => port,
  })
  try {
    service.syncProjectContext(fixture.root)
    service.setAutoExtract(fixture.root, false)
    service.setGlobalAutoExtract(true)
    service.setGlobalAutoWrite(true)
    await service.maybeAutoExtract('global-session')
    assert.equal(seen.extractBody?.scope, 'global')
    const global = new ProjectMemoryStore(globalDir, { global: true }).read(null)
    assert.equal(global.items.length, 1)
    assert.equal(global.items[0].text, '所有项目都先跑检查再交付')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    fixture.cleanup()
  }
})

test('待确认候选满时拒绝新候选，保留已有候选', () => {
  const fixture = createStore()
  try {
    const candidates = Array.from({ length: MAX_PROJECT_CANDIDATES }, (_, index) => ({
      kind: 'note',
      text: `候选 ${index}`,
      evidence: [sessionEvidence(`候选 ${index}`)],
    }))
    fixture.store.addCandidates(fixture.root, candidates)
    const full = fixture.store.read(fixture.root)
    assert.equal(full.candidates.length, MAX_PROJECT_CANDIDATES)
    const firstText = full.candidates[0]?.text

    assert.throws(
      () => fixture.store.addCandidates(fixture.root, [{ kind: 'note', text: '第 51 条', evidence: [sessionEvidence('第 51 条')] }]),
      /待确认候选已满/,
    )
    const after = fixture.store.read(fixture.root)
    assert.equal(after.candidates.length, MAX_PROJECT_CANDIDATES)
    assert.equal(after.candidates[0]?.text, firstText)
  } finally {
    fixture.cleanup()
  }
})

test('项目记忆一次性并入全局记忆，跨项目去重并保留软删除历史', () => {
  const fixture = createStore()
  try {
    const storeDir = join(fixture.dir, 'migrate-store')
    const projects = new ProjectMemoryStore(storeDir)
    const globalStore = new ProjectMemoryStore(storeDir, { global: true })
    const rootA = fixture.root
    const rootB = join(fixture.dir, 'project-b')
    mkdirSync(rootB)

    projects.add({ root: rootA, kind: 'decision', text: '统一使用 pnpm' })
    projects.add({ root: rootA, kind: 'note', text: 'A 独有' })
    const removed = projects.add({ root: rootA, kind: 'note', text: '旧规则' })
    projects.delete(rootA, removed.items.find(item => item.text === '旧规则')!.id)
    projects.add({ root: rootB, kind: 'decision', text: '统一使用 pnpm' })
    projects.add({ root: rootB, kind: 'note', text: 'B 独有' })
    projects.addCandidates(rootA, [{
      kind: 'note', text: '候选 A', evidence: [sessionEvidence('候选 A')],
    }])
    projects.addCandidates(rootB, [
      { kind: 'note', text: '候选 A', evidence: [sessionEvidence('候选 A')] },
      { kind: 'note', text: '候选 B', evidence: [sessionEvidence('候选 B')] },
    ])

    const result = projects.migrateToGlobal(globalStore)
    assert.equal(result.files, 2)
    assert.equal(result.failedFiles, 0)
    assert.equal(result.migratedItems, 3)
    assert.equal(result.dedupedItems, 1)
    assert.equal(result.migratedCandidates, 2)
    assert.equal(result.dedupedCandidates, 1)
    assert.ok(result.backupDir && existsSync(result.backupDir))

    const global = globalStore.read(null)
    assert.deepEqual(global.items.map(item => item.text).sort(), ['A 独有', 'B 独有', '统一使用 pnpm'].sort())
    assert.deepEqual(global.candidates.map(item => item.text).sort(), ['候选 A', '候选 B'].sort())
    assert.equal(global.items.every(item => item.status === 'active'), true)

    const afterA = projects.read(rootA)
    assert.deepEqual(afterA.items.map(item => item.text), ['旧规则'])
    assert.equal(afterA.items[0]?.status, 'deleted')
    assert.equal(projects.read(rootB).items.length, 0)
    assert.equal(projects.read(rootB).candidates.length, 0)
    assert.equal(existsSync(join(storeDir, '.migrated-to-global')), true)

    const count = global.items.length
    const second = projects.migrateToGlobal(globalStore)
    assert.equal(second.migratedItems, 0)
    assert.equal(second.files, 0)
    assert.equal(globalStore.read(null).items.length, count)
  } finally {
    fixture.cleanup()
  }
})

test('迁移不会把活跃项目记忆并进全局的同名墓碑', () => {
  const fixture = createStore()
  try {
    const storeDir = join(fixture.dir, 'tombstone-store')
    const projects = new ProjectMemoryStore(storeDir)
    const globalStore = new ProjectMemoryStore(storeDir, { global: true })
    const added = globalStore.add({ root: null, kind: 'note', text: '同名记忆' })
    globalStore.delete(null, added.items[0]!.id)
    projects.add({ root: fixture.root, kind: 'note', text: '同名记忆' })

    const result = projects.migrateToGlobal(globalStore)
    assert.equal(result.migratedItems, 1)
    const global = globalStore.read(null)
    assert.equal(global.items.filter(item => item.status === 'deleted').length, 1)
    assert.equal(global.items.filter(item => item.status !== 'deleted').length, 1)
    assert.equal(global.items.find(item => item.status === 'active')?.text, '同名记忆')
    assert.equal(projects.read(fixture.root).items.length, 0)
  } finally {
    fixture.cleanup()
  }
})

test('工作台启动和重启均保持项目范围，不再自动迁到全局', () => {
  const fixture = createStore()
  try {
    const projectDir = join(fixture.dir, 'startup-project-store')
    const globalDir = join(fixture.dir, 'startup-global-store')
    const projects = new ProjectMemoryStore(projectDir)
    projects.add({ root: fixture.root, kind: 'rule', text: '项目里的历史规则' })

    const service = new WorkbenchMemoryService(fixture.dir, {
      projectMemoryDir: projectDir,
      globalMemoryDir: globalDir,
      enginePort: () => null,
    })
    const overview = service.getOverview(fixture.root)
    assert.equal(overview.global.items.some(item => item.text === '项目里的历史规则'), false)
    assert.equal(overview.project.items.some(item => item.text === '项目里的历史规则'), true)
    assert.equal(existsSync(join(projectDir, '.migrated-to-global')), false)

    const restarted = new WorkbenchMemoryService(fixture.dir, {
      projectMemoryDir: projectDir,
      globalMemoryDir: globalDir,
      enginePort: () => null,
    })
    assert.equal(restarted.getOverview(fixture.root).project.items.filter(item => item.text === '项目里的历史规则').length, 1)
  } finally {
    fixture.cleanup()
  }
})
