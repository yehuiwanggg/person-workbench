import type { DevelopmentNode } from '../../../../shared/development-record'
import type { CodeFlowItem } from '../../../../shared/dev-workbench'

/** 宿主编辑事件里的会话 id 带 `session-` 前缀；开发记录里统一存裸 id。 */
export function bareSessionId(id: string): string {
  return id.startsWith('session-') ? id.slice('session-'.length) : id
}

/** 编辑事件没有节点 id，只带 sessionId：先按会话聚合，再归到节点。 */
export function liveEditCounts(
  nodes: DevelopmentNode[],
  items: CodeFlowItem[]
): Map<string, number> {
  const bySession = new Map<string, number>()
  for (const item of items) bySession.set(item.sessionId, (bySession.get(item.sessionId) ?? 0) + 1)
  const counts = new Map<string, number>()
  for (const node of nodes) {
    let count = 0
    for (const id of node.sessionIds) count += bySession.get(id) ?? 0
    counts.set(node.id, count)
  }
  return counts
}

export function liveEditsForNode(node: DevelopmentNode | null, items: CodeFlowItem[]): CodeFlowItem[] {
  if (!node) return []
  const ids = new Set(node.sessionIds)
  return items.filter((item) => ids.has(item.sessionId))
}