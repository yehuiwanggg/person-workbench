import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { linkPlugin } from '../scripts/link-plugin.mjs'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'pw-link-'))
  const modules = join(root, 'modules')
  const source = join(root, 'source')
  mkdirSync(modules)
  mkdirSync(source)
  writeFileSync(join(source, 'package.json'), '{}\n')
  return {
    root,
    modules,
    source,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('目标不存在时创建指向插件目录的链接', () => {
  const { modules, source, cleanup } = setup()
  try {
    linkPlugin({ modules, name: 'demo-plugin', source })
    const target = join(modules, 'demo-plugin')
    assert.ok(lstatSync(target).isSymbolicLink())
    assert.equal(realpathSync(target), realpathSync(source))
  } finally {
    cleanup()
  }
})

test('链接有效时重复执行保持原状', () => {
  const { modules, source, cleanup } = setup()
  try {
    linkPlugin({ modules, name: 'demo-plugin', source })
    const target = join(modules, 'demo-plugin')
    linkPlugin({ modules, name: 'demo-plugin', source })
    assert.ok(lstatSync(target).isSymbolicLink())
    assert.equal(realpathSync(target), realpathSync(source))
  } finally {
    cleanup()
  }
})

test('仓库目录改名后留下悬空链接，重新执行要修复而不是抛 EEXIST', () => {
  const { root, modules, source, cleanup } = setup()
  try {
    const target = join(modules, 'demo-plugin')
    // 模拟旧仓库路径被改名：链接还在，但指向的目标已经不存在。
    symlinkSync(join(root, 'renamed-away'), target, 'junction')
    assert.throws(() => realpathSync(target))

    linkPlugin({ modules, name: 'demo-plugin', source })

    assert.ok(lstatSync(target).isSymbolicLink())
    assert.equal(realpathSync(target), realpathSync(source))
  } finally {
    cleanup()
  }
})

test('链接指向别处时切换到新的插件目录', () => {
  const { root, modules, source, cleanup } = setup()
  try {
    const other = join(root, 'other')
    mkdirSync(other)
    const target = join(modules, 'demo-plugin')
    symlinkSync(other, target, 'junction')

    linkPlugin({ modules, name: 'demo-plugin', source })

    assert.equal(realpathSync(target), realpathSync(source))
  } finally {
    cleanup()
  }
})