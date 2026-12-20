import type { MemoryGraph } from './memory-graph'

// 评分和使用统计只会改变节点的显示属性。布局相同时沿用当前相机、缓冲区和轨道控制器。
export function sameMemoryLayout(left: MemoryGraph, right: MemoryGraph): boolean {
  if (left === right) return true
  if (left.nodes.length !== right.nodes.length || left.edges.length !== right.edges.length) return false
  return left.nodes.every((node, index) => {
    const other = right.nodes[index]
    return node.id === other.id && node.kind === other.kind && node.candidate === other.candidate
      && node.cluster === other.cluster && node.x === other.x && node.y === other.y && node.z === other.z
  }) && left.edges.every((edge, index) => {
    const other = right.edges[index]
    return edge.from === other.from && edge.to === other.to && edge.kind === other.kind
  })
}
