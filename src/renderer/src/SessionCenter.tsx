import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { WorkbenchSessionList, WorkbenchSessionSummary } from '../../shared/session-center'
import type { WorkbenchId } from '../../shared/workbench'
import { SessionList } from './components/SessionList'
import { SessionTree } from './components/SessionTree'
import { readArchivedSessions, writeArchivedSessions } from './lib/session-archive'
import {
  buildSessionPages,
  buildSessionTree,
  defaultSelection,
  filterSessions,
  selectionSessions,
  type SessionSelection,
} from './lib/session-center-model'

interface Props {
  activeWorkbench: WorkbenchId
  devRoot: string | null
  activeSessionId: string | null
  onClose: () => void
  onOpen: (session: WorkbenchSessionSummary) => Promise<void> | void
}

function projectNameOf(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? '项目'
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
  const [archived, setArchived] = useState<Record<string, boolean>>(readArchivedSessions)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [selection, setSelection] = useState<SessionSelection>(() =>
    defaultSelection(activeWorkbench, devRoot),
  )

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

  useEffect(() => {
    setSelection(defaultSelection(activeWorkbench, devRoot))
  }, [activeWorkbench, devRoot])

  const visible = useMemo(
    () => filterSessions(sessions, { query, archived, showArchived }),
    [archived, query, sessions, showArchived],
  )
  const tree = useMemo(() => buildSessionTree(visible, devRoot), [devRoot, visible])
  const selectedNode = tree.find((node) => node.id === selection.workbench)
  const selectedGroup = selectedNode?.groups.find((group) => group.key === selection.cwd)
  const selectedLabel =
    selection.cwd === null
      ? selectedNode?.label ?? selection.workbench
      : selection.cwd === ''
        ? '未关联项目'
        : selectedGroup?.label ?? projectNameOf(selection.cwd)
  const selectedPath =
    selection.workbench === 'dev'
      ? selection.cwd || '全部项目'
      : '全部会话'

  const pages = useMemo(
    () => buildSessionPages(visible, selection, devRoot),
    [devRoot, selection, visible],
  )
  const pageCount = pages.length
  const activePage = Math.min(page, pageCount - 1)
  const pageGroups = pages[activePage] ?? []
  const totalSessions = useMemo(
    () => selectionSessions(visible, selection).length,
    [selection, visible],
  )
  const lastSearchRef = useRef('')

  useEffect(() => {
    const text = query.trim()
    if (!text) {
      lastSearchRef.current = ''
      return
    }
    if (lastSearchRef.current === text) return
    lastSearchRef.current = text
    if (totalSessions > 0) return
    // 当前分类没有命中时，自动跳到第一个有结果的项目/工作台，避免搜索后右侧空着。
    const firstProject = tree.find((node) => node.id === 'dev')?.groups[0]
    if (firstProject) {
      setSelection({ workbench: 'dev', cwd: firstProject.key })
      return
    }
    const firstNode = tree.find((node) => node.count > 0)
    if (firstNode) setSelection({ workbench: firstNode.id, cwd: null })
  }, [query, totalSessions, tree])

  useEffect(() => {
    setPage(0)
  }, [query, selection.cwd, selection.workbench, showArchived])

  useEffect(() => {
    if (page > pageCount - 1) setPage(pageCount - 1)
  }, [page, pageCount])

  const archivedCount = useMemo(
    () => sessions.reduce((count, session) => count + (archived[session.id] ? 1 : 0), 0),
    [archived, sessions],
  )

  const toggleArchived = (id: string): void => {
    setArchived((current) => {
      const next = { ...current }
      if (next[id]) delete next[id]
      else next[id] = true
      writeArchivedSessions(next)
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
    <div
      className="session-center-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="session-center session-center-split"
        role="dialog"
        aria-modal="true"
        aria-label="会话"
      >
        <header className="session-center-head">
          <div>
            <strong>会话</strong>
            <span>按工作台和项目查看</span>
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
            placeholder="搜索标题 / 项目 / 路径"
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

        <div className="session-center-body">
          <SessionTree nodes={tree} selection={selection} onSelect={setSelection} />
          <div className="session-center-main">
            <div className="session-list-head">
              <div>
                <strong>{selectedLabel}</strong>
                <span>{selectedPath}</span>
              </div>
              <span className="session-list-total">{totalSessions} 个会话</span>
            </div>
            {error ? <div className="session-center-error">{error}</div> : null}
            {loading ? (
              <div className="session-center-empty session-center-loading">
                <span className="session-spinner" aria-hidden="true" />
                <span>正在读取会话…</span>
              </div>
            ) : totalSessions === 0 ? (
              <div className="session-center-empty">
                {query ? '这个分类下没有匹配的会话' : '这个分类下还没有会话'}
              </div>
            ) : (
              <SessionList
                groups={pageGroups}
                showGroupHeaders={selection.workbench === 'dev' && selection.cwd === null}
                archived={archived}
                activeSessionId={activeSessionId}
                openingId={openingId}
                page={activePage}
                pageCount={pageCount}
                total={totalSessions}
                onOpen={(session) => void open(session)}
                onToggleArchive={toggleArchived}
                onPage={setPage}
              />
            )}
          </div>
        </div>
      </section>
    </div>
  )
}