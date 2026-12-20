import type { ProjectMemoryItem } from '../../../../shared/workbench'
import type { MemoryGraphCluster, MemoryGraphEdge, MemoryGraphEdgeKind, MemoryGraphNode } from './memory-graph'

const MAX_EDGES_PER_NODE = 4
const OTHER_CLUSTER = '__other__'

export function buildMemoryEdges(
  items: ProjectMemoryItem[],
  nodes: MemoryGraphNode[],
  clusterList: MemoryGraphCluster[],
): MemoryGraphEdge[] {
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const edges: MemoryGraphEdge[] = []
  const seen = new Set<string>()
  const degree = new Map<string, number>()
  const addEdge = (from: string, to: string, kind: MemoryGraphEdgeKind): void => {
    if (from === to || !nodeById.has(from) || !nodeById.has(to)) return
    // 星图连线只用于提示关系；每个节点最多 4 条，防止 500 条记忆连成毛球。
    if ((degree.get(from) ?? 0) >= MAX_EDGES_PER_NODE) return
    if ((degree.get(to) ?? 0) >= MAX_EDGES_PER_NODE) return
    const pair = [from, to].sort().join('|')
    const key = `${kind}|${pair}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ from, to, kind })
    degree.set(from, (degree.get(from) ?? 0) + 1)
    degree.set(to, (degree.get(to) ?? 0) + 1)
  }

  // 合并簇越大，连线越像噪声；密度超过 60 后只保留独立主题内部的骨干线。
  const denseOther = clusterList.find(cluster => (
    cluster.key === OTHER_CLUSTER && cluster.count > 60
  ))
  const denseOtherIds = new Set(denseOther
    ? nodes.filter(node => node.cluster === OTHER_CLUSTER).map(node => node.id)
    : [])

  // 替代关系优先画，保证“旧条目被谁替代”不会被同主题骨干线挤掉。
  for (const item of items) {
    if (item.status === 'deleted' || !item.supersedes) continue
    if (denseOtherIds.has(item.id) || denseOtherIds.has(item.supersedes)) continue
    addEdge(item.id, item.supersedes, 'supersedes')
  }

  for (const cluster of clusterList) {
    // 合并簇里跨主题的骨干线会把几百个节点连成白色毛球；只保留替代/证据关系更易读。
    if (cluster.key === OTHER_CLUSTER && cluster.count > 60) continue
    const members = nodes
      .filter(node => node.cluster === cluster.key)
      .sort((left, right) => left.y - right.y || left.id.localeCompare(right.id))
    for (let index = 1; index < members.length; index += 1) {
      addEdge(members[index - 1].id, members[index].id, 'topic')
    }
  }

  const bySession = new Map<string, string[]>()
  for (const item of items) {
    if (item.status === 'deleted') continue
    const sessionId = item.evidence.find(entry => entry.type === 'session' && entry.sessionId)?.sessionId
    if (!sessionId) continue
    const ids = bySession.get(sessionId) ?? []
    ids.push(item.id)
    bySession.set(sessionId, ids)
  }
  for (const ids of bySession.values()) {
    // 同一段会话里提炼出的条目互相连一条弱线；超过 8 条就不画，避免把整图串起来。
    if (ids.length < 2 || ids.length > 8) continue
    // 合并簇节点太密，会话线只会糊成一片；整组跳过，保留替代关系。
    if (ids.some(id => denseOtherIds.has(id))) continue
    for (let index = 1; index < ids.length; index += 1) {
      addEdge(ids[index - 1], ids[index], 'evidence')
    }
  }
  return edges
}
