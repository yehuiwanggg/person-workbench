import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { WorkbenchSessionList, WorkbenchSessionSummary } from '../../../../shared/session-center'
import type { WorkbenchId } from '../../../../shared/workbench'
import { SessionList } from './SessionList'
import { SessionTree } from './SessionTree'
import { readArchivedSessions, writeArchivedSessions } from './session-archive'
import {
  buildSessionPages,
  buildSessionTree,
  defaultSelection,
  filterSessions,
  isArchivedSession,
  selectionSessions,
  sessionPathKey,
  type SessionSelection,
} from './session-center-model'

interface ProjectRef {
  root: string
  name: string
}

interface Props {
  activeWorkbench: WorkbenchId
  devRoot: string | null
  designRoot: string | null
  videoProjectRoot: string | null
  designProjects: ProjectRef[]
  videoProjects: Array<ProjectRef & { workspaceRoot: string }>
  videoWorkspaces: string[]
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
  designRoot,
  videoProjectRoot,
  designProjects,
  videoProjects,
  videoWorkspaces,
  activeSessionId,
  onClose,
  onOpen,
}: Props): ReactElement {
  const [sessions, setSessions] = useState<WorkbenchSessionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  // 旧版本只存在本机的隐藏标记；官方归档状态来自 DSH，两者都兼容展示。
  const [archived, setArchived] = useState<Record<string, boolean>>(readArchivedSessions)
  const [archiveAvailable, setArchiveAvailable] = useState(true)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [selection, setSelection] = useState<SessionSelection>(() =>
    defaultSelection(activeWorkbench, activeRootFor(activeWorkbench, { devRoot, designRoot, videoProjectRoot })),
  )

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const memoryPath = await window.personWorkbench.workbench.ensureWorkspace('memory').catch(() => '')
      const params = new URLSearchParams()
      if (memoryPath) params.set('memoryPath', memoryPath)
      const designRoots = designProjects.map((item) => item.root)
      const legacyDesign = `${memoryPath.replace(/[\\/]memory$/, '')}${memoryPath.includes('\\') ? '\\' : '/'}design`
      if (legacyDesign && !designRoots.some((root) => sessionPathKey(root) === sessionPathKey(legacyDesign))) {
        designRoots.push(legacyDesign)
      }
      if (designRoots.length) params.set('designRoots', JSON.stringify(designRoots))
      const videoRoots = [...new Set([
        ...videoProjects.map((item) => item.root),
        ...videoWorkspaces,
      ])]
      if (videoRoots.length) params.set('videoRoots', JSON.stringify(videoRoots))
      const devRoots = [devRoot].filter((root): root is string => Boolean(root))
      if (devRoots.length) params.set('devRoots', JSON.stringify(devRoots))
      const suffix = params.toString()
      const result = await window.personWorkbench.devWorkbench.request<WorkbenchSessionList>(
        `/sessions${suffix ? `?${suffix}` : ''}`,
        'GET',
      )
      if (!result || result.ok !== true) throw new Error(result?.error || '会话列表加载失败')
      setSessions(Array.isArray(result.sessions) ? result.sessions : [])
      setArchiveAvailable(result.archiveAvailable !== false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setLoading(false)
    }
  }, [designProjects, devRoot, videoProjects, videoWorkspaces])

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

  const activeRoot = activeRootFor(activeWorkbench, { devRoot, designRoot, videoProjectRoot })
  useEffect(() => {
    setSelection(defaultSelection(activeWorkbench, activeRoot))
  }, [activeWorkbench, activeRoot])

  // 官方归档与旧版本机隐藏统一成一张视图，供过滤与列表标记使用。
  const archivedView = useMemo(() => {
    const view = { ...archived }
    for (const session of sessions) {
      if (session.archived) view[session.id] = true
    }
    return view
  }, [archived, sessions])

  const visible = useMemo(
    () => filterSessions(sessions, { query, archived, showArchived }),
    [archived, query, sessions, showArchived],
  )
  const tree = useMemo(() => buildSessionTree(visible, activeRoot), [activeRoot, visible])
  const selectedNode = tree.find((node) => node.id === selection.workbench)
  const selectedGroup = selectedNode?.groups.find((group) => (
    selection.cwd !== null && sessionPathKey(group.key) === sessionPathKey(selection.cwd)
  ))
  const selectedLabel =
    selection.cwd === null
      ? selectedNode?.label ?? selection.workbench
      : selection.cwd === ''
        ? '未关联项目'
        : selectedGroup?.label ?? projectNameOf(selection.cwd)
  const selectedPath =
    selection.workbench !== 'memory'
      ? selection.cwd || '全部项目'
      : '全部会话'

  const pages = useMemo(
    () => buildSessionPages(visible, selection, activeRoot),
    [activeRoot, selection, visible],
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
    // 当前分类没有命中时，自动跳到第一个有结果的工作台/项目，避免搜索后右侧空着。
    const firstNode = tree.find((node) => node.count > 0)
    if (!firstNode) return
    const firstProject = firstNode.groups[0]
    setSelection(firstProject ? { workbench: firstNode.id, cwd: firstProject.path } : { workbench: firstNode.id, cwd: null })
  }, [query, totalSessions, tree])

  useEffect(() => {
    setPage(0)
  }, [query, selection.cwd, selection.workbench, showArchived])

  useEffect(() => {
    if (page > pageCount - 1) setPage(pageCount - 1)
  }, [page, pageCount])

  const archivedCount = useMemo(
    () => sessions.reduce((count, session) => count + (isArchivedSession(session, archived) ? 1 : 0), 0),
    [archived, sessions],
  )

  const toggleArchived = async (id: string): Promise<void> => {
    const session = sessions.find((item) => item.id === id)
    const next = !isArchivedSession(session ?? { archived: false } as WorkbenchSessionSummary, archived)
    if (!archiveAvailable || !session) {
      // 旧版 DSH 没有官方归档接口时退回本机隐藏偏好，保持兼容。
      setArchived((current) => {
        const updated = { ...current }
        if (updated[id]) delete updated[id]
        else updated[id] = true
        writeArchivedSessions(updated)
        return updated
      })
      return
    }
    setError(null)
    try {
      await window.personWorkbench.devWorkbench.request('/session/archive', 'POST', {
        sessionId: id,
        archived: next,
      })
      setSessions((current) => current.map((item) => (
        item.id === id ? { ...item, archived: next } : item
      )))
      if (!next && archived[id]) {
        setArchived((current) => {
          const updated = { ...current }
          delete updated[id]
          writeArchivedSessions(updated)
          return updated
        })
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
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
                showGroupHeaders={selection.workbench !== 'memory' && selection.cwd === null}
                archived={archivedView}
                activeSessionId={activeSessionId}
                openingId={openingId}
                page={activePage}
                pageCount={pageCount}
                total={totalSessions}
                onOpen={(session) => void open(session)}
                onToggleArchive={(id) => void toggleArchived(id)}
                onPage={setPage}
              />
            )}
          </div>
        </div>
      </section>
    </div>
  )
}

function activeRootFor(
  activeWorkbench: WorkbenchId,
  roots: { devRoot: string | null; designRoot: string | null; videoProjectRoot: string | null },
): string | null {
  if (activeWorkbench === 'design') return roots.designRoot
  if (activeWorkbench === 'video') return roots.videoProjectRoot
  if (activeWorkbench === 'memory') return null
  return roots.devRoot
}
