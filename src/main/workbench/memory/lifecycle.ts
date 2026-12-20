import type { MemoryLearning, ProjectMemoryItem, ProjectMemoryKind } from '../../../shared/workbench'

export const DAY = 86_400_000
type Rating = MemoryLearning['rating']

// 稳定的决策比临时进度衰减慢。半衰期只影响权重，不代表删除时间。
const kinds: Record<ProjectMemoryKind, { importance: number; halfLife: number }> = {
  rule: { importance: 15, halfLife: 365 },
  decision: { importance: 13, halfLife: 180 },
  gotcha: { importance: 11, halfLife: 120 },
  note: { importance: 6, halfLife: 60 },
  progress: { importance: 2, halfLife: 14 },
}

function isRating(value: unknown): value is Rating {
  return value === null || value === 1 || value === 2 || value === 3 || value === 4 || value === 5
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null
  return new Date(value).toISOString()
}

export function lastActivity(item: ProjectMemoryItem, learning: MemoryLearning): number {
  return Math.max(...[
    learning.observedAt, learning.lastUsedAt, learning.ratedAt, item.createdAt, item.updatedAt,
  ].map(value => Date.parse(value ?? '') || 0))
}

function importanceScore(item: ProjectMemoryItem, learning: MemoryLearning, now: number): number {
  if (learning.rating === 1) return 0
  const kind = kinds[item.kind]
  const days = Math.max(0, now - lastActivity(item, learning)) / DAY
  const freshness = 2 ** (-days / kind.halfLife)
  // 未评分从中性开始，随时间衰减。用户明确认可的评分保留独立的权重下限。
  const rating = learning.rating
  const approval = rating === null ? 20 * freshness : (rating - 1) * 10 * (rating < 3 ? freshness : 1)
  // 注入次数不加分，只有可验证的有效使用才有收益，且边际收益递减。
  const usefulness = Math.min(20, 5 * Math.log2(1 + learning.effectiveUseCount)) * freshness
  const confidence = item.confirmedByUser || item.provenance === 'explicit' ? 10 : item.provenance === 'observed' ? 7 : 3
  const penalty = Math.min(25, 5 * learning.correctionCount)
  const score = approval + usefulness + kind.importance + freshness * 15 + confidence - penalty
  return Math.max(0, Math.min(100, Math.round(score)))
}

/** V4 缺少学习记录，首次升级时从今天开始观察，不能把历史空白当作长期未使用。 */
export function learningFor(item: ProjectMemoryItem, now = Date.now()): MemoryLearning {
  const previous = item.learning
  const rating = isRating(previous?.rating) ? previous.rating : null
  const current = new Date(now).toISOString()
  const learning: MemoryLearning = {
    rating,
    ratedAt: rating === null ? null : timestamp(previous?.ratedAt),
    injectionCount: count(previous?.injectionCount),
    effectiveUseCount: count(previous?.effectiveUseCount),
    lastInjectedAt: timestamp(previous?.lastInjectedAt),
    lastUsedAt: timestamp(previous?.lastUsedAt),
    correctionCount: count(previous?.correctionCount),
    weight: 0,
    archivedAt: item.status === 'archived' ? timestamp(previous?.archivedAt) ?? current : null,
    protected: previous?.protected === true || rating === 5 || item.confirmedByUser
      || item.provenance === 'explicit' || item.provenance === 'legacy',
    observedAt: timestamp(previous?.observedAt) ?? current,
    sourceProjectId: typeof previous?.sourceProjectId === 'string' ? previous.sourceProjectId : null,
  }
  learning.weight = importanceScore(item, learning, now)
  return learning
}

export function rateMemory(item: ProjectMemoryItem, rating: unknown, now: number): ProjectMemoryItem {
  if (!isRating(rating)) throw new Error('评分必须为 1 到 5 的整数，或取消评分')
  if (item.status === 'deleted' || item.status === 'superseded') throw new Error('记忆已删除或已被替代')
  const learning = learningFor(item, now)
  const date = new Date(now).toISOString()
  // 撤销五星只撤销该评分赋予的保护，手工记录和用户明确要求由来源重新判定。
  if (learning.rating === 5 && rating !== 5) learning.protected = false
  learning.rating = rating
  learning.ratedAt = rating === null ? null : date
  const next = { ...item, learning }
  if (rating === 1 && item.status !== 'archived') {
    next.status = 'archived'
    learning.archivedAt = date
  } else if (rating !== 1 && item.status === 'archived') {
    next.status = item.validUntil && Date.parse(item.validUntil) <= now ? 'expired' : 'active'
    learning.archivedAt = null
    // 主动恢复后给出新的观察窗口，防止下次维护立即再次归档。
    learning.observedAt = date
  }
  next.learning = learningFor(next, now)
  return next
}

export function restoreMemory(item: ProjectMemoryItem, now: number): ProjectMemoryItem {
  if (item.status !== 'archived') throw new Error('只有已归档的记忆可以恢复')
  const rating = item.learning?.rating ?? null
  return rateMemory(item, rating === 1 ? null : rating, now)
}
