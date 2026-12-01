import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import type { WorkbenchSessionSummary } from '../../../shared/session-center'
import { formatSessionTime, type SessionGroup } from '../lib/session-center-model'

interface Props {
  groups: SessionGroup[]
  showGroupHeaders: boolean
  archived: Record<string, boolean>
  activeSessionId: string | null
  openingId: string | null
  page: number
  pageCount: number
  total: number
  onOpen: (session: WorkbenchSessionSummary) => void
  onToggleArchive: (id: string) => void
  onPage: (page: number) => void
}

export function SessionList({
  groups,
  showGroupHeaders,
  archived,
  activeSessionId,
  openingId,
  page,
  pageCount,
  total,
  onOpen,
  onToggleArchive,
  onPage,
}: Props): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [page])

  return (
    <div className="session-list-wrap">
      <div className="session-center-list" ref={listRef}>
        {groups.map((group) => (
          <section key={group.key || '__none__'} className="session-group">
            {showGroupHeaders ? (
              <div className="session-group-title">
                <span className="session-group-name">{group.label}</span>
                <span className="session-group-count">
                  {group.total ?? group.sessions.length}
                </span>
                <span className="session-group-path">{group.path}</span>
              </div>
            ) : null}
            {group.sessions.map((session) => {
              const isArchived = Boolean(archived[session.id])
              return (
                <div key={session.id} className={`session-row${isArchived ? ' is-archived' : ''}`}>
                  <button
                    type="button"
                    className="session-row-main"
                    onClick={() => onOpen(session)}
                    disabled={openingId !== null}
                  >
                    <span className="session-row-title">
                      {session.title}
                      {session.id === activeSessionId ? <em>当前</em> : null}
                      {isArchived ? <em>已归档</em> : null}
                    </span>
                    <span className="session-row-meta">
                      {session.cwd || session.projectName}
                      <time>{formatSessionTime(session.updatedAt)}</time>
                    </span>
                    <span className="session-row-summary">{session.summary || '暂无消息摘要'}</span>
                  </button>
                  <button
                    type="button"
                    className="session-row-archive"
                    onClick={() => onToggleArchive(session.id)}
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
      {pageCount > 1 ? (
        <footer className="session-center-pager">
          <span>
            第 {page + 1} / {pageCount} 页 · 共 {total} 个会话
          </span>
          <span className="dev-spacer" />
          <button type="button" onClick={() => onPage(Math.max(0, page - 1))} disabled={page === 0}>
            上一页
          </button>
          <button
            type="button"
            onClick={() => onPage(Math.min(pageCount - 1, page + 1))}
            disabled={page >= pageCount - 1}
          >
            下一页
          </button>
        </footer>
      ) : null}
    </div>
  )
}