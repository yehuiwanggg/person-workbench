import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    assert.deepEqual(store.detail('行情监测与分析', branch.id).map(({ sessionId }) => sessionId), ['b', 'b', 'c', 'c'])
    assert.deepEqual(store.detail('其他项目', branch.id), [])
  } finally {
    store.close()
    await rm(folder, { recursive: true, force: true })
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
