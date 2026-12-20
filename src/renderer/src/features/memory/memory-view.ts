import type {
  ProjectMemoryCandidate,
  ProjectMemoryEvidence,
  ProjectMemoryItem,
  ProjectMemoryKind,
  ProjectMemoryProvenance,
  ProjectMemoryStatus,
} from '../../../../shared/workbench'

export type MemoryTab = 'all' | ProjectMemoryKind
export type MemoryView = 'list' | 'graph'
const MEMORY_VIEW_KEY = 'person-workbench.memory-view.v1'

export const KIND_ORDER: ProjectMemoryKind[] = ['rule', 'decision', 'gotcha', 'progress', 'note']
export const KIND_LABEL: Record<ProjectMemoryKind, string> = {
  rule: '规则',
  decision: '决策',
  gotcha: '坑',
  progress: '进度',
  note: '笔记',
}
export const TAB_ORDER: MemoryTab[] = ['all', ...KIND_ORDER]
export const PROVENANCE_LABEL: Record<ProjectMemoryProvenance, string> = {
  explicit: '用户明确',
  observed: '会话观察',
  inferred: '模型推断',
  legacy: '旧版迁移',
}
export const STATUS_LABEL: Record<ProjectMemoryStatus, string> = {
  active: '有效',
  archived: '已归档',
  superseded: '已替代',
  expired: '已过期',
  deleted: '已删除',
}

export function evidenceLabel(evidence: ProjectMemoryEvidence): string {
  if (evidence.type === 'file') {
    return `文件 ${evidence.path ?? ''}${evidence.line ? `:${evidence.line}` : ''}`.trim()
  }
  if (evidence.type === 'commit') return `提交 ${evidence.commit ?? ''}`.trim()
  if (evidence.type === 'test') return `测试 ${evidence.command ?? ''}`.trim()
  if (evidence.type === 'session') return '会话原话'
  return '手动记录'
}

export function evidenceBody(evidence: ProjectMemoryEvidence): string {
  return evidence.quote ?? evidence.excerpt ?? evidence.path ?? evidence.command ?? evidence.commit ?? ''
}

export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // 去掉 Electron IPC 包装，页面只展示主进程返回的真实原因。
  return text.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function dateText(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function sameProject(left: string | null | undefined, right: string | null | undefined): boolean {
  return (left ?? '').toLowerCase() === (right ?? '').toLowerCase()
}

export function projectLabel(root: string | null): string {
  if (!root) return '未打开项目'
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

export function readMemoryView(root: string | null): MemoryView {
  try {
    const raw = localStorage.getItem(MEMORY_VIEW_KEY)
    if (!raw) return 'list'
    const stored = JSON.parse(raw) as Record<string, unknown>
    return stored[(root ?? '').toLowerCase()] === 'graph' ? 'graph' : 'list'
  } catch {
    return 'list'
  }
}

export function writeMemoryView(root: string | null, view: MemoryView): void {
  try {
    const raw = localStorage.getItem(MEMORY_VIEW_KEY)
    const stored = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    stored[(root ?? '').toLowerCase()] = view
    localStorage.setItem(MEMORY_VIEW_KEY, JSON.stringify(stored))
  } catch {
    // 视图偏好只是显示状态，损坏时退回列表，不影响任何记忆数据。
  }
}

export function itemSearchText(item: ProjectMemoryItem): string {
  const evidence = item.evidence
    .map(entry => `${evidenceLabel(entry)} ${evidenceBody(entry)}`)
    .join(' ')
  return `${item.text} ${item.topic ?? ''} ${KIND_LABEL[item.kind]} ${PROVENANCE_LABEL[item.provenance]} ${evidence}`.toLowerCase()
}

export function candidateSearchText(candidate: ProjectMemoryCandidate): string {
  return `${candidate.text} ${candidate.topic ?? ''} ${candidate.reason} ${KIND_LABEL[candidate.kind]}`.toLowerCase()
}
