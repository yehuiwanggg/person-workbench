import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { WorkbenchSessionList, WorkbenchSessionSummary } from '../../shared/session-center'
import { WORKBENCHES, type WorkbenchId } from '../../shared/workbench'

const ARCHIVE_KEY = 'person-workbench.session-archive.v1'
const PAGE_SIZE = 10

function readArchived(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ARCHIVE_KEY) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, boolean> = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (value === true) result[id] = true
    }
    return result
  } catch {
    return {}
  }
}

function writeArchived(value: Record<string, boolean>): void {
  try {
    localStorage.setItem(ARCHIVE_KEY, JSON.stringify(value))
  } catch {
    // 归档只是本机列表偏好；写失败不影响打开会话。
  }
}

function formatTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

interface Props {
  activeWorkbench: WorkbenchId
  devRoot: string | null
  activeSessionId: string | null
  onClose: () => void
  onOpen: (session: WorkbenchSessionSummary) => Promise<void> | void
}

export function SessionCenter({
  activeWorkbench,
  devRoot,
  activeSessionId,
  onClose,
  onOpen,
}: Props): ReactElement {
  const [sessions, setSessions] = useState<WorkbenchSessionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [archived, setArchived] = useState<Record<string, boolean>>(readArchived)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const listRef = useRef<HTMLDivElement | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const [designPath, memoryPath] = await Promise.all([
        window.personWorkbench.workbench.ensureWorkspace('design').catch(() => ''),
        window.personWorkbench.workbench.ensureWorkspace('memory').catch(() => ''),
      ])
      const params = new URLSearchParams()
      if (designPath) params.set('designPath', designPath)
      if (memoryPath) params.set('memoryPath', memoryPath)
      const suffix = params.toString()
      const result = await window.personWorkbench.devWorkbench.request<WorkbenchSessionList>(
        `/sessions${suffix ? `?${suffix}` : ''}`,
        'GET',
      )
      if (!result || result.ok !== true) throw new Error(result?.error || '会话列表加载失败')
      setSessions(Array.isArray(result.sessions) ? result.sessions : [])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const label = WORKBENCHES.find((item) => item.id === activeWorkbench)?.label ?? activeWorkbench
  const visible = useMemo(() => {
    const text = query.trim().toLowerCase()
    return sessions
      .filter((session) => session.workbench === activeWorkbench)
      .filter((session) => showArchived || !archived[session.id])
      .filter((session) => {
        if (!text) return true
        return [session.title, session.projectName, session.cwd, session.summary]
          .join(' ')
          .toLowerCase()
          .includes(text)
      })
  }, [activeWorkbench, archived, query, sessions, showArchived])

  const groups = useMemo(() => {
    if (activeWorkbench !== 'dev') return [{ key: activeWorkbench, label, sessions: visible }]
    const map = new Map<string, { key: string; label: string; sessions: WorkbenchSessionSummary[] }>()
    for (const session of visible) {
      const key = session.cwd
      const group = map.get(key) ?? { key, label: session.projectName || session.cwd, sessions: [] }
      group.sessions.push(session)
      map.set(key, group)
    }
    return [...map.values()].sort((left, right) => {
      const leftCurrent = devRoot && left.key.toLowerCase() === devRoot.toLowerCase()
      const rightCurrent = devRoot && right.key.toLowerCase() === devRoot.toLowerCase()
      if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1
      return (right.sessions[0]?.updatedAt ?? 0) - (left.sessions[0]?.updatedAt ?? 0)
    })
  }, [activeWorkbench, devRoot, label, visible])

  // 按项目分组分页：同一项目不会被拆到两页；单个项目超过一页时独占一页。
  const pages = useMemo(() => {
    // 开发和设计/记忆不同：开发按项目整组翻页，设计/记忆没有项目分组，直接按条数切。
    if (activeWorkbench !== 'dev') {
      const chunks: Array<Array<{ key: string; label: string; sessions: WorkbenchSessionSummary[] }>> = []
      for (let index = 0; index < visible.length; index += PAGE_SIZE) {
        chunks.push([
          { key: activeWorkbench, label, sessions: visible.slice(index, index + PAGE_SIZE) },
        ])
      }
      return chunks.length > 0 ? chunks : [[]]
    }
    const result: Array<Array<(typeof groups)[number]>> = []
    let current: Array<(typeof groups)[number]> = []
    let count = 0
    for (const group of groups) {
      if (current.length > 0 && count + group.sessions.length > PAGE_SIZE) {
        result.push(current)
        current = []
        count = 0
      }
      current.push(group)
      count += group.sessions.length
    }
    if (current.length > 0) result.push(current)
    return result.length > 0 ? result : [[]]
  }, [activeWorkbench, groups, label, visible])
  const pageCount = pages.length
  const activePage = Math.min(page, pageCount - 1)
  const pageGroups = pages[activePage] ?? []
  const totalSessions = groups.reduce((sum, group) => sum + group.sessions.length, 0)

  useEffect(() => {
    setPage(0)
  }, [activeWorkbench, query, showArchived])

  useEffect(() => {
    if (page > pageCount - 1) setPage(pageCount - 1)
  }, [page, pageCount])

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [activePage])

  const archivedCount = useMemo(
    () => sessions.filter((session) => session.workbench === activeWorkbench && archived[session.id]).length,
    [activeWorkbench, archived, sessions],
  )

  const toggleArchived = (id: string): void => {
    setArchived((current) => {
      const next = { ...current }
      if (next[id]) delete next[id]
      else next[id] = true
      writeArchived(next)
      return next
    })
  }

  const open = async (session: WorkbenchSessionSummary): Promise<void> => {
    setOpeningId(session.id)
    setError(null)
    try {
      await onOpen(session)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setOpeningId(null)
    }
  }

  return (
    <div className="session-center-overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="session-center" role="dialog" aria-modal="true" aria-label="会话">
        <header className="session-center-head">
          <div>
            <strong>会话</strong>
            <span>{label}</span>
          </div>
          <div className="session-center-actions">
            <button type="button" className="session-center-close" onClick={onClose} title="关闭">
              ×
            </button>
          </div>
        </header>

        <div className="session-center-tools">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题 / 项目"
            aria-label="搜索会话"
          />
          <button
            type="button"
            className={`session-center-archived${showArchived ? ' is-on' : ''}`}
            onClick={() => setShowArchived((current) => !current)}
          >
            显示已归档{archivedCount ? ` ${archivedCount}` : ''}
          </button>
        </div>

        {error ? <div className="session-center-error">{error}</div> : null}
        {loading ? (
          <div className="session-center-empty">正在读取会话…</div>
        ) : visible.length === 0 ? (
          <div className="session-center-empty">{query ? '没有匹配的会话' : '还没有会话'}</div>
        ) : (
          <div className="session-center-list" ref={listRef}>
            {pageGroups.map((group) => (
              <section key={group.key} className="session-group">
                {activeWorkbench === 'dev' ? (
                  <div className="session-group-title">
                    <span className="session-group-name">{group.label}</span>
                    <span className="session-group-count">{group.sessions.length}</span>
                    <span className="session-group-path">{group.key}</span>
                  </div>
                ) : null}
                {group.sessions.map((session) => {
                  const isArchived = Boolean(archived[session.id])
                  return (
                    <div key={session.id} className={`session-row${isArchived ? ' is-archived' : ''}`}>
                      <button
                        type="button"
                        className="session-row-main"
                        onClick={() => void open(session)}
                        disabled={openingId !== null}
                      >
                        <span className="session-row-title">
                          {session.title}
                          {session.id === activeSessionId ? <em>当前</em> : null}
                          {isArchived ? <em>已归档</em> : null}
                        </span>
                        <span className="session-row-meta">
                          {activeWorkbench !== 'dev' ? session.projectName : session.cwd}
                          <time>{formatTime(session.updatedAt)}</time>
                        </span>
                        <span className="session-row-summary">{session.summary || '暂无消息摘要'}</span>
                      </button>
                      <button
                        type="button"
                        className="session-row-archive"
                        onClick={() => toggleArchived(session.id)}
                        title={isArchived ? '取消归档' : '归档会话'}
                      >
                        {isArchived ? '取消归档' : '归档'}
                      </button>
                    </div>
                  )
                })}
              </section>
            ))}
          </div>
        )}
        {pageCount > 1 ? (
          <footer className="session-center-pager">
            <span>
              第 {activePage + 1} / {pageCount} 页 · 共 {totalSessions} 个会话
            </span>
            <span className="dev-spacer" />
            <button
              type="button"
              onClick={() => setPage((current) => Math.max(0, current - 1))}
              disabled={activePage === 0}
            >
              上一页
            </button>
            <button
              type="button"
              onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
              disabled={activePage >= pageCount - 1}
            >
              下一页
            </button>
          </footer>
        ) : null}
      </section>
    </div>
  )
}