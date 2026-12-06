import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveOpenTarget } from '../src/main/dev-workbench/open-path'

async function withRoots(run: (_root: string, _outside: string) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'pw-open-path-'))
  const root = join(base, 'root')
  const outside = join(base, 'outside')
  await mkdir(root)
  await mkdir(outside)
  await writeFile(join(root, 'inside.txt'), 'inside')
  await writeFile(join(outside, 'secret.txt'), 'secret')
  try {
    await run(root, outside)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

test('只允许打开工作区内的普通文件', async () => {
  await withRoots(async (root) => {
    const target = join(root, 'inside.txt')
    assert.equal(await resolveOpenTarget(target, root), await realpath(target))
  })
})

test('拒绝工作区外、目录、不存在的路径和相对路径', async () => {
  await withRoots(async (root, outside) => {
    await assert.rejects(
      resolveOpenTarget(join(outside, 'secret.txt'), root),
      /只能打开当前工作区内的文件/,
    )
    await assert.rejects(
      resolveOpenTarget(join(root, '..', 'outside', 'secret.txt'), root),
      /只能打开当前工作区内的文件/,
    )
    await assert.rejects(resolveOpenTarget(root, root), /只能打开文件/)
    await assert.rejects(resolveOpenTarget(join(root, 'missing.txt'), root), /路径不存在/)
    await assert.rejects(resolveOpenTarget('inside.txt', root), /路径无效/)
    await assert.rejects(resolveOpenTarget(join(root, 'inside.txt'), ''), /工作区路径无效/)
  })
})