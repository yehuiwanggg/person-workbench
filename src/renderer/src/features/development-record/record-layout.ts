import type { DevelopmentNode } from '../../../../shared/development-record'
import { branchTone, type RecordTone } from './record-events'

export const RECORD_NODE_W = 214
export const RECORD_NODE_H = 48

const ROW_GAP = 84
const TOP_GAP = 56
const DAY_RAIL_WIDTH = 136
const RIGHT_GAP = 72
export const BUBBLE_GAP = 48

export interface PlacedNode {
  node: DevelopmentNode
  /** 节点圆点：主线在主干上，分支在线段末端。 */
  anchorX: number
  cardLeft: number
  y: number
  side: 'center' | 'left' | 'right'
  depth: number
  tone: RecordTone
  parent: PlacedNode | null
  orphan: boolean
  current: boolean
}

export interface RecordDay {
  key: string
  label: string
  full: string
  y: number
}

export interface RecordLayout {
  placed: PlacedNode[]
  byId: Map<string, PlacedNode>
  days: RecordDay[]
  width: number
  height: number
  trunkX: number
  trunkTop: number
  trunkBottom: number
  axisX: number
}

/**
 * 设计稿是「主线向下、分支向两侧」的倒树，而存储只有 parentId。
 * 布局必须只依赖节点顺序推导：主线固定在中轴，分支按父节点所在侧交替，
 * 嵌套分支最多再外扩两级，避免长历史把画布推到无法阅读的宽度。
 * 每个节点在线上是一个圆点，气泡退到圆点外侧，中间留一条连接线。
 */
export function layoutRecord(nodes: DevelopmentNode[], minWidth = 0): RecordLayout {
  const placed: PlacedNode[] = []
  const byId = new Map<string, PlacedNode>()
  let branchCount = 0
  let minX = 0
  let maxX = RECORD_NODE_W

  nodes.forEach((node, index) => {
    const parent = node.parentId ? byId.get(node.parentId) ?? null : null
    const y = TOP_GAP + index * ROW_GAP
    let anchorX = 0
    let side: PlacedNode['side'] = 'center'
    let depth = 0

    if (node.placement !== 'main') {
      const direction = parent && parent.side !== 'center'
        ? (parent.side === 'right' ? 1 : -1)
        : (branchCount++ % 2 === 0 ? 1 : -1)
      depth = Math.min((parent?.depth ?? 0) + 1, 3)
      anchorX = direction * (222 + (depth - 1) * 146)
      side = direction === 1 ? 'right' : 'left'
    }

    const cardLeft = side === 'center'
      ? anchorX + BUBBLE_GAP
      : side === 'right' ? anchorX + BUBBLE_GAP : anchorX - RECORD_NODE_W - BUBBLE_GAP

    const point: PlacedNode = {
      node,
      anchorX,
      cardLeft,
      y,
      side,
      depth,
      tone: branchTone(node.title, node.placement),
      parent,
      orphan: Boolean(node.parentId && !parent),
      current: false
    }
    placed.push(point)
    byId.set(node.id, point)
    minX = Math.min(minX, cardLeft)
    maxX = Math.max(maxX, cardLeft + RECORD_NODE_W)
  })

  if (placed.length > 0) placed[placed.length - 1].current = true

  // 日期固定在画布最左侧，主干放在画布正中；左右两侧各按内容最远边界留白。
  // minWidth 是画布可视宽度：内容较少时也让画布铺满，日期才能真的贴在最左边。
  const halfWidth = Math.max(-minX + DAY_RAIL_WIDTH + 8, maxX + RIGHT_GAP, minWidth / 2, 300)
  const trunkX = halfWidth
  for (const point of placed) {
    point.anchorX += trunkX
    point.cardLeft += trunkX
  }

  const days: RecordDay[] = []
  for (const point of placed) {
    const date = new Date(point.node.at)
    if (Number.isNaN(date.getTime())) continue
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const key = `${date.getFullYear()}-${month}-${day}`
    const previous = days[days.length - 1]
    if (previous?.key === key) continue
    days.push({
      key,
      label: `${month}-${day}`,
      full: `${date.getFullYear()}-${month}-${day}`,
      y: point.y
    })
  }

  const bottom = placed.length > 0
    ? placed[placed.length - 1].y + 44
    : TOP_GAP + 120
  const height = Math.max(460, TOP_GAP + placed.length * ROW_GAP + 180)

  return {
    placed,
    byId,
    days,
    width: Math.max(600, halfWidth * 2),
    height,
    trunkX,
    // 主干始终向下延伸，最后一张卡片下方保留一段「还在继续」的视觉。
    trunkTop: 16,
    trunkBottom: Math.max(bottom, height - 48),
    axisX: 60
  }
}