import type { ProjectMemoryItem } from '../../shared/workbench'

export interface MemorySnapshotItem {
  id: string
  kind: string
  text: string
  topic: string | null
  updatedAt: string
  validUntil?: string | null
}

const STABLE_KINDS = new Set(['rule', 'decision', 'gotcha'])

/**
 * 插件请求体有 256KB 上限，所以只推最近 30 条、每条截 2000 字。
 * 但截断前必须把规则/决策/坑排到前面：它们数量少、约束强，
 * 按文件顺序截断会被大量进度挤掉；插件后面再按相关度选也选不到。
 */
export function snapshotMemoryItems(
  items: ProjectMemoryItem[],
  now = Date.now(),
  limit = 30,
): MemorySnapshotItem[] {
  return items
    .filter(item => item.status === 'active')
    .filter(item => !item.validUntil || Date.parse(item.validUntil) > now)
    .slice()
    .sort((left, right) => {
      const stable = Number(STABLE_KINDS.has(right.kind)) - Number(STABLE_KINDS.has(left.kind))
      if (stable) return stable
      return (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0)
    })
    .slice(0, Math.max(0, limit))
    .map(item => ({
      id: item.id,
      kind: item.kind,
      text: item.text.slice(0, 2000),
      topic: item.topic,
      updatedAt: item.updatedAt,
      validUntil: item.validUntil,
    }))
}