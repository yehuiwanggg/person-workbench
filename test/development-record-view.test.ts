import assert from 'node:assert/strict'
import test from 'node:test'
import type { DevelopmentNode, RecordEvent } from '../src/shared/development-record'
import { groupRecordEvents, summarizeTools } from '../src/renderer/src/features/development-record/record-events'
import { BUBBLE_GAP, layoutRecord, RECORD_NODE_W } from '../src/renderer/src/features/development-record/record-layout'



function node(id: string, parentId: string | null, placement: DevelopmentNode['placement'], at: number): DevelopmentNode {
  return { id, parentId, placement, title: id, at, state: '已结束', sessionCount: 1, lastAt: at, sessionIds: [] }
}

function event(sequence: number, kind: RecordEvent['kind'], text: string, at: number): RecordEvent {
  return { sessionId: 's', sequence, at, kind, text }
}

test('主线沿中轴向下，分支按父节点分到两侧并保持父子关系', () => {
  const nodes = [
    node('a', null, 'main', Date.UTC(2026, 0, 6, 2)),
    node('b', 'a', 'main', Date.UTC(2026, 0, 8, 2)),
    node('fix', 'b', 'branch', Date.UTC(2026, 0, 9, 2)),
    node('opt', 'b', 'branch', Date.UTC(2026, 0, 10, 2)),
  ]
  const layout = layoutRecord(nodes)
  assert.equal(layout.placed.length, 4)
  assert.equal(layout.byId.get('a')?.anchorX, layout.trunkX)
  assert.equal(layout.byId.get('b')?.anchorX, layout.trunkX)
  assert.ok((layout.byId.get('b')?.y ?? 0) > (layout.byId.get('a')?.y ?? 0))
  assert.notEqual(layout.byId.get('fix')?.side, undefined)
  assert.notEqual(layout.byId.get('fix')?.anchorX, layout.trunkX)
  assert.equal(layout.byId.get('fix')?.parent?.node.id, 'b')
  assert.equal(layout.byId.get('opt')?.parent?.node.id, 'b')
  // 圆点落在线上，气泡退到圆点外侧，中间由一条连接线相连。
  assert.equal((layout.byId.get('a')?.cardLeft ?? 0) - (layout.byId.get('a')?.anchorX ?? 0), BUBBLE_GAP)
  assert.equal((layout.byId.get('fix')?.cardLeft ?? 0) - (layout.byId.get('fix')?.anchorX ?? 0), BUBBLE_GAP)
  const left = layout.byId.get('opt')
  assert.ok(left)
  assert.equal(left.anchorX - (left.cardLeft + RECORD_NODE_W), BUBBLE_GAP)
  assert.equal(layout.byId.get('opt')?.current, true)
  assert.ok(layout.days.length >= 1)
  // 日期刻度固定在左侧，主干落在画布正中。
  assert.equal(layout.trunkX, layout.width / 2)
  assert.ok(layout.axisX < layout.trunkX)
  assert.ok(layout.trunkX - layout.axisX >= 60)
  assert.ok(layout.width > RECORD_NODE_W)
  assert.ok(layout.height >= 460)

  // 宽画布下时间仍在最左，主干落在画布中线，而不是贴着日期。
  const wide = layoutRecord(nodes, 1200)
  assert.ok(wide.width >= 1200)
  assert.equal(wide.trunkX, wide.width / 2)
  assert.equal(wide.byId.get('a')?.anchorX, wide.trunkX)
})

test('找不到父节点的分支按断链处理，不丢卡片', () => {
  const layout = layoutRecord([node('orphan', 'missing', 'branch', Date.now())])
  const placed = layout.byId.get('orphan')
  assert.ok(placed)
  assert.equal(placed.orphan, true)
  assert.equal(placed.parent, null)
})

test('回合按用户指令切分，并合并工具、文件和结果', () => {
  const turns = groupRecordEvents([
    event(1, 'prompt', '修复回调重复', 1000),
    event(2, 'start', '', 1000),
    event(3, 'tool', 'apply_patch', 1100),
    event(4, 'tool', 'npm test', 1200),
    event(5, 'files', 'src/a.ts +2/-1', 1300),
    event(6, 'result', '复测通过', 1400),
    event(7, 'end', '已结束', 1500),
    event(8, 'prompt', '再补一个边界', 2000),
    event(9, 'end', '执行失败', 2100),
  ])
  assert.equal(turns.length, 2)
  assert.equal(turns[0].prompt, '修复回调重复')
  assert.deepEqual(turns[0].tools, ['apply_patch', 'npm test'])
  assert.deepEqual(turns[0].files, ['src/a.ts +2/-1'])
  assert.deepEqual(turns[0].results, ['复测通过'])
  assert.equal(turns[0].end, '已结束')
  assert.equal(turns[0].running, false)
  assert.equal(turns[1].end, '执行失败')
  assert.equal(summarizeTools(['apply_patch', 'apply_patch', 'npm test']), 'apply_patch ×2 · npm test')
})