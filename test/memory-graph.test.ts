import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildMemoryGraph } from '../src/renderer/src/features/memory/memory-graph'
import { sameMemoryLayout } from '../src/renderer/src/features/memory/memory-layout'
import type {
  ProjectMemoryCandidate,
  ProjectMemoryItem,
  ProjectMemoryKind,
  ProjectMemoryStatus,
} from '../src/shared/workbench'

function item(
  id: string,
  kind: ProjectMemoryKind,
  updatedAt: string,
  topic: string | null,
  patch: Partial<ProjectMemoryItem> = {},
): ProjectMemoryItem {
  return {
    id,
    kind,
    text: `记忆 ${id}`,
    topic,
    provenance: 'explicit',
    status: 'active',
    evidence: [],
    validUntil: null,
    supersedes: null,
    confirmedByUser: true,
    revisions: [],
    createdAt: updatedAt,
    updatedAt,
    ...patch,
  }
}

function candidate(
  id: string,
  kind: ProjectMemoryKind,
  createdAt: string,
  topic: string | null,
): ProjectMemoryCandidate {
  return {
    id,
    kind,
    text: `候选 ${id}`,
    topic,
    reason: '测试',
    provenance: 'inferred',
    evidence: [],
    validUntil: null,
    confirmedByUser: false,
    sourceSessionId: null,
    createdAt,
  }
}

test('空数据返回空图', () => {
  const graph = buildMemoryGraph([], [])
  assert.deepEqual(graph.nodes, [])
  assert.deepEqual(graph.edges, [])
  assert.deepEqual(graph.clusters, [])
})

test('同主题成团，坐标稳定可复现', () => {
  const items = [
    item('a', 'rule', '2026-11-01T00:00:00.000Z', '构建'),
    item('b', 'decision', '2026-11-02T00:00:00.000Z', '构建'),
    item('c', 'note', '2026-11-03T00:00:00.000Z', '发布'),
  ]
  const first = buildMemoryGraph(items, [])
  const second = buildMemoryGraph(items, [])
  assert.equal(first.clusters.length, 2)
  assert.deepEqual(first.nodes, second.nodes)
  assert.equal(first.nodes.find(node => node.id === 'a')?.cluster, '构建')
  assert.notDeepEqual(
    [first.nodes.find(node => node.id === 'a')?.x, first.nodes.find(node => node.id === 'a')?.z],
    [first.nodes.find(node => node.id === 'c')?.x, first.nodes.find(node => node.id === 'c')?.z],
  )
})

test('时间越新位置越高', () => {
  const graph = buildMemoryGraph([
    item('old', 'note', '2026-10-01T00:00:00.000Z', '进度'),
    item('new', 'note', '2026-11-01T00:00:00.000Z', '进度'),
  ], [])
  const oldNode = graph.nodes.find(node => node.id === 'old')!
  const newNode = graph.nodes.find(node => node.id === 'new')!
  assert.ok(newNode.y > oldNode.y)
})

test('同时间戳按顺序铺开，不叠成一条线', () => {
  const at = '2026-11-01T00:00:00.000Z'
  const graph = buildMemoryGraph([
    item('a', 'note', at, '进度'),
    item('b', 'note', at, '进度'),
    item('c', 'note', at, '进度'),
  ], [])
  assert.equal(new Set(graph.nodes.map(node => node.y)).size, 3)
})

test('替代关系画成 supersedes 边', () => {
  const graph = buildMemoryGraph([
    item('old', 'decision', '2026-11-01T00:00:00.000Z', '选型'),
    item('new', 'decision', '2026-11-02T00:00:00.000Z', '选型', { supersedes: 'old' }),
  ], [])
  assert.ok(graph.edges.some(edge => edge.kind === 'supersedes' && edge.from === 'new' && edge.to === 'old'))
})

test('候选节点带前缀、空心标记与 active 状态', () => {
  const graph = buildMemoryGraph([item('a', 'note', '2026-11-01T00:00:00.000Z', '想法')], [
    candidate('c1', 'note', '2026-11-02T00:00:00.000Z', '想法'),
  ])
  const node = graph.nodes.find(entry => entry.id === 'candidate:c1')
  assert.ok(node)
  assert.equal(node?.candidate, true)
  assert.equal(node?.status, 'active')
  assert.equal(node?.cluster, '想法')
})

test('删除的条目不进入星图，历史条目降低透明度', () => {
  const graph = buildMemoryGraph([
    item('gone', 'note', '2026-11-01T00:00:00.000Z', '规则', { status: 'deleted' }),
    item('old', 'note', '2026-11-02T00:00:00.000Z', '规则', { status: 'superseded' }),
  ], [])
  assert.equal(graph.nodes.length, 1)
  assert.equal(graph.nodes[0].id, 'old')
  assert.equal(graph.nodes[0].opacity, 0.32)
})

test('权重增加让星图节点更大更亮，位置不变，历史或归档仍淡化', () => {
  const at = '2026-11-01T00:00:00.000Z'
  const base = item('one', 'rule', at, '约定')
  function point(weight: number, status: ProjectMemoryStatus = 'active') {
    return buildMemoryGraph([{
      ...base, status,
      learning: {
        weight, rating: null, ratedAt: null, injectionCount: 0, effectiveUseCount: 0,
        lastInjectedAt: null, lastUsedAt: null, correctionCount: 0, protected: false,
        observedAt: at, archivedAt: status === 'archived' ? at : null, sourceProjectId: null,
      },
    }], []).nodes[0]
  }
  const low = point(0)
  const high = point(100)
  const legacy = buildMemoryGraph([base], []).nodes[0]
  assert.ok(low.radius < legacy.radius && legacy.radius < high.radius)
  assert.ok(low.opacity < high.opacity && high.opacity <= 1)
  assert.deepEqual([low.x, low.y, low.z], [high.x, high.y, high.z])
  assert.equal(point(150).radius, high.radius)
  assert.equal(point(-10).radius, low.radius)
  assert.ok(point(100, 'archived').opacity < low.opacity)
})

test('超过 20 个主题时合并为其他，单个节点的主题仍保留', () => {
  const items = Array.from({ length: 22 }, (_, index) =>
    item(`m${index}`, 'note', `2026-11-${String((index % 20) + 1).padStart(2, '0')}T00:00:00.000Z`, `主题 ${index}`),
  )
  const graph = buildMemoryGraph(items, [])
  assert.equal(graph.clusters.length, 20)
  assert.ok(graph.clusters.some(cluster => cluster.label === '其他'))
  const merged = graph.nodes.filter(node => node.cluster === '__other__')
  assert.ok(merged.length >= 1)
  assert.ok(merged.every(node => node.topic.startsWith('主题 ')))
})

test('评分和亮度变化复用星图视角，节点、位置和关系变化时重建', () => {
  const at = '2026-11-01T00:00:00.000Z'
  const entries = [item('a', 'note', at, '笔记'), item('b', 'note', at, '笔记')]
  const graph = buildMemoryGraph(entries, [])
  const updated = buildMemoryGraph(entries, [])
  updated.nodes[0].opacity = 0.55
  updated.nodes[0].radius = 0.14
  assert.ok(sameMemoryLayout(graph, updated))
  assert.ok(!sameMemoryLayout(graph, { ...updated, edges: [] }))
  assert.ok(!sameMemoryLayout(graph, buildMemoryGraph(entries.slice(1), [])))
  updated.nodes[0].x += 1
  assert.ok(!sameMemoryLayout(graph, updated))
})

test('每个节点最多 4 条连线且不重复', () => {
  const items = Array.from({ length: 12 }, (_, index) =>
    item(`m${index}`, 'note', `2026-11-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`, '同一主题', {
      evidence: [{ type: 'session', sessionId: 'session-1' }],
    }),
  )
  const graph = buildMemoryGraph(items, [])
  const degrees = new Map<string, number>()
  for (const edge of graph.edges) {
    degrees.set(edge.from, (degrees.get(edge.from) ?? 0) + 1)
    degrees.set(edge.to, (degrees.get(edge.to) ?? 0) + 1)
  }
  assert.ok([...degrees.values()].every(value => value <= 4))
  const keys = graph.edges.map(edge => `${edge.kind}|${[edge.from, edge.to].sort().join('|')}`)
  assert.equal(new Set(keys).size, keys.length)
})

test('状态字段类型保持稳定', () => {
  const graph = buildMemoryGraph([
    item('a', 'rule', '2026-11-01T00:00:00.000Z', '规则', { status: 'expired' as ProjectMemoryStatus }),
  ], [])
  assert.equal(graph.nodes[0].status, 'expired')
  assert.equal(graph.nodes[0].kind, 'rule')
})

test('合并后的大簇按原始主题散开，不叠成一条竖线', () => {
  const items = Array.from({ length: 30 }, (_, topicIndex) =>
    Array.from({ length: 12 }, (_, index) => item(
      `dense-${topicIndex}-${index}`,
      'note',
      `2026-11-${String((index % 20) + 1).padStart(2, '0')}T00:00:00.000Z`,
      `密集主题 ${String(topicIndex).padStart(2, '0')}`,
    )),
  ).flat()
  const graph = buildMemoryGraph(items, [])
  const merged = graph.nodes.filter(node => node.cluster === '__other__')
  assert.ok(merged.length > 100)
  const extentX = Math.max(...merged.map(node => node.x)) - Math.min(...merged.map(node => node.x))
  const extentZ = Math.max(...merged.map(node => node.z)) - Math.min(...merged.map(node => node.z))
  assert.ok(Math.max(extentX, extentZ) > 1.2)
  const mergedIds = new Set(merged.map(node => node.id))
  const topicEdges = graph.edges.filter(edge => (
    edge.kind === 'topic' && (mergedIds.has(edge.from) || mergedIds.has(edge.to))
  ))
  assert.equal(topicEdges.length, 0)
  const evidenceEdges = graph.edges.filter(edge => (
    edge.kind === 'evidence' && (mergedIds.has(edge.from) || mergedIds.has(edge.to))
  ))
  assert.equal(evidenceEdges.length, 0)
  const supersedesEdges = graph.edges.filter(edge => (
    edge.kind === 'supersedes' && (mergedIds.has(edge.from) || mergedIds.has(edge.to))
  ))
  assert.equal(supersedesEdges.length, 0)
})
