import assert from 'node:assert/strict'
import test from 'node:test'
import type { DevelopmentNode } from '../src/shared/development-record'
import type { CodeFlowItem } from '../src/shared/dev-workbench'
import {
  bareSessionId,
  liveEditCounts,
  liveEditsForNode
} from '../src/renderer/src/features/development-record/record-live-edits'

function node(id: string, sessionIds: string[]): DevelopmentNode {
  return {
    id,
    parentId: null,
    placement: 'main',
    title: id,
    at: 1,
    state: '进行中',
    sessionCount: sessionIds.length,
    lastAt: 1,
    sessionIds
  }
}

function item(id: string, sessionId: string): CodeFlowItem {
  return {
    id,
    callId: id,
    sessionId,
    at: 1,
    tool: 'write',
    path: 'src/a.ts',
    display: 'src/a.ts',
    name: 'a.ts',
    language: 'ts',
    status: 'done',
    added: 1,
    deleted: 0,
    rows: [],
    truncated: false,
    masked: false
  }
}

test('宿主事件里的 session- 前缀会归一成开发记录的裸会话 id', () => {
  assert.equal(bareSessionId('session-s1'), 's1')
  assert.equal(bareSessionId('s1'), 's1')
})

test('编辑流按节点绑定的会话归组，跨会话续接会累计到同一节点', () => {
  const nodes = [node('root', ['s1', 's2']), node('branch', ['s3'])]
  const items = [item('1', 's1'), item('2', 's1'), item('3', 's2'), item('4', 's3'), item('5', 'other')]
  const counts = liveEditCounts(nodes, items)
  assert.equal(counts.get('root'), 3)
  assert.equal(counts.get('branch'), 1)
  assert.deepEqual(liveEditsForNode(nodes[0], items).map(({ id }) => id), ['1', '2', '3'])
  assert.deepEqual(liveEditsForNode(null, items), [])
})