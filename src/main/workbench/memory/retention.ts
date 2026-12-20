import type { ProjectMemoryItem } from '../../../shared/workbench'
import { DAY, lastActivity, learningFor } from './lifecycle'

interface Preview {
  id: string
  archivedAt: string
  simulatedAt: number
}

export interface MaintenanceState {
  lastAt: number
  previews: Preview[]
}

export interface MaintenanceResult {
  changed: boolean
  archived: number
  simulated: number
  removed: number
}

export function maintenanceState(raw: unknown, now: number): MaintenanceState {
  const state = raw as Partial<MaintenanceState> | null
  const lastAt = typeof state?.lastAt === 'number' && Number.isFinite(state.lastAt) ? state.lastAt : now
  const previews = Array.isArray(state?.previews) ? state.previews.filter(entry =>
    typeof entry?.id === 'string' && typeof entry.archivedAt === 'string' && Number.isFinite(entry.simulatedAt),
  ) : []
  return { lastAt, previews }
}

/** 仅对当前打开的项目维护。长期未打开时，超过首月的时间按四分之一计算。 */
export function maintainItems(
  items: ProjectMemoryItem[], prior: MaintenanceState, global: boolean, now: number,
): { state: MaintenanceState; items: ProjectMemoryItem[]; result: MaintenanceResult } {
  const result = { changed: false, archived: 0, simulated: 0, removed: 0 }
  const next: ProjectMemoryItem[] = []
  const state: MaintenanceState = { lastAt: now, previews: [] }
  const previews = new Map(prior.previews.map(entry => [entry.id, entry]))
  const date = new Date(now).toISOString()
  const reopened = !global && now - prior.lastAt > 30 * DAY
  for (const item of items) {
    const learning = learningFor(item, now)
    if (item.status === 'deleted' || item.status === 'superseded' || learning.protected) {
      next.push({ ...item, learning })
      continue
    }
    if (reopened && item.status === 'active') {
      const last = lastActivity(item, learning)
      const idle = Math.max(0, now - Math.max(last, prior.lastAt) - 30 * DAY)
      if (idle > 0) {
        learning.observedAt = new Date(last + idle * 0.75).toISOString()
        learning.weight = learningFor({ ...item, learning }, now).weight
        result.changed = true
      }
    }
    const unused = now - lastActivity(item, learning)
    const stale = unused > 60 * DAY && learning.weight < 20
    const expired = !!item.validUntil && Date.parse(item.validUntil) <= now && unused >= 30 * DAY
    const eligible = learning.rating === 1 || stale || expired
    if (item.status === 'archived') {
      const archivedAt = learning.archivedAt ?? date
      if (eligible && now - Date.parse(archivedAt) >= 30 * DAY) {
        // 删除必须跨两轮维护。按归档时间匹配，恢复再归档不能沿用上次的预演。
        const preview = previews.get(item.id)
        if (!reopened && preview?.archivedAt === archivedAt && now - preview.simulatedAt >= DAY) {
          result.removed++
          continue
        }
        if (!reopened && preview?.archivedAt === archivedAt) state.previews.push(preview)
        else {
          state.previews.push({ id: item.id, archivedAt, simulatedAt: now })
          result.simulated++
        }
      }
    } else if (eligible) {
      next.push({ ...item, status: 'archived', learning: { ...learning, archivedAt: date } })
      result.archived++
      continue
    }
    next.push({ ...item, learning })
  }
  result.changed ||= result.archived + result.simulated + result.removed > 0
    || state.previews.length !== prior.previews.length
  return { state, items: next, result }
}
