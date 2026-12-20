import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite } from './file'
import type { ProjectMemoryItem } from '../../../shared/workbench'
import { projectMemoryKey } from '../project-memory'

const DAY = 86_400_000
export const scopeId = (root: string | null): string => root ? projectMemoryKey(root) : 'global'
export const fingerprint = (text: string): string => createHash('sha256')
  .update(text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '')).digest('hex')

interface Vote {
  key: string
  scope: string
  digest: string
  kind: string
  rating: number
  at: number
}

interface Checkpoint { key: string; cursor: string }
interface FeedbackState {
  votes: Vote[]
  checkpoints: Checkpoint[]
  reviews: Record<string, number>
}

/** 跨项目只比较不可逆摘要。不在反馈索引中复制记忆、会话正文或工作目录。 */
export class MemoryFeedback {
  private readonly file: string
  private readonly state: FeedbackState = { votes: [], checkpoints: [], reviews: {} }

  constructor(dir: string) {
    this.file = join(dir, 'feedback-v1.json')
    if (!existsSync(this.file)) return
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as FeedbackState
      this.state.votes = raw.votes.filter(v => v && Number.isFinite(v.at) && Number.isInteger(v.rating))
      this.state.checkpoints = raw.checkpoints.filter(c => c && typeof c.cursor === 'string')
      if (raw.reviews && typeof raw.reviews === 'object') this.state.reviews = raw.reviews
    } catch {
      // 派生索引损坏时保留原始评分，按下次读取的条目重建。
    }
  }

  private save(): void {
    atomicWrite(this.file, JSON.stringify(this.state))
  }

  sync(root: string | null, items: ProjectMemoryItem[]): void {
    const scope = scopeId(root)
    const votes = new Map(this.state.votes.map(v => [v.key, v]))
    let changed = false
    for (const item of items) {
      const key = `${scope}/${item.id}`
      const rating = item.status === 'deleted' ? 1 : item.learning?.rating
      const old = votes.get(key)
      if (!rating || item.status === 'superseded') {
        if (votes.delete(key)) changed = true
        continue
      }
      const at = Date.parse(item.status === 'deleted' ? item.updatedAt : item.learning?.ratedAt || item.updatedAt)
      const digest = fingerprint(item.text)
      if (old && old.rating === rating && old.digest === digest && old.at === at) continue
      votes.set(key, { key, scope, rating, digest, kind: item.kind, at: at || Date.now() })
      changed = true
    }
    if (!changed) return
    this.state.votes = [...votes.values()].sort((a, b) => b.at - a.at).slice(0, 5000)
    this.save()
  }

  rejected(root: string | null, text: string): boolean {
    const digest = fingerprint(text)
    const scope = scopeId(root)
    return this.state.votes.some(v => v.digest === digest && v.rating === 1 &&
      (v.scope === scope || v.scope === 'global'))
  }

  supportedAcrossProjects(text: string): boolean {
    const digest = fingerprint(text)
    const matches = this.state.votes.filter(v => v.scope !== 'global' && v.digest === digest)
    return !matches.some(v => v.rating <= 2) && new Set(matches.filter(v => v.rating >= 4).map(v => v.scope)).size >= 3
  }

  /** 按类型和范围分别聚合，修改评分直接替换旧样本。模型结合本轮相关正反例判断。 */
  preferences(roots: (string | null)[], now = Date.now()): string {
    const scopes = new Set(roots.map(scopeId))
    const groups = new Map<string, { total: number; weight: number; count: number }>()
    for (const v of this.state.votes) {
      if (!scopes.has(v.scope) || v.rating === 3) continue
      const name = `${v.scope === 'global' ? '全局' : '当前项目'} ${v.kind}`
      const group = groups.get(name) ?? { total: 0, weight: 0, count: 0 }
      const weight = 2 ** (-Math.max(0, now - v.at) / (90 * DAY))
      group.total += weight * (v.rating - 3)
      group.weight += weight
      group.count++
      groups.set(name, group)
    }
    const rules: string[] = []
    for (const [name, group] of groups) {
      if (group.count < 3 || group.weight < 1 || Math.abs(group.total / group.weight) < 0.6) continue
      rules.push(`${name}（${group.count} 条反馈）${group.total > 0 ? '优先保留可复用信息' : '从严筛选，避免日常琐事'}`)
    }
    return rules.join('\n')
  }

  cursor(key: string): string | undefined {
    return this.state.checkpoints.find(c => c.key === key)?.cursor
  }

  due(scope: string): boolean {
    return Date.now() - (this.state.reviews[scope] ?? 0) > 7 * DAY
  }

  advance(key: string, cursor: unknown, reviewed?: string): void {
    if (reviewed) this.state.reviews[reviewed] = Date.now()
    if (typeof cursor === 'string' && cursor && cursor.length <= 2048) {
      this.state.checkpoints = [{ key, cursor }, ...this.state.checkpoints.filter(c => c.key !== key)].slice(0, 1000)
    }
    this.save()
  }
}
