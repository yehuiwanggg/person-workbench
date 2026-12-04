import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  capabilitySectionText,
  clearDesignCache,
  designScreensFor,
  skillProvider,
  workbenchSkill,
} from '../lib/workbench/prompt.js'

function projectWithDesign(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'pw-prompt-'))
  const dir = path.join(root, 'design')
  mkdirSync(dir, { recursive: true })
  for (const name of files) writeFileSync(path.join(dir, name), '<!doctype html>')
  return root
}

test('designScreensFor 只收 design/ 下的 html，并按文件名排序', () => {
  clearDesignCache()
  const root = projectWithDesign(['02-backend.html', '01-run.html', 'tokens.css', 'notes.md', 'x.htm'])
  assert.deepEqual(designScreensFor(root), ['01-run.html', '02-backend.html', 'x.htm'])
  rmSync(root, { recursive: true, force: true })
})

test('designScreensFor 没有 design 目录时返回空数组', () => {
  clearDesignCache()
  const root = mkdtempSync(path.join(tmpdir(), 'pw-prompt-empty-'))
  assert.deepEqual(designScreensFor(root), [])
  rmSync(root, { recursive: true, force: true })
})

test('designScreensFor 在 TTL 内用缓存，过期后重新扫描', () => {
  clearDesignCache()
  const root = projectWithDesign(['01-run.html'])
  const start = 1_000_000
  assert.deepEqual(designScreensFor(root, start), ['01-run.html'])
  writeFileSync(path.join(root, 'design', '02-backend.html'), '<!doctype html>')
  assert.deepEqual(designScreensFor(root, start + 100), ['01-run.html'], 'TTL 内应命中缓存')
  assert.deepEqual(designScreensFor(root, start + 6000), ['01-run.html', '02-backend.html'])
  rmSync(root, { recursive: true, force: true })
  clearDesignCache()
})

test('能力清单包含面板、工具与常驻服务的分工', () => {
  const text = capabilitySectionText()
  assert.match(text, /Person Workbench 工作台/)
  for (const pane of ['开发工作台', '设计工作台', '记忆', '会话中心']) {
    assert.ok(text.includes(pane), `缺少面板：${pane}`)
  }
  assert.ok(text.includes('design_open'))
  assert.ok(text.includes('workbench_run'))
  assert.ok(text.includes('不要自己在 shell 里后台起'))
  assert.ok(!text.includes('按原型做'), '没有设计稿时不该出现原型约定')
})

test('有设计稿时补上按原型实现的约定', () => {
  const text = capabilitySectionText(['01-run.html', '02-backend.html'])
  assert.match(text, /design\/ 下共 2 屏/)
  assert.ok(text.includes('01-run.html') && text.includes('02-backend.html'))
  assert.ok(text.includes('按原型做'))
  assert.ok(text.includes('tokens.css'))
  assert.ok(text.includes('不要重新设计'))
})

test('设计稿超过 10 屏时只列前 10 个并标总数', () => {
  const files = Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(2, '0')}-s${i + 1}.html`)
  const text = capabilitySectionText(files)
  assert.ok(text.includes('共 12 屏'))
  assert.ok(text.includes('等 12 屏'))
  assert.ok(text.includes('10-s10.html'))
  assert.ok(!text.includes('11-s11.html'), '第 11 个文件名不该出现')
})

test('技能候选可被列举并能读到完整正文', async () => {
  const candidates = await skillProvider.list()
  assert.equal(candidates.length, 1)
  const skill = candidates[0]
  assert.equal(skill.name, 'person-workbench')
  assert.equal(skill.provider, 'dsh-dev-workbench')
  assert.equal(skill.source, 'bundled')
  assert.ok(skill.description.includes('设计'))

  const loaded = await skillProvider.get(skill)
  assert.ok(loaded)
  assert.ok(loaded.content.includes('按原型'))
  assert.ok(loaded.content.includes('workbench_run'))
  assert.deepEqual(loaded.resourceBase, workbenchSkill.resourceBase)
})