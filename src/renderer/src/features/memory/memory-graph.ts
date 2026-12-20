import type {
  ProjectMemoryCandidate,
  ProjectMemoryItem,
  ProjectMemoryKind,
  ProjectMemoryStatus,
} from '../../../../shared/workbench'
import { buildMemoryEdges } from './memory-edges'

export interface MemoryGraphNode {
  id: string
  candidate: boolean
  kind: ProjectMemoryKind
  status: ProjectMemoryStatus
  topic: string
  cluster: string
  text: string
  at: string
  x: number
  y: number
  z: number
  radius: number
  opacity: number
  evidenceCount: number
  revisionCount: number
  confirmed: boolean
}

export type MemoryGraphEdgeKind = 'topic' | 'supersedes' | 'evidence'

export interface MemoryGraphEdge {
  from: string
  to: string
  kind: MemoryGraphEdgeKind
}

export interface MemoryGraphCluster {
  key: string
  label: string
  x: number
  y: number
  z: number
  count: number
}

export interface MemoryGraph {
  nodes: MemoryGraphNode[]
  edges: MemoryGraphEdge[]
  clusters: MemoryGraphCluster[]
  timeMin: number
  timeMax: number
}

const MAX_CLUSTERS = 20
const OTHER_CLUSTER = '__other__'
const UNTITLED_CLUSTER = '__untitled__'
const TIME_HEIGHT = 3.4
// 合并簇可能包含几百条记忆；超过这个数量就按原始主题再分子环，否则会叠成一根光柱。
const DENSE_CLUSTER_SIZE = 40
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

interface GraphEntry {
  id: string
  candidate: boolean
  kind: ProjectMemoryKind
  status: ProjectMemoryStatus
  topic: string
  cluster: string
  text: string
  at: string
  evidenceCount: number
  revisionCount: number
  confirmed: boolean
  time: number
  weight?: number
}

function hash01(text: string): number {
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) / 4294967296
}

function timeOf(value: string | null | undefined): number {
  const time = Date.parse(value ?? '')
  return Number.isNaN(time) ? 0 : time
}

function topicOf(item: ProjectMemoryItem | ProjectMemoryCandidate): string {
  return (item.topic ?? '').trim()
}

function entryOfItem(item: ProjectMemoryItem): GraphEntry {
  const topic = topicOf(item)
  return {
    id: item.id,
    candidate: false,
    kind: item.kind,
    status: item.status,
    topic: topic || '未分组',
    cluster: topic || UNTITLED_CLUSTER,
    text: item.text,
    at: item.updatedAt || item.createdAt,
    evidenceCount: item.evidence.length,
    revisionCount: item.revisions.length,
    confirmed: item.confirmedByUser,
    weight: item.learning?.weight,
    time: timeOf(item.updatedAt || item.createdAt),
  }
}

function entryOfCandidate(candidate: ProjectMemoryCandidate): GraphEntry {
  const topic = topicOf(candidate)
  return {
    id: `candidate:${candidate.id}`,
    candidate: true,
    kind: candidate.kind,
    status: 'active',
    topic: topic || '未分组',
    cluster: topic || UNTITLED_CLUSTER,
    text: candidate.text,
    at: candidate.createdAt,
    evidenceCount: candidate.evidence.length,
    revisionCount: 0,
    confirmed: candidate.confirmedByUser,
    time: timeOf(candidate.createdAt),
  }
}

/**
 * 星图是纯投影：位置只由记忆内容、主题和更新时间决定，不写回任何存储。
 * 同一份数据必须得到同一套坐标，否则每次刷新页面节点都会重新洗牌。
 */
export function buildMemoryGraph(
  items: ProjectMemoryItem[],
  candidates: ProjectMemoryCandidate[],
): MemoryGraph {
  const entries: GraphEntry[] = [
    ...items.filter(item => item.status !== 'deleted').map(entryOfItem),
    ...candidates.map(entryOfCandidate),
  ]
  if (!entries.length) {
    return { nodes: [], edges: [], clusters: [], timeMin: 0, timeMax: 0 }
  }

  const counts = new Map<string, number>()
  for (const entry of entries) {
    counts.set(entry.cluster, (counts.get(entry.cluster) ?? 0) + 1)
  }
  const ranked = [...counts.entries()].sort((left, right) =>
    right[1] - left[1] || left[0].localeCompare(right[0], 'zh-CN'),
  )
  const overflow = ranked.length > MAX_CLUSTERS
  const untitled = counts.has(UNTITLED_CLUSTER)
  const individual = overflow
    ? new Set(
      ranked
        .filter(([key]) => key !== UNTITLED_CLUSTER)
        .slice(0, Math.max(1, MAX_CLUSTERS - 1 - (untitled ? 1 : 0)))
        .map(([key]) => key),
    )
    : new Set(ranked.map(([key]) => key))

  const clusterCounts = new Map<string, number>()
  for (const entry of entries) {
    // 超出 20 个主题时合并成“其他”，但节点自己的 topic 仍保留，点开详情能看全。
    if (!individual.has(entry.cluster) && entry.cluster !== UNTITLED_CLUSTER) {
      entry.cluster = OTHER_CLUSTER
    }
    clusterCounts.set(entry.cluster, (clusterCounts.get(entry.cluster) ?? 0) + 1)
  }

  const clusterList: MemoryGraphCluster[] = [...clusterCounts.entries()].map(([key, count]) => ({
    key,
    label: key === OTHER_CLUSTER ? '其他' : key === UNTITLED_CLUSTER ? '未分组' : key,
    x: 0,
    y: 0,
    z: 0,
    count,
  }))
  clusterList.sort((left, right) => {
    if (left.key === UNTITLED_CLUSTER) return 1
    if (right.key === UNTITLED_CLUSTER) return -1
    if (left.key === OTHER_CLUSTER) return 1
    if (right.key === OTHER_CLUSTER) return -1
    return right.count - left.count || left.label.localeCompare(right.label, 'zh-CN')
  })
  clusterList.forEach((cluster, index) => {
    // 等角铺开让星团在画面上分布均匀；单主题收在中心，避免整张图偏到一侧。
    if (clusterList.length === 1) {
      cluster.x = 0
      cluster.z = 0
      return
    }
    const angle = -Math.PI / 2 + (index / clusterList.length) * Math.PI * 2
    const radius = 3.2 + 0.35 * Math.sqrt(index)
    cluster.x = Math.cos(angle) * radius
    cluster.z = Math.sin(angle) * radius
  })

  const times = entries.map(entry => entry.time)
  const timeMin = Math.min(...times)
  const timeMax = Math.max(...times)
  const timeSpan = timeMax - timeMin
  // 同一天写入的条目没有时间差，改用顺序铺开，避免全部叠在一条线上。
  const flatTime = timeSpan < 60_000
  const yOf = (entry: GraphEntry, index: number): number => {
    if (flatTime) {
      const ratio = entries.length > 1 ? index / (entries.length - 1) : 0.5
      return (ratio - 0.5) * 1.2
    }
    return -TIME_HEIGHT / 2 + TIME_HEIGHT * ((entry.time - timeMin) / timeSpan)
  }

  const nodes: MemoryGraphNode[] = []
  const entriesByCluster = new Map<string, GraphEntry[]>()
  for (const entry of entries) {
    const group = entriesByCluster.get(entry.cluster) ?? []
    group.push(entry)
    entriesByCluster.set(entry.cluster, group)
  }
  let globalIndex = 0
  for (const cluster of clusterList) {
    const members = (entriesByCluster.get(cluster.key) ?? []).sort((left, right) =>
      left.time - right.time || left.id.localeCompare(right.id),
    )
    const dense = members.length > DENSE_CLUSTER_SIZE
    const topics = dense
      ? [...new Set(members.map(entry => entry.topic))].sort((left, right) => left.localeCompare(right, 'zh-CN'))
      : []
    const topicSlots = new Map<string, { x: number; z: number }>()
    if (topics.length > 1) {
      topics.forEach((topic, index) => {
        const angle = index * GOLDEN_ANGLE
        const radius = 0.35 + 1.55 * Math.sqrt((index + 0.5) / topics.length)
        topicSlots.set(topic, { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius })
      })
    }
    // 星团越大，单圈半径按 sqrt(条数) 放大；分子环内的节点只做小幅抖动，避免跨主题混成一团。
    const spreadScale = dense ? Math.min(2.4, Math.sqrt(members.length / 20)) : 1
    members.forEach((entry, index) => {
      const angle = hash01(entry.id) * Math.PI * 2 + index * 0.9
      const slot = topicSlots.get(entry.topic)
      const spread = (0.12 + 0.5 * Math.sqrt((index + 1) / members.length))
        * spreadScale
        * (slot ? 0.4 : 1)
      const y = yOf(entry, globalIndex)
      // 仅改变大小和亮度，评分后保留节点位置；旧记忆按中等权重呈现。
      const strength = Math.min(100, Math.max(0, entry.weight ?? 50)) / 100
      globalIndex += 1
      nodes.push({
        id: entry.id,
        candidate: entry.candidate,
        kind: entry.kind,
        status: entry.status,
        topic: entry.topic,
        cluster: entry.cluster,
        text: entry.text,
        at: entry.at,
        x: cluster.x + (slot?.x ?? 0) + Math.cos(angle) * spread,
        y,
        z: cluster.z + (slot?.z ?? 0) + Math.sin(angle) * spread,
        radius: entry.candidate ? 0.085 : 0.065 + strength * 0.095,
        opacity: entry.candidate ? 1 : entry.status === 'active' ? 0.55 + strength * 0.45 : 0.32,
        evidenceCount: entry.evidenceCount,
        revisionCount: entry.revisionCount,
        confirmed: entry.confirmed,
      })
    })
  }

  const edges = buildMemoryEdges(items, nodes, clusterList)

  const clusterY = new Map<string, number>()
  for (const node of nodes) {
    clusterY.set(node.cluster, Math.max(clusterY.get(node.cluster) ?? -Infinity, node.y))
  }
  for (const cluster of clusterList) {
    cluster.y = (clusterY.get(cluster.key) ?? 0) + 0.3
  }

  return {
    nodes,
    edges,
    clusters: clusterList,
    timeMin,
    timeMax,
  }
}

export function memoryNodeIdOfCandidate(candidateId: string): string {
  return `candidate:${candidateId}`
}

export function candidateIdOfNode(nodeId: string | null | undefined): string | null {
  if (!nodeId || !nodeId.startsWith('candidate:')) return null
  return nodeId.slice('candidate:'.length)
}
