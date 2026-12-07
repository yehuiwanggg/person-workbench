import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { DevelopmentRecordStore } from '../src/main/development-record/store'
import type { RecordEvent } from '../src/shared/development-record'

function event(sequence: number, kind: RecordEvent['kind'], text: string): RecordEvent {
  return { sessionId: '', sequence, at: 1_800_000_000_000 + sequence, kind, text }
}

test('开发记录按显式项目和锚点绑定，历史回放可去重并跨进程恢复', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'pw-record-'))
  const file = join(folder, 'history.sqlite')
  let store = new DevelopmentRecordStore(file)
  try {
    store.bind('行情监测与分析', 'a', 'main')
    const root = store.list('行情监测与分析').nodes[0]
    assert.equal(root.parentId, null)
    assert.equal(root.state, '等待指令')
    assert.deepEqual(root.sessionIds, ['a'])
    assert.equal(store.append('a', [event(1, 'prompt', '调整复盘筛选方式'), event(2, 'start', '')], 2), '行情监测与分析')
    assert.equal(store.append('a', [event(2, 'start', ''), event(3, 'end', '已结束')], 3), '行情监测与分析')
    assert.equal(store.append('a', [event(3, 'end', '已取消')], 3), null)
    assert.equal(store.append('未绑定', [event(1, 'prompt', '其他项目')], 1), null)
    assert.throws(() => store.bind('其他项目', 'b', 'branch', root.id), /请选择当前项目/)
    store.bind('行情监测与分析', 'b', 'branch', root.id)
    const branch = store.list('行情监测与分析').nodes[1]
    assert.equal(branch.parentId, root.id)
    store.append('b', [event(0, 'prompt', '修复空结果'), event(1, 'start', '')], 1)
    store.close()
    store = new DevelopmentRecordStore(file)
    assert.equal(store.binding('b')?.cursor, 1)
    store.bind('行情监测与分析', 'c', 'continue', branch.id)
    store.append('c', [event(1, 'prompt', '复测空结果'), event(2, 'end', '已结束')], 2)
    assert.deepEqual(store.list('行情监测与分析').nodes.map(({ title }) => title), ['调整复盘筛选方式', '修复空结果'])
    assert.deepEqual(
      store.list('行情监测与分析').nodes.map(({ sessionIds }) => sessionIds),
      [['a'], ['b', 'c']]
    )
    assert.deepEqual(store.detail('行情监测与分析', branch.id).map(({ sessionId }) => sessionId), ['b', 'b', 'c', 'c'])
    assert.deepEqual(store.detail('其他项目', branch.id), [])
  } finally {
    store.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('补录会话保留创建时间，节点带会话统计，删除节点时子节点接回上级', () => {
  const store = new DevelopmentRecordStore(':memory:')
  try {
    const project = '订单服务'
    store.bind(project, 'old', 'main', undefined, 1_700_000_000_000)
    store.bind(project, 'new', 'main', undefined, 1_700_086_400_000)
    store.append('old', [event(1, 'prompt', '旧会话的目标'), event(2, 'end', '已结束')], 2)
    // append 不能把节点时间改成事件时间，否则补录旧会话会把主线日期整体拖回去。
    const oldNode = store.list(project).nodes[0]
    assert.equal(oldNode.at, 1_700_000_000_000)
    assert.equal(oldNode.lastAt, 1_800_000_000_002)
    assert.equal(oldNode.sessionCount, 1)

    const newNode = store.list(project).nodes[1]
    assert.equal(newNode.parentId, oldNode.id)
    store.bind(project, 'branch', 'branch', newNode.id)
    const branch = store.list(project).nodes[2]
    assert.equal(branch.parentId, newNode.id)

    assert.equal(store.removeNode(project, newNode.id), true)
    const after = store.list(project).nodes
    assert.deepEqual(after.map(({ id }) => id), [oldNode.id, branch.id])
    assert.equal(store.binding('branch')?.nodeId, branch.id)
    assert.equal(after[1].parentId, oldNode.id)
    assert.equal(store.removeNode(project, newNode.id), false)
  } finally {
    store.close()
  }
})

test('会话空闲但缺少 turn/end 时，进行中节点会被收尾为已停止', () => {
  const store = new DevelopmentRecordStore(':memory:')
  try {
    const project = '订单服务'
    store.bind(project, 'run', 'main')
    const startedAt = Date.now() - 1_000
    store.append('run', [
      { sessionId: 'run', sequence: 1, at: startedAt, kind: 'prompt', text: '修复回调' },
      { sessionId: 'run', sequence: 2, at: startedAt + 1, kind: 'start', text: '' },
    ], 2)
    assert.equal(store.list(project).nodes[0].state, '进行中')
    assert.equal(store.markIdle('run'), project)
    assert.equal(store.list(project).nodes[0].state, '已停止')
    // 真正的 end 到达后仍以事件文本为准。
    store.append('run', [{ sessionId: 'run', sequence: 3, at: startedAt + 2, kind: 'end', text: '已取消' }], 3)
    assert.equal(store.list(project).nodes[0].state, '已取消')
    // 已知 end 的会话再报空闲不应改状态。
    assert.equal(store.markIdle('run'), null)
  } finally {
    store.close()
  }
})

test('绑定丢失但事件还在时，启动时能从事件重建会话状态', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'pw-record-restore-'))
  const file = join(folder, 'history.sqlite')
  let store = new DevelopmentRecordStore(file)
  try {
    store.bind('订单服务', 'a', 'main')
    const node = store.list('订单服务').nodes[0]
    store.append('a', [event(1, 'prompt', '排查回调'), event(2, 'start', ''), event(3, 'end', '已结束')], 3)
    // 模拟旧版本清理逻辑把绑定删掉，但节点和事件还在。
    const raw = new DatabaseSync(file)
    raw.prepare('DELETE FROM development_bindings').run()
    raw.close()
    store.close()

    store = new DevelopmentRecordStore(file)
    assert.equal(store.binding('a')?.nodeId, node.id)
    assert.equal(store.binding('a')?.cursor, 3)
    const restored = store.list('订单服务').nodes[0]
    assert.equal(restored.state, '已结束')
    assert.equal(restored.sessionCount, 1)
    // 有事件记录的会话即使宿主返回 404，也不能被当成空绑定清掉。
    assert.equal(store.discardEmpty('a'), null)
    assert.equal(store.binding('a')?.nodeId, node.id)
  } finally {
    store.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('会话消失时撤掉死绑定，但已有事件的节点会保留', () => {
  const store = new DevelopmentRecordStore(':memory:')
  try {
    const project = '订单服务'
    store.bind(project, 'keep', 'main')
    const node = store.list(project).nodes[0]
    store.append('keep', [event(1, 'prompt', '保留的记录')], 1)
    store.bind(project, 'gone', 'continue', node.id)
    assert.equal(store.discardEmpty('gone'), project)
    assert.equal(store.binding('gone'), undefined)
    assert.equal(store.detail(project, node.id).length, 1)
    assert.equal(store.list(project).nodes.length, 1)

    store.bind(project, 'empty', 'branch', node.id)
    assert.equal(store.discardEmpty('empty'), project)
    assert.equal(store.binding('empty'), undefined)
    assert.equal(store.list(project).nodes.length, 1)
  } finally {
    store.close()
  }
})

test('空分支的续接上下文会回退到父节点最近进展', () => {
  const store = new DevelopmentRecordStore(':memory:')
  try {
    const project = '订单服务'
    store.bind(project, 'main', 'main')
    const root = store.list(project).nodes[0]
    store.append('main', [
      event(1, 'prompt', '实现订单回调'),
      event(2, 'files', 'src/order/callback.ts'),
      event(3, 'result', '回调联调通过'),
    ], 3)
    store.bind(project, 'fix', 'branch', root.id)
    const fix = store.list(project).nodes[1]
    const context = store.context(project, fix.id)
    assert.ok(context)
    assert.deepEqual(context.prompts, ['实现订单回调'])
    assert.deepEqual(context.results, ['回调联调通过'])
    assert.equal(context.files, 'src/order/callback.ts')
    assert.equal(context.parentTitle, '实现订单回调')
  } finally {
    store.close()
  }
})

test('旧会话的结束事件迟到时，节点保留当前进行中的状态', () => {
  const store = new DevelopmentRecordStore(':memory:')
  try {
    const project = '行情监测与分析'
    store.bind(project, 'original', 'main')
    const node = store.list(project).nodes[0]
    store.bind(project, 'continuation', 'continue', node.id)
    store.append('original', [event(1, 'start', '')], 1)
    store.append('continuation', [event(20, 'start', '')], 20)
    store.append('original', [event(2, 'end', '执行失败')], 2)
    assert.equal(store.list(project).nodes[0].state, '进行中')

    store.append('continuation', [event(21, 'end', '已结束')], 21)
    assert.equal(store.list(project).nodes[0].state, '已结束')
    assert.deepEqual(store.detail(project, node.id).map(({ sequence }) => sequence), [1, 2, 20, 21])

    store.bind(project, 'earlier', 'continue', node.id)
    store.append('earlier', [event(5, 'end', '已取消')], 5)
    assert.equal(store.list(project).nodes[0].state, '已结束')
  } finally {
    store.close()
  }
})
