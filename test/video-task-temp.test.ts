import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  TASK_TEMP_PREFIX,
  createTaskTempDir,
  sweepTaskTempDirs,
  taskTempRootOf,
  taskTempSweepTargets,
} from '../src/main/video/task-temp'

test('任务临时目录固定在 userData/video/task-temp，不再跟着进程 TEMP 跑', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'pw-task-temp-user-'))
  try {
    const root = taskTempRootOf(userData)
    assert.equal(root, join(userData, 'video', 'task-temp'))
    const dir = await createTaskTempDir(userData)
    assert.ok(dir.startsWith(root))
    assert.ok(dir.split(/[\\/]/).pop()!.startsWith(TASK_TEMP_PREFIX))
    assert.ok(existsSync(dir))
    await rm(dir, { recursive: true, force: true })
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})

test('任务临时目录支持测试覆盖，父目录不存在时自动创建', async () => {
  const base = await mkdtemp(join(tmpdir(), 'pw-task-temp-override-'))
  try {
    const custom = join(base, 'custom', 'nested')
    const dir = await createTaskTempDir(base, custom)
    assert.ok(dir.startsWith(custom))
    assert.ok(existsSync(dir))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('启动清扫：固定目录里的任务残留全部删掉，无关目录和文件不动', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'pw-task-temp-sweep-'))
  try {
    const root = taskTempRootOf(userData)
    await mkdir(root, { recursive: true })
    const fresh = join(root, `${TASK_TEMP_PREFIX}fresh`)
    const old = join(root, `${TASK_TEMP_PREFIX}old`)
    const other = join(root, 'other-dir')
    const file = join(root, `${TASK_TEMP_PREFIX}file.txt`)
    await mkdir(fresh)
    await mkdir(old)
    await mkdir(other)
    await writeFile(file, 'x')
    // 固定目录由单实例应用独占，刚创建的也要清
    const removed = await sweepTaskTempDirs([{ dir: root, keepRecent: false }])
    assert.equal(removed, 2)
    assert.equal(existsSync(fresh), false)
    assert.equal(existsSync(old), false)
    assert.equal(existsSync(other), true)
    assert.equal(existsSync(file), true)
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})

test('历史遗留位置只清一天前的残留，正在用的保留', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'pw-task-temp-legacy-'))
  try {
    const legacy = join(userData, 'engine-temp')
    const old = join(legacy, `${TASK_TEMP_PREFIX}old`)
    const recent = join(legacy, `${TASK_TEMP_PREFIX}recent`)
    await mkdir(old, { recursive: true })
    await mkdir(recent, { recursive: true })
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    await utimes(old, twoDaysAgo, twoDaysAgo)
    const removed = await sweepTaskTempDirs([{ dir: legacy, keepRecent: true }])
    assert.equal(removed, 1)
    assert.equal(existsSync(old), false)
    assert.equal(existsSync(recent), true)
  } finally {
    await rm(userData, { recursive: true, force: true })
  }
})

test('清扫位置去重，并覆盖固定目录、engine-temp 与系统临时目录', () => {
  const userData = 'C:\\Users\\demo\\AppData\\Roaming\\Person Workbench'
  const targets = taskTempSweepTargets(userData)
  const dirs = targets.map((item) => item.dir.toLowerCase())
  assert.equal(new Set(dirs).size, targets.length)
  assert.ok(dirs.includes(join(userData, 'video', 'task-temp').toLowerCase()))
  assert.ok(dirs.includes(join(userData, 'engine-temp').toLowerCase()))
  assert.ok(dirs.includes(tmpdir().toLowerCase()))
  assert.equal(targets[0].keepRecent, false)
})
