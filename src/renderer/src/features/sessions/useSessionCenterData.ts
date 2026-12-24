import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { WorkbenchId } from '../../../../shared/workbench'
import type {
  WorkbenchSessionList,
  WorkbenchSessionSummariesResult,
  WorkbenchSessionSummary,
  WorkbenchSessionTitlesResult,
} from '../../../../shared/session-center'
import {
  SESSION_PAGE_SIZE,
  activeRootFor,
  defaultSelection,
  selectionSessions,
  sortSessionsByUpdatedAt,
} from './session-center-model'

interface ProjectRef {
  root: string
  name: string
}

interface Options {
  activeWorkbench: WorkbenchId
  devRoot: string | null
  designRoot: string | null
  videoProjectRoot: string | null
  designProjects: ProjectRef[]
  videoProjects: Array<ProjectRef & { workspaceRoot: string }>
  videoWorkspaces: string[]
}

const TITLE_CHUNK_SIZE = 20

export interface SessionCenterData {
  sessions: WorkbenchSessionSummary[]
  setSessions: Dispatch<SetStateAction<WorkbenchSessionSummary[]>>
  loading: boolean
  titlesLoading: boolean
  error: string | null
  setError: Dispatch<SetStateAction<string | null>>
  archiveAvailable: boolean
  retry: () => void
  loadSummaries: (ids: string[]) => Promise<void>
}

/**
 * 会话中心数据加载：先拿轻量元数据快速出列表，再分批补标题、按页补摘要。
 * 标题/摘要在插件侧按冷会话缓存；这里只负责渐进填充与清理过期请求。
 */
export function useSessionCenterData(options: Options): SessionCenterData {
  const [sessions, setSessions] = useState<WorkbenchSessionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [titlesLoading, setTitlesLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [archiveAvailable, setArchiveAvailable] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const generationRef = useRef(0)
  const sessionsRef = useRef<WorkbenchSessionSummary[]>([])
  sessionsRef.current = sessions
  const summaryInFlightRef = useRef<Set<string>>(new Set())

  const retry = useCallback((): void => setReloadKey((key) => key + 1), [])
  const { activeWorkbench, devRoot, designRoot, videoProjectRoot, designProjects, videoProjects, videoWorkspaces } = options

  useEffect(() => {
    const generation = ++generationRef.current
    summaryInFlightRef.current.clear()
    let cancelled = false
    setSessions([])
    setLoading(true)
    setTitlesLoading(false)
    setError(null)
    void (async () => {
      try {
        const memoryPath = await window.personWorkbench.workbench.ensureWorkspace('memory').catch(() => '')
        const params = new URLSearchParams()
        if (memoryPath) params.set('memoryPath', memoryPath)
        const designRoots = designProjects.map((item) => item.root)
        const legacyDesign = `${memoryPath.replace(/[\\/]memory$/, '')}${memoryPath.includes('\\') ? '\\' : '/'}design`
        if (legacyDesign && !designRoots.some((root) => root.toLowerCase() === legacyDesign.toLowerCase())) {
          designRoots.push(legacyDesign)
        }
        if (designRoots.length) params.set('designRoots', JSON.stringify(designRoots))
        const videoRoots = [...new Set([
          ...videoProjects.map((item) => item.root),
          ...videoWorkspaces,
        ])]
        if (videoRoots.length) params.set('videoRoots', JSON.stringify(videoRoots))
        if (devRoot) params.set('devRoots', JSON.stringify([devRoot]))
        const suffix = params.toString()
        const result = await window.personWorkbench.devWorkbench.request<WorkbenchSessionList>(
          `/sessions/light${suffix ? `?${suffix}` : ''}`,
          'GET',
        )
        if (cancelled || generation !== generationRef.current) return
        if (!result || result.ok !== true) throw new Error(result?.error || '会话列表加载失败')
        const loaded = Array.isArray(result.sessions) ? result.sessions : []
        setSessions(loaded)
        setArchiveAvailable(result.archiveAvailable !== false)
        setLoading(false)

        const pendingIds = loaded.filter((item) => item.titlePending).map((item) => item.id)
        if (pendingIds.length === 0) return
        setTitlesLoading(true)

        // 当前选中工作台/项目的第一页优先补标题，避免刚打开时页面标题最缺。
        const currentOptions: Options = {
          activeWorkbench,
          devRoot,
          designRoot,
          videoProjectRoot,
          designProjects,
          videoProjects,
          videoWorkspaces,
        }
        const selection = defaultSelection(activeWorkbench, activeRootFor(activeWorkbench, currentOptions))
        const priority = selectionSessions(loaded, selection)
          .slice(0, SESSION_PAGE_SIZE)
          .map((item) => item.id)
          .filter((id) => pendingIds.includes(id))
        const prioritySet = new Set(priority)
        const ordered = [...priority, ...pendingIds.filter((id) => !prioritySet.has(id))]

        for (let index = 0; index < ordered.length; index += TITLE_CHUNK_SIZE) {
          if (cancelled || generation !== generationRef.current) return
          const chunk = ordered.slice(index, index + TITLE_CHUNK_SIZE)
          try {
            const response = await window.personWorkbench.devWorkbench.request<WorkbenchSessionTitlesResult>(
              '/sessions/titles',
              'POST',
              { ids: chunk },
            )
            if (cancelled || generation !== generationRef.current) return
            if (!response || response.ok !== true) throw new Error(response?.error || '读取会话标题失败')
            const updates = new Map((response.titles ?? []).map((item) => [item.id, item]))
            setSessions((current) => current.map((session) => {
              const update = updates.get(session.id)
              if (!update) return session
              return {
                ...session,
                title: update.title || '',
                titlePending: false,
                updatedAt: update.updatedAt > 0 ? update.updatedAt : session.updatedAt,
              }
            }))
          } catch {
            // 某批失败就停止补全，保留已加载的标题；下次打开再重试。
            if (!cancelled && generation === generationRef.current) setTitlesLoading(false)
            return
          }
        }
        if (cancelled || generation !== generationRef.current) return
        setTitlesLoading(false)
        setSessions((current) => sortSessionsByUpdatedAt(current))
      } catch (failure) {
        if (cancelled || generation !== generationRef.current) return
        setLoading(false)
        setTitlesLoading(false)
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [
    activeWorkbench,
    devRoot,
    designRoot,
    videoProjectRoot,
    designProjects,
    videoProjects,
    videoWorkspaces,
    reloadKey,
  ])

  const loadSummaries = useCallback(async (ids: string[]): Promise<void> => {
    const generation = generationRef.current
    const pending: string[] = []
    for (const id of new Set(ids)) {
      const session = sessionsRef.current.find((item) => item.id === id)
      if (!session || !session.summaryPending) continue
      if (summaryInFlightRef.current.has(id)) continue
      summaryInFlightRef.current.add(id)
      pending.push(id)
    }
    if (pending.length === 0) return
    const pendingSet = new Set(pending)
    try {
      const result = await window.personWorkbench.devWorkbench.request<WorkbenchSessionSummariesResult>(
        '/sessions/summaries',
        'POST',
        { ids: pending },
      )
      if (generation !== generationRef.current) return
      if (!result || result.ok !== true) throw new Error(result?.error || '读取会话摘要失败')
      const updates = new Map((result.summaries ?? []).map((item) => [item.id, item]))
      setSessions((current) => current.map((session) => {
        if (!pendingSet.has(session.id)) return session
        const update = updates.get(session.id)
        if (!update) return { ...session, summaryPending: false }
        return {
          ...session,
          summary: update.summary || '',
          summaryPending: false,
          updatedAt: update.updatedAt > session.updatedAt ? update.updatedAt : session.updatedAt,
        }
      }))
    } catch {
      if (generation === generationRef.current) {
        setSessions((current) => current.map((session) => (
          pendingSet.has(session.id) ? { ...session, summaryPending: false } : session
        )))
      }
    } finally {
      // 只有同一轮加载才清理；重新加载时 effect 已经清空了整个集合。
      if (generation === generationRef.current) {
        for (const id of pending) summaryInFlightRef.current.delete(id)
      }
    }
  }, [])

  return {
    sessions,
    setSessions,
    loading,
    titlesLoading,
    error,
    setError,
    archiveAvailable,
    retry,
    loadSummaries,
  }
}
