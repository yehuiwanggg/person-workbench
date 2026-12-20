import { randomUUID } from 'node:crypto'
import type { ProjectMemory, ProjectMemoryItem, ProjectMemoryRevision } from '../../../shared/workbench'
import {
  isProjectKind, MAX_MEMORY_EVIDENCE, MAX_MEMORY_REVISIONS, MAX_PROJECT_CANDIDATES, MAX_PROJECT_ITEMS,
  normalizeMemoryEvidence, normalizeProjectTopic, PROGRESS_TTL_DAYS, type ProjectMemoryStore,
} from '../project-memory'
import { fingerprint, type MemoryFeedback, scopeId } from './feedback'
import { learningFor } from './lifecycle'

export interface MemoryTarget {
  scope: 'global' | 'project'
  root: string | null
  store: ProjectMemoryStore
  snapshot: ProjectMemory
}

export interface Extraction {
  sessionId: string
  cursor?: string
  hasMore?: boolean
  candidates: unknown[]
  usedIds?: string[]
  correctedIds?: string[]
  injectedIds?: string[]
}

const secret = /(?:\b(?:secret|password|token|authorization|api[_-]?key|passwd)\s*[:=]|(?:密码|口令|令牌)\s*[:：=]|-----BEGIN [\w ]*PRIVATE KEY|\bsk-[\w-]{12,}|\[已隐藏\])/i
const projectDetail = /(?:\b\d{1,3}(?:\.\d{1,3}){3}\b|[a-z]:[\\/]|https?:\/\/|[\w.-]+@[\w.-]+|\/(?:home|usr|opt|etc|var|Users)\/|本项目|当前项目|这个项目|本仓库|当前仓库|本服务|端口\s*\d+)/i
const globalIntent = /所有项目|每个项目|跨项目|全局|任何项目|一律|以后都|总是|通用规则|我(?:一般|习惯|偏好|喜欢)|(?:回答|回复|沟通|交流).{0,8}(?:中文|英文|简洁)|(?:中文|英文).{0,6}(?:回复|回答|交流)|all projects|globally|always/i
const norm = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '')

function overlap(a: string, b: string): number {
  const x = norm(a), y = norm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const pairs = (s: string): Set<string> => new Set(Array.from(s.slice(1), (_, i) => s.slice(i, i + 2)))
  const left = pairs(x), right = pairs(y)
  return 2 * [...left].filter(key => right.has(key)).length / Math.max(1, left.size + right.size)
}

function replace(item: ProjectMemoryItem, patch: Partial<ProjectMemoryItem>, now: string): ProjectMemoryItem {
  const { kind, text, topic, status, updatedAt } = item
  const previous: ProjectMemoryRevision = { kind, text, topic, status, updatedAt }
  return { ...item, ...patch, updatedAt: now, revisions: [previous, ...item.revisions].slice(0, MAX_MEMORY_REVISIONS) }
}

function mutable(item: ProjectMemoryItem): boolean {
  return item.status === 'active' && item.provenance === 'inferred' && !item.confirmedByUser &&
    !item.learning?.protected && (item.learning?.rating ?? 0) < 4
}

function current(target: MemoryTarget, id: unknown): ProjectMemoryItem | undefined {
  const before = target.snapshot.items.find(item => item.id === id)
  const latest = target.store.read(target.root).items.find(item => item.id === id)
  if (!before || !latest || latest.status !== 'active' || before.updatedAt !== latest.updatedAt ||
    before.learning?.ratedAt !== latest.learning?.ratedAt) return
  return latest
}

function revise(target: MemoryTarget, id: string, patch: Partial<ProjectMemoryItem>, now: string): void {
  target.store.mutateItems(target.root, items => items.map(item => item.id === id ? replace(item, patch, now) : item))
}

function deduplicate(target: MemoryTarget, keep: ProjectMemoryItem, sourceId: unknown, now: string): void {
  const old = current(target, sourceId)
  if (!old || old.id === keep.id || old.kind !== keep.kind || !mutable(old) || old.learning?.rating ||
    overlap(old.text, keep.text) < 0.85 || (keep.learning?.rating ?? 3) < 3) return
  // 不能因文本高度相似而合并包含不同版本号或相反要求的条目。
  const facts = (s: string): string => (s.match(/\d+|禁止|不要|不|仅|必须|never|not|only/gi) ?? []).join('|')
  if (facts(old.text) !== facts(keep.text)) return
  const evidence = [...keep.evidence, ...old.evidence].slice(0, MAX_MEMORY_EVIDENCE)
  target.store.mutateItems(target.root, items => items.map(item => {
    if (item.id === keep.id) return replace(item, { evidence }, now)
    if (item.id === old.id) return replace(item, { status: 'superseded' }, now)
    return item
  }))
}

/** 模型只能建议操作。每次落盘都重新核对作用域、历史版本、用户反馈及证据。 */
export function consolidate(
  targets: MemoryTarget[], result: Extraction, feedback: MemoryFeedback, root: string | null, review: boolean,
): void {
  const now = new Date().toISOString()
  for (const value of result.candidates.slice(0, 10)) {
    if (!value || typeof value !== 'object') continue
    const raw = value as Record<string, unknown>
    const action = raw.action ?? 'create'
    if (!['create', 'reinforce', 'merge', 'update', 'supersede', 'promote', 'demote'].includes(String(action))) continue
    const source = targets.find(t => t.snapshot.items.some(item => item.id === raw.targetId))
    const prior = source && current(source, raw.targetId)
    const scope = raw.scope ?? (targets.length === 1 ? targets[0].scope : 'project')
    let target = targets.find(t => t.scope === scope)
    if (!target || (action !== 'create' && !prior)) continue
    const writable = (t: MemoryTarget): boolean => t.snapshot.autoWrite && t.store.read(t.root).autoWrite
    if (action === 'merge' && raw.sourceId) {
      if (review && prior && source === target && writable(target)) deduplicate(target, prior, raw.sourceId, now)
      continue
    }
    const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 2000) : ''
    const kind = raw.kind
    const topic = normalizeProjectTopic(raw.topic)
    const evidence = normalizeMemoryEvidence(raw.evidence).filter(e => e.type === 'session' && e.quote &&
      (!e.sessionId || e.sessionId === result.sessionId)).map(e => ({ ...e, sessionId: result.sessionId }))
    if (!text || !isProjectKind(kind) || !evidence.length) continue
    const quote = evidence[0].quote ?? ''
    const content = `${topic ?? ''} ${text} ${quote}`
    if (secret.test(content) || feedback.rejected(root, text)) continue
    const explicit = raw.userEvidence === true
    const general = kind === 'rule' && !projectDetail.test(content) && (
      (explicit && globalIntent.test(quote)) || feedback.supportedAcrossProjects(text))
    if (action === 'promote' && (!general || source?.scope !== 'project' || scope !== 'global')) continue
    if (action === 'demote' && (!explicit || scope !== 'project' || source?.scope !== 'global' ||
      !/仅限|只(?:有|在|适用|对|用)|本项目|当前项目|这个项目|only (?:in|for) this/i.test(quote) ||
      prior?.learning?.sourceProjectId !== scopeId(root))) continue
    if (scope === 'global' && !general && !(raw.scope === undefined && globalIntent.test(quote) && !projectDetail.test(content))) {
      target = targets.find(t => t.scope === 'project')
      if (!target) continue
    }
    const digest = fingerprint(text)
    if (action === 'create' && targets.some(t => t !== target && t.store.read(t.root).items.some(item =>
      item.status === 'active' && fingerprint(item.text) === digest))) continue
    const active = target.store.read(target.root)
    if (!active.autoExtract || active.error || feedback.rejected(target.root, text)) continue
    if (active.items.some(i => (i.status === 'deleted' || i.learning?.rating === 1) && overlap(i.text, text) >= 0.8)) continue
    const same = active.items.find(i => i.status !== 'superseded' && fingerprint(i.text) === digest)
    if (!writable(target)) {
      if (!same && active.candidates.length < MAX_PROJECT_CANDIDATES) target.store.addCandidates(target.root, [{ ...raw, evidence }], result.sessionId)
      continue
    }
    const moving = action === 'promote' || action === 'demote'
    if (moving && (!source || source === target || !writable(source) || !prior ||
      (!mutable(prior) && !(action === 'promote' && prior.provenance === 'inferred' && !prior.confirmedByUser &&
        fingerprint(prior.text) === fingerprint(text))))) continue
    if (!moving && prior && source !== target) continue
    if (same && prior && same.id !== prior.id) continue
    const match = prior ?? same
    if (match && !moving) {
      if (match.status !== 'active' || match.kind !== kind) continue
      if (action === 'reinforce' || same) {
        if (!explicit || match.evidence.some(e => e.sessionId === result.sessionId)) continue
        revise(target, match.id, { evidence: [...evidence, ...match.evidence].slice(0, MAX_MEMORY_EVIDENCE) }, now)
        continue
      }
      if (!mutable(match) || !explicit || ((!topic || match.topic !== topic) && overlap(match.text, text) < 0.35)) continue
      if (action === 'merge' || action === 'update') {
        revise(target, match.id, { text, topic, evidence: [...evidence, ...match.evidence].slice(0, MAX_MEMORY_EVIDENCE) }, now)
        continue
      }
      if (action !== 'supersede') continue
    }
    if (active.items.some(i => i.status === 'active' && i.id !== prior?.id && topic &&
      i.topic?.toLowerCase() === topic.toLowerCase() && i.kind === kind && overlap(i.text, text) > 0.6)) continue
    if (active.candidates.some(i => fingerprint(i.text) === fingerprint(text))) continue
    if (action !== 'supersede' && active.items.filter(i => i.status === 'active').length >= MAX_PROJECT_ITEMS) continue
    const item: ProjectMemoryItem = {
      id: randomUUID(), text, topic, kind, provenance: explicit && /记住|牢记|务必记下|remember this/i.test(quote) ? 'explicit' : 'inferred', confirmedByUser: false,
      evidence, createdAt: now, updatedAt: now, revisions: [], status: 'active',
      validUntil: kind === 'progress' ? new Date(Date.now() + PROGRESS_TTL_DAYS * 86_400_000).toISOString() : null,
      supersedes: action === 'supersede' ? prior?.id ?? null : null,
    }
    item.learning = { ...learningFor(item), sourceProjectId: root ? scopeId(root) : null }
    if (moving && prior && fingerprint(prior.text) === fingerprint(text)) {
      item.learning = { ...learningFor(prior), sourceProjectId: root ? scopeId(root) : null }
    }
    target.store.mutateItems(target.root, items => [item, ...items.map(old =>
      old.id === item.supersedes ? replace(old, { status: 'superseded' }, now) : old)])
    // 跨文件先写入目标，失败时原条目始终保留。
    if (moving && prior && source) revise(source, prior.id, { status: 'superseded' }, now)
  }
}
