import type { MemoryTarget, Extraction } from './consolidation'
import { learningFor } from './lifecycle'
import type { ProjectMemoryStore } from '../project-memory'

export function recordExposure(store: ProjectMemoryStore, root: string | null, ids: unknown, at: number): void {
  if (!Array.isArray(ids) || !ids.length) return
  const wanted = new Set(ids.slice(0, 5))
  const time = new Date(at).toISOString()
  store.mutateItems(root, items => items.map(item => {
    if (!wanted.has(item.id) || item.status !== 'active') return item
    const learning = learningFor(item)
    if (learning.lastInjectedAt && learning.lastInjectedAt >= time) return item
    return { ...item, learning: { ...learning, injectionCount: learning.injectionCount + 1, lastInjectedAt: time } }
  }))
}

/** 只接受经插件按当前会话注入记录和新回答原文双重校验的反馈。 */
export function recordUse(target: MemoryTarget, result: Extraction): void {
  const corrected = new Set(result.correctedIds ?? [])
  const used = new Set(result.usedIds ?? [])
  if (!corrected.size && !used.size) return
  const seen = new Map(target.snapshot.items.map(i => [i.id, i]))
  const now = new Date().toISOString()
  target.store.mutateItems(target.root, items => items.map(item => {
    if (item.status !== 'active' || seen.get(item.id)?.updatedAt !== item.updatedAt ||
      !item.learning?.injectionCount || (!corrected.has(item.id) && !used.has(item.id))) return item
    const learning = learningFor(item)
    if (corrected.has(item.id)) learning.correctionCount++
    else {
      learning.effectiveUseCount++
      learning.lastUsedAt = now
    }
    return { ...item, learning }
  }))
}
