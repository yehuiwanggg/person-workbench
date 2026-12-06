import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WorkbenchTreeWatcher, type TreeChange } from '../src/main/files/tree-watch'

/** 假的 WebContents：只实现监听器需要的那几个方法。 */
function fakeSender() {
  const sent: Array<{ type: string; payload: TreeChange }> = []
  return {
    sent,
    send(type: string, payload: TreeChange) {
      sent.push({ type, payload })
    },
    once(_name: 'destroyed', _callback: () => void) {},
    removeListener(_name: 'destroyed', _callback: () => void) {},
    isDestroyed: () => false,
  }
}

test('文件变化只通知受影响的目录，且忽略噪音目录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pw-tree-watch-'))
  const watcher = new WorkbenchTreeWatcher()
  const sender = fakeSender()
  try {
    await mkdir(join(root, 'src'), { recursive: true })
    watcher.add(sender)
    watcher.watch(root)
    // 等监听器真正挂上再写文件，否则 Windows 上可能错过事件。
    await new Promise((resolve) => setTimeout(resolve, 150))
    await writeFile(join(root, 'src', 'a.txt'), 'a')
    await new Promise((resolve) => setTimeout(resolve, 700))
    const seen = sender.sent.filter((event) => event.type === 'devwb:tree-changed')
    assert.ok(seen.length >= 1, '写入文件后应收到树变化通知')
    const dirs = seen.flatMap((event) => event.payload.dirs.map((dir) => dir.toLowerCase()))
    assert.ok(dirs.some((dir) => dir.endsWith('\\src')), `应包含 src 目录，实际 ${dirs.join(',')}`)
    assert.ok(!dirs.includes(join(root, 'src', 'a.txt').toLowerCase()), '文件路径不能作为目录刷新')

    sender.sent.length = 0
    await writeFile(join(root, '.gitignore'), 'target')
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.ok(sender.sent.some(({ payload }) => payload.dirs.includes(root)), '.gitignore 新建应刷新根目录')
  } finally {
    watcher.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('产物目录变化会通知，依赖目录仍然静默', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pw-tree-art-'))
  const watcher = new WorkbenchTreeWatcher()
  const sender = fakeSender()
  try {
    await mkdir(join(root, 'target', 'classes'), { recursive: true })
    await writeFile(join(root, 'target', 'classes', 'App.class'), '')
    watcher.add(sender)
    watcher.watch(root)
    await new Promise((resolve) => setTimeout(resolve, 150))
    // 写完 jar 后树要能刷新到 target：Windows 会把目录内写的文件报成 target 本身变化，
    // 所以这里只重读一层目录列表（开销很小），不追 classes 里的每个 class 文件。
    await writeFile(join(root, 'target', 'app-1.0.0.jar'), '')
    await new Promise((resolve) => setTimeout(resolve, 700))
    const seen = sender.sent.filter((event) => event.type === 'devwb:tree-changed')
    const dirs = seen.flatMap((event) => event.payload.dirs.map((dir) => dir.toLowerCase()))
    assert.ok(dirs.some((dir) => dir.endsWith('\\target')), `应刷新 target，实际 ${dirs.join(',')}`)

    // 删掉 jar 也要通知，否则树里会一直留着已经不存在的产物。
    sender.sent.length = 0
    await rm(join(root, 'target', 'app-1.0.0.jar'))
    await new Promise((resolve) => setTimeout(resolve, 700))
    const removed = sender.sent.filter((event) => event.type === 'devwb:tree-changed')
    const removedDirs = removed.flatMap((event) => event.payload.dirs.map((dir) => dir.toLowerCase()))
    assert.ok(removedDirs.some((dir) => dir.endsWith('\\target')), '删除 jar 后应刷新 target')

    sender.sent.length = 0
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), '')
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(sender.sent.length, 0, '依赖目录的变化不应通知')
  } finally {
    watcher.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('忽略 node_modules 与编辑器临时文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pw-tree-b-'))
  const watcher = new WorkbenchTreeWatcher()
  const sender = fakeSender()
  try {
    watcher.add(sender)
    watcher.watch(root)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'x')
    await writeFile(join(root, '.notes.txt.tmp'), 'tmp')
    await new Promise((resolve) => setTimeout(resolve, 700))
    assert.equal(sender.sent.length, 0)
  } finally {
    watcher.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('切换根目录后旧目录的变化不再通知', async () => {
  const first = await mkdtemp(join(tmpdir(), 'pw-tree-c-'))
  const second = await mkdtemp(join(tmpdir(), 'pw-tree-d-'))
  const watcher = new WorkbenchTreeWatcher()
  const sender = fakeSender()
  try {
    watcher.add(sender)
    watcher.watch(first)
    watcher.watch(second)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await writeFile(join(first, 'old.txt'), 'old')
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(sender.sent.length, 0, '切走之后旧根目录不应再推送')
  } finally {
    watcher.dispose()
    await rm(first, { recursive: true, force: true })
    await rm(second, { recursive: true, force: true })
  }
})
