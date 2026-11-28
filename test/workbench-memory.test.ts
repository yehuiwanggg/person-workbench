import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_PROJECT_ITEMS,
  ProjectMemoryStore,
} from '../src/main/project-memory'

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
    assert.equal(deleted.items.length, 0)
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

test('项目记忆上限常量可用于界面说明', () => {
  assert.equal(MAX_PROJECT_ITEMS, 500)
})