import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describeEditCall, diffRows, languageFor } from '../lib/workbench/editflow.js'

test('diffRows 报告单行修改的增删与上下文', () => {
  const before = 'a\nb\nc\n'
  const after = 'a\nB\nc\n'
  const diff = diffRows(before, after)
  assert.equal(diff.added, 1)
  assert.equal(diff.deleted, 1)
  const kinds = diff.rows.map((row) => row.t)
  assert.ok(kinds.includes('del'))
  assert.ok(kinds.includes('add'))
  // 上下文行保留，面板里看到的是「改了什么」而不是孤立一行。
  assert.ok(diff.rows.some((row) => row.t === 'ctx' && row.text === 'a'))
})

test('diffRows 只在末尾追加时没有删除行', () => {
  const diff = diffRows('a\nb\n', 'a\nb\nc\n')
  assert.equal(diff.added, 1)
  assert.equal(diff.deleted, 0)
})

test('diffRows 内容相同返回空差异', () => {
  const diff = diffRows('a\nb\n', 'a\nb\n')
  assert.equal(diff.added, 0)
  assert.equal(diff.deleted, 0)
  assert.deepEqual(diff.rows, [])
})

test('diffRows 超出上限时截断并标记', () => {
  const before = ''
  const after = Array.from({ length: 500 }, (_, i) => `line-${i}`).join('\n')
  const diff = diffRows(before, after, 40)
  assert.equal(diff.added, 500)
  assert.equal(diff.rows.length, 40)
  assert.equal(diff.truncated, true)
})

function workspace(files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'pw-editflow-'))
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

test('describeEditCall 对 write 新文件算出新增行', () => {
  const cwd = workspace()
  const items = describeEditCall({
    name: 'write',
    arguments: JSON.stringify({ file_path: 'src/a.ts', content: 'const a = 1\nconst b = 2\n' }),
    cwd,
    sessionId: 's1',
    callId: 'c1',
    at: 1,
  })
  assert.equal(items.length, 1)
  assert.equal(items[0].display, 'src/a.ts')
  assert.equal(items[0].name, 'a.ts')
  assert.equal(items[0].language, 'typescript')
  assert.equal(items[0].added, 2)
  assert.equal(items[0].deleted, 0)
  assert.equal(items[0].status, 'writing')
  rmSync(cwd, { recursive: true, force: true })
})

test('describeEditCall 对 edit 用磁盘旧内容算差异', () => {
  const cwd = workspace({ 'src/a.ts': 'const a = 1\nconst b = 2\n' })
  const items = describeEditCall({
    name: 'edit',
    arguments: JSON.stringify({ file_path: 'src/a.ts', old_string: 'const b = 2', new_string: 'const b = 3' }),
    cwd,
    sessionId: 's1',
    callId: 'c2',
    at: 1,
  })
  assert.equal(items.length, 1)
  assert.equal(items[0].added, 1)
  assert.equal(items[0].deleted, 1)
  assert.ok(items[0].rows.some((row) => row.t === 'add' && row.text === 'const b = 3'))
  rmSync(cwd, { recursive: true, force: true })
})

test('describeEditCall 忽略只读工具', () => {
  const items = describeEditCall({
    name: 'read',
    arguments: JSON.stringify({ file_path: 'src/a.ts' }),
    cwd: 'C:/tmp',
    sessionId: 's1',
    callId: 'c3',
    at: 1,
  })
  assert.deepEqual(items, [])
})

test('describeEditCall 对敏感文件只报路径不给内容', () => {
  const cwd = workspace()
  const items = describeEditCall({
    name: 'write',
    arguments: JSON.stringify({ file_path: '.env', content: 'SECRET=1\n' }),
    cwd,
    sessionId: 's1',
    callId: 'c4',
    at: 1,
  })
  assert.equal(items[0].masked, true)
  assert.deepEqual(items[0].rows, [])
  rmSync(cwd, { recursive: true, force: true })
})

test('describeEditCall 把 apply_patch 拆成逐文件条目', () => {
  const cwd = workspace()
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/a.ts',
    '@@',
    '-const a = 1',
    '+const a = 2',
    '*** Add File: src/b.ts',
    '+export const b = 1',
    '*** End Patch',
  ].join('\n')
  const items = describeEditCall({
    name: 'apply_patch',
    arguments: JSON.stringify({ input: patch }),
    cwd,
    sessionId: 's1',
    callId: 'c5',
    at: 1,
  })
  assert.equal(items.length, 2)
  assert.equal(items[0].display, 'src/a.ts')
  assert.equal(items[0].added, 1)
  assert.equal(items[0].deleted, 1)
  assert.equal(items[1].display, 'src/b.ts')
  assert.equal(items[1].added, 1)
  rmSync(cwd, { recursive: true, force: true })
})

test('languageFor 识别常见扩展名与 Dockerfile', () => {
  assert.equal(languageFor('a/b.tsx'), 'typescript')
  assert.equal(languageFor('Dockerfile'), 'dockerfile')
  assert.equal(languageFor('x.unknown'), 'plaintext')
})