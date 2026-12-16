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
  /** null 表示该工作台全部会话；开发工作台下表示所有项目。 */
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

function sameRoot(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

export function filterSessions(
  sessions: WorkbenchSessionSummary[],
  filter: SessionFilter,
): WorkbenchSessionSummary[] {
  const text = filter.query.trim().toLowerCase()
  return sessions
    .filter((session) => filter.showArchived || !filter.archived[session.id])
    .filter((session) => {
      if (!text) return true
      return [session.title, session.projectName, session.cwd, session.summary]
        .join(' ')
        .toLowerCase()
        .includes(text)
    })
}

export function groupSessionsByProject(
  sessions: WorkbenchSessionSummary[],
  currentRoot: string | null,
): SessionGroup[] {
  const map = new Map<string, SessionGroup>()
  for (const session of sessions) {
    const key = session.cwd || ''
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
  // 视频工作台与开发/设计共用项目会话（workbench 仍登记为 dev），
  // 不存在独立的 video 会话组；这里过滤掉，避免会话中心出现永远为空的分类。
  return WORKBENCHES.filter((workbench) => workbench.id !== 'video').map((workbench) => {
    const scoped = sessions.filter((session) => session.workbench === workbench.id)
    return {
      id: workbench.id,
      label: workbench.label,
      count: scoped.length,
      groups: workbench.id === 'dev' ? groupSessionsByProject(scoped, currentRoot) : [],
    }
  })
}

export function defaultSelection(activeWorkbench: WorkbenchId, devRoot: string | null): SessionSelection {
  // 视频工作台复用项目会话，会话中心打开时落在「开发」分类。
  const workbench: WorkbenchId = activeWorkbench === 'video' ? 'dev' : activeWorkbench
  return {
    workbench,
    cwd: workbench === 'dev' ? devRoot : null,
  }
}

export function selectionSessions(
  sessions: WorkbenchSessionSummary[],
  selection: SessionSelection,
): WorkbenchSessionSummary[] {
  return sessions.filter((session) => {
    if (session.workbench !== selection.workbench) return false
    if (selection.workbench !== 'dev' || selection.cwd === null) return true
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
  if (selection.workbench === 'dev' && selection.cwd === null) {
    return paginateByGroups(groupSessionsByProject(scoped, currentRoot), pageSize)
  }
  const label =
    selection.workbench === 'dev'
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