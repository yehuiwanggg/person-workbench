import type { WorkbenchSessionSummary } from '../../../../shared/session-center'
import { WORKBENCHES, type WorkbenchId } from '../../../../shared/workbench'

export const SESSION_PAGE_SIZE = 10

export interface SessionGroup {
  key: string
  label: string
  path: string
  /** 项目总会话数；分组被分页切开时仍显示总数。 */
  total?: number
  sessions: WorkbenchSessionSummary[]
}

export interface SessionWorkbenchNode {
  id: WorkbenchId
  label: string
  count: number
  groups: SessionGroup[]
}

export interface SessionSelection {
  workbench: WorkbenchId
  /** null 表示该工作台全部会话；其他工作台下表示所有项目。 */
  cwd: string | null
}

export interface SessionFilter {
  query: string
  archived: Record<string, boolean>
  showArchived: boolean
}

function basename(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

/** 与开发工作台一致的路径归一化：统一分隔符与大小写，Windows 等价路径只算一个项目。 */
export function sessionPathKey(value: string): string {
  return String(value || '').trim().replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase()
}

function sameRoot(left: string, right: string): boolean {
  const a = sessionPathKey(left)
  const b = sessionPathKey(right)
  return Boolean(a && b && a === b)
}

export function isArchivedSession(
  session: WorkbenchSessionSummary,
  archived: Record<string, boolean>,
): boolean {
  return session.archived === true || Boolean(archived[session.id])
}

export function filterSessions(
  sessions: WorkbenchSessionSummary[],
  filter: SessionFilter,
): WorkbenchSessionSummary[] {
  const text = filter.query.trim().toLowerCase()
  return sessions
    .filter((session) => filter.showArchived || !isArchivedSession(session, filter.archived))
    .filter((session) => {
      if (!text) return true
      // 摘要只按当前页懒加载，搜索只覆盖标题/项目/路径，避免搜到未加载页的摘要导致结果不全。
      return [session.title, session.projectName, session.cwd]
        .join(' ')
        .toLowerCase()
        .includes(text)
    })
}

/** 标题补全后按更新时间重排；缺更新时间时用创建时间兜底。 */
export function sortSessionsByUpdatedAt(
  sessions: WorkbenchSessionSummary[],
): WorkbenchSessionSummary[] {
  return [...sessions].sort(
    (left, right) => (right.updatedAt || right.createdAt || 0) - (left.updatedAt || left.createdAt || 0),
  )
}

export function groupSessionsByProject(
  sessions: WorkbenchSessionSummary[],
  currentRoot: string | null,
): SessionGroup[] {
  const map = new Map<string, SessionGroup>()
  for (const session of sessions) {
    const key = sessionPathKey(session.cwd) || ''
    const existing = map.get(key)
    if (existing) {
      existing.sessions.push(session)
      existing.total = (existing.total ?? 0) + 1
      continue
    }
    map.set(key, {
      key,
      label: session.projectName?.trim() || basename(session.cwd) || '未关联项目',
      path: session.cwd,
      total: 1,
      sessions: [session],
    })
  }
  return [...map.values()].sort((left, right) => {
    const leftCurrent = Boolean(currentRoot && left.key && sameRoot(left.key, currentRoot))
    const rightCurrent = Boolean(currentRoot && right.key && sameRoot(right.key, currentRoot))
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1
    const leftTime = left.sessions[0]?.updatedAt ?? 0
    const rightTime = right.sessions[0]?.updatedAt ?? 0
    if (leftTime !== rightTime) return rightTime - leftTime
    return left.label.localeCompare(right.label, 'zh-CN')
  })
}

export function buildSessionTree(
  sessions: WorkbenchSessionSummary[],
  currentRoot: string | null,
): SessionWorkbenchNode[] {
  // 每个工作台都是独立分类：视频、设计会话不再并入开发。
  return WORKBENCHES.map((workbench) => {
    const scoped = sessions.filter((session) => session.workbench === workbench.id)
    return {
      id: workbench.id,
      label: workbench.label,
      count: scoped.length,
      groups: workbench.id === 'memory' ? [] : groupSessionsByProject(scoped, currentRoot),
    }
  })
}

export function defaultSelection(activeWorkbench: WorkbenchId, currentRoot: string | null): SessionSelection {
  return {
    workbench: activeWorkbench,
    cwd: activeWorkbench === 'memory' ? null : currentRoot,
  }
}

/** 当前工作台对应的项目根目录，用于默认选中与消息队列优先加载。 */
export function activeRootFor(
  activeWorkbench: WorkbenchId,
  roots: { devRoot: string | null; designRoot: string | null; videoProjectRoot: string | null },
): string | null {
  if (activeWorkbench === 'design') return roots.designRoot
  if (activeWorkbench === 'video') return roots.videoProjectRoot
  if (activeWorkbench === 'memory') return null
  return roots.devRoot
}

export function selectionSessions(
  sessions: WorkbenchSessionSummary[],
  selection: SessionSelection,
): WorkbenchSessionSummary[] {
  return sessions.filter((session) => {
    if (session.workbench !== selection.workbench) return false
    if (selection.workbench === 'memory' || selection.cwd === null) return true
    if (selection.cwd === '') return !session.cwd
    return sameRoot(session.cwd, selection.cwd)
  })
}

// 先按项目分组，再平铺成会话序列按页切；组头在页内遇到新项目时重新出现。
// 这样单个大项目不会把整页撑成 40 行，跨页的组仍显示项目总会话数。
function paginateByGroups(groups: SessionGroup[], pageSize: number): SessionGroup[][] {
  const entries = groups.flatMap((group) =>
    group.sessions.map((session) => ({
      session,
      key: group.key,
      label: group.label,
      path: group.path,
      total: group.total ?? group.sessions.length,
    })),
  )
  const pages: SessionGroup[][] = []
  for (let index = 0; index < entries.length; index += pageSize) {
    const pageEntries = entries.slice(index, index + pageSize)
    const pageGroups: SessionGroup[] = []
    for (const entry of pageEntries) {
      const last = pageGroups[pageGroups.length - 1]
      if (last && last.key === entry.key) {
        last.sessions.push(entry.session)
        continue
      }
      pageGroups.push({
        key: entry.key,
        label: entry.label,
        path: entry.path,
        total: entry.total,
        sessions: [entry.session],
      })
    }
    pages.push(pageGroups)
  }
  return pages.length > 0 ? pages : [[]]
}

function paginateFlat(group: SessionGroup, pageSize: number): SessionGroup[][] {
  const pages: SessionGroup[][] = []
  for (let index = 0; index < group.sessions.length; index += pageSize) {
    pages.push([{ ...group, sessions: group.sessions.slice(index, index + pageSize) }])
  }
  return pages.length > 0 ? pages : [[]]
}

export function buildSessionPages(
  sessions: WorkbenchSessionSummary[],
  selection: SessionSelection,
  currentRoot: string | null,
  pageSize = SESSION_PAGE_SIZE,
): SessionGroup[][] {
  const scoped = selectionSessions(sessions, selection)
  if (selection.workbench !== 'memory' && selection.cwd === null) {
    return paginateByGroups(groupSessionsByProject(scoped, currentRoot), pageSize)
  }
  const label =
    selection.workbench !== 'memory'
      ? selection.cwd === ''
        ? '未关联项目'
        : scoped[0]?.projectName?.trim() || basename(selection.cwd ?? '') || '项目'
      : WORKBENCHES.find((item) => item.id === selection.workbench)?.label ?? selection.workbench
  return paginateFlat(
    {
      key: selection.cwd ?? selection.workbench,
      label,
      path: selection.cwd ?? '',
      sessions: scoped,
    },
    pageSize,
  )
}

export function formatSessionTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}
