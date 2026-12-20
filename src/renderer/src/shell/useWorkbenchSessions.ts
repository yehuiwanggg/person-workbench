import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { DevSessionCreateResponse } from '../../../shared/dev-workbench'
import { projectRootOfDesign } from '../../../shared/design'
import { videoProjectsDir, videoWorkspaceOf } from '../../../shared/video'
import type {
  OpenSessionResult,
  RootSwitchRequest,
  WorkbenchSessionSummary,
} from '../../../shared/session-center'
import {
  parseWorkbenchId,
  WORKBENCHES,
  type WorkbenchArea,
  type WorkbenchId,
} from '../../../shared/workbench'
import {
  clearDevSessionForRoot,
  devSessionForRoot,
  pruneDevSessionsUnder,
  setDevSessionForRoot,
} from '../features/dev-workbench/project-session'
import { pathKey as devSessionKey, samePath } from '../features/dev-workbench/project-path'
import {
  clearScopedSession,
  clearScopedSessionsUnder,
  ensureVideoWorkspace,
  forgetVideoProject as forgetVideoProjectState,
  linkDesignProject as linkDesignProjectState,
  readDesignState,
  readMemorySession,
  readVideoState,
  removeDesignProject,
  scopedSessionFor,
  selectVideoProject as selectVideoProjectState,
  setScopedSession,
  upsertDesignProject,
  workbenchOwnerOfSession,
  writeDesignState,
  writeMemorySession,
  writeVideoState,
  type DesignState,
  type ScopedWorkbench,
  type VideoState,
} from './workbench-projects'

const WORKBENCH_STORAGE_KEY = 'person-workbench.workbench.v1'

function readActiveWorkbench(): WorkbenchId {
  try {
    return parseWorkbenchId(localStorage.getItem(WORKBENCH_STORAGE_KEY))
  } catch {
    return parseWorkbenchId(null)
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function baseName(root: string): string {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

interface Options {
  url: string | null
  port: number | null
  sendOpenSession: (sessionId: string) => Promise<OpenSessionResult>
  setShellNotice: Dispatch<SetStateAction<string | null>>
}

export function useWorkbenchSessions({ url, port, sendOpenSession, setShellNotice }: Options) {
  const [activeWorkbench, setActiveWorkbench] = useState<WorkbenchId>(readActiveWorkbench)
  const [devRoot, setDevRoot] = useState<string | null>(null)
  const [devSessionId, setDevSessionId] = useState<string | null>(null)
  const [designState, setDesignState] = useState<DesignState>(readDesignState)
  const [videoState, setVideoState] = useState<VideoState>(readVideoState)
  const [designSessionId, setDesignSessionId] = useState<string | null>(() => (
    designState.active ? scopedSessionFor('design', designState.active) : null
  ))
  const [videoSessionId, setVideoSessionId] = useState<string | null>(() => (
    videoState.activeProject ? scopedSessionFor('video', videoState.activeProject) : null
  ))
  const [memorySessionId, setMemorySessionId] = useState<string | null>(readMemorySession)
  // 设计服务器文件变化只推进这个序号，由 DesignPane 重新拉状态并刷新 iframe。
  const [designChangeSeq, setDesignChangeSeq] = useState(0)
  const [workbenchSwitching, setWorkbenchSwitching] = useState(false)
  const [sessionCenterOpen, setSessionCenterOpen] = useState(false)
  const [creatingSession, setCreatingSession] = useState(false)
  const [rootRequest, setRootRequest] = useState<RootSwitchRequest | null>(null)
  const [taskDots, setTaskDots] = useState<Partial<Record<WorkbenchId, boolean>>>({})
  const rootRequestSeqRef = useRef(0)
  // 跨项目点开开发会话时，root 切换要等用户确认未保存文件；确认前不能先切 tab 或写映射。
  const pendingDevHistoryRef = useRef<{ path: string; sessionId: string } | null>(null)
  const activeWorkbenchRef = useRef(activeWorkbench)
  const devSessionIdRef = useRef<string | null>(devSessionId)
  const devRootRef = useRef<string | null>(devRoot)
  const designStateRef = useRef(designState)
  designStateRef.current = designState
  const videoStateRef = useRef(videoState)
  videoStateRef.current = videoState
  const designRootRef = useRef<string | null>(designState.active)
  const videoProjectRootRef = useRef<string | null>(videoState.activeProject)
  const memorySessionRef = useRef<string | null>(memorySessionId)
  const designSessionIdRef = useRef<string | null>(designSessionId)
  const videoSessionIdRef = useRef<string | null>(videoSessionId)
  const pendingSessionsRef = useRef(new Map<string, Promise<string | null>>())
  const workbenchSeqRef = useRef(0)
  const workbenchRestoredRef = useRef(false)
  const lastWorkbenchRef = useRef<WorkbenchId>(activeWorkbench)
  const confirmedDesignRootRef = useRef<string | null>(null)
  const confirmedVideoRootRef = useRef<string | null>(null)
  const designRoot = designState.active
  const videoProjectRoot = videoState.activeProject
  const videoWorkspaces = videoState.workspaces
  const designProjects = designState.projects
  const videoProjects = videoState.projects
  const currentDesignProject = designState.projects.find(item => devSessionKey(item.root) === devSessionKey(designRoot ?? '')) ?? null
  const currentVideoProject = videoState.projects.find(item => devSessionKey(item.root) === devSessionKey(videoProjectRoot ?? '')) ?? null

  const persistDesignState = useCallback((next: DesignState): DesignState => {
    designStateRef.current = next
    writeDesignState(next)
    setDesignState(next)
    return next
  }, [])

  const persistVideoState = useCallback((next: VideoState): VideoState => {
    videoStateRef.current = next
    writeVideoState(next)
    setVideoState(next)
    return next
  }, [])

  const reportOpenResult = useCallback((result: OpenSessionResult, seq: number): boolean => {
    if (seq !== workbenchSeqRef.current) return false
    setWorkbenchSwitching(false)
    if (result === 'failed') {
      setShellNotice('右侧聊天未能切换到目标会话，请重试')
      return false
    }
    return true
  }, [setShellNotice])

  /**
   * 按工作台作用域创建/恢复会话。只返回会话 ID，不改任何前台状态，
   * 调用方拿到结果后再核对请求序号，决定是否采用。
   */
  const ensureScopedSession = useCallback(async (
    workbench: ScopedWorkbench,
    root: string,
  ): Promise<string | null> => {
    if (!root) return null
    const mapped = scopedSessionFor(workbench, root)
    if (mapped) return mapped
    // 旧版设计与开发共享项目会话：保留已有开发聊天，不强行新建空会话。
    if (workbench === 'design' && /(^|\\)design$/.test(devSessionKey(root))) {
      const parent = projectRootOfDesign(root)
      const shared = parent ? devSessionForRoot(parent) : null
      if (shared) {
        setScopedSession('design', root, shared)
        return shared
      }
    }
    const key = `${workbench}\u0000${devSessionKey(root)}`
    const pending = pendingSessionsRef.current.get(key)
    if (pending) return pending
    const promise = (async () => {
      try {
        const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
          '/session',
          'POST',
          { path: root },
        )
        if (!created?.sessionId) return null
        setScopedSession(workbench, root, created.sessionId)
        return created.sessionId
      } catch {
        return null
      } finally {
        pendingSessionsRef.current.delete(key)
      }
    })()
    pendingSessionsRef.current.set(key, promise)
    return promise
  }, [])

  const ensureMemorySession = useCallback(async (): Promise<string | null> => {
    const existing = memorySessionRef.current
    if (existing) return existing
    const key = 'memory\u0000__memory__'
    const pending = pendingSessionsRef.current.get(key)
    if (pending) return pending
    const promise = (async () => {
      try {
        const path = await window.personWorkbench.workbench.ensureWorkspace('memory')
        const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
          '/session',
          'POST',
          { path },
        )
        if (!created?.sessionId) return null
        writeMemorySession(created.sessionId)
        memorySessionRef.current = created.sessionId
        return created.sessionId
      } catch {
        return null
      } finally {
        pendingSessionsRef.current.delete(key)
      }
    })()
    pendingSessionsRef.current.set(key, promise)
    return promise
  }, [])

  const recordActivity = useCallback((
    workbenchId: WorkbenchArea,
    title: string,
    detail?: string,
    capabilityId?: string,
  ): void => {
    void window.personWorkbench.memory.record({
      workbenchId,
      title,
      ...(detail ? { detail } : {}),
      ...(capabilityId ? { capabilityId } : {}),
    }).catch(() => {
      // 记忆是辅助能力，记录失败不能阻断工作台操作。
    })
  }, [])

  const clearPendingDevHistory = useCallback((): void => {
    pendingDevHistoryRef.current = null
  }, [])

  const openConfirmed = useCallback((sessionId: string, seq: number): void => {
    void sendOpenSession(sessionId).then((result) => {
      reportOpenResult(result, seq)
    })
  }, [reportOpenResult, sendOpenSession])

  /**
   * 视频页切换片子时由页面回调进来：记住选中的片子，并只切视频自己的会话。
   * 不修改开发项目或开发会话。
   */
  const selectVideoProject = useCallback((projectRoot: string, workspaceRoot: string, name: string): void => {
    if (!projectRoot) return
    const nextState = selectVideoProjectState(videoStateRef.current, {
      root: projectRoot,
      workspaceRoot: workspaceRoot || projectRoot,
      name: name || baseName(projectRoot),
    })
    persistVideoState(nextState)
    const key = nextState.activeProject
    if (!key) return
    videoProjectRootRef.current = key
    if (activeWorkbenchRef.current !== 'video') return
    if (confirmedVideoRootRef.current === key && videoSessionIdRef.current) return
    const seq = ++workbenchSeqRef.current
    setWorkbenchSwitching(true)
    void ensureScopedSession('video', key).then((sessionId) => {
      if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'video') return
      if (videoProjectRootRef.current !== key) return
      if (!sessionId) {
        setWorkbenchSwitching(false)
        setShellNotice('打开视频会话失败')
        return
      }
      setVideoSessionId(sessionId)
      videoSessionIdRef.current = sessionId
      confirmedVideoRootRef.current = key
      openConfirmed(sessionId, seq)
    })
  }, [ensureScopedSession, openConfirmed, persistVideoState, setShellNotice])

  const forgetVideoProject = useCallback((projectRoot: string): void => {
    if (!projectRoot) return
    clearDevSessionForRoot(projectRoot)
    clearScopedSession('video', projectRoot)
    persistVideoState(forgetVideoProjectState(videoStateRef.current, projectRoot))
    if (samePath(videoProjectRootRef.current, projectRoot)) {
      videoProjectRootRef.current = videoStateRef.current.activeProject
      confirmedVideoRootRef.current = null
      videoSessionIdRef.current = null
      setVideoSessionId(null)
    }
  }, [persistVideoState])

  const ensureVideoWorkspaceRoot = useCallback(async (): Promise<string | null> => {
    try {
      const root = await window.personWorkbench.workbench.ensureWorkspace('video')
      if (!root) return null
      const next = ensureVideoWorkspace(videoStateRef.current, root)
      if (next !== videoStateRef.current) persistVideoState(next)
      return root
    } catch {
      return null
    }
  }, [persistVideoState])

  const addVideoWorkspace = useCallback(async (): Promise<string | null> => {
    try {
      const picked = await window.personWorkbench.devWorkbench.pickFolder()
      if (!picked) return null
      persistVideoState(ensureVideoWorkspace(videoStateRef.current, picked))
      return picked
    } catch (error) {
      setShellNotice(errorText(error))
      return null
    }
  }, [persistVideoState, setShellNotice])

  const selectDesignProject = useCallback((root: string, options: { name?: string; linkedDevRoot?: string | null } = {}): void => {
    if (!root) return
    const nextState = upsertDesignProject(designStateRef.current, {
      root,
      name: options.name ?? baseName(root),
      ...(options.linkedDevRoot !== undefined ? { linkedDevRoot: options.linkedDevRoot } : {}),
    })
    persistDesignState(nextState)
    const key = nextState.active
    if (!key) return
    designRootRef.current = key
    confirmedDesignRootRef.current = null
    if (activeWorkbenchRef.current !== 'design') return
    const seq = ++workbenchSeqRef.current
    setWorkbenchSwitching(true)
    setDesignSessionId(scopedSessionFor('design', key))
    void ensureScopedSession('design', key).then((sessionId) => {
      if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'design') return
      if (designRootRef.current !== key) return
      if (!sessionId) {
        setWorkbenchSwitching(false)
        setShellNotice('打开设计会话失败')
        return
      }
      setDesignSessionId(sessionId)
      designSessionIdRef.current = sessionId
      confirmedDesignRootRef.current = key
      openConfirmed(sessionId, seq)
    })
  }, [ensureScopedSession, openConfirmed, persistDesignState, setShellNotice])

  const createDesignProject = useCallback(async (name: string, linkedDevRoot: string | null = null): Promise<string | null> => {
    try {
      const root = await window.personWorkbench.workbench.createDesignProject(name)
      if (!root) return null
      if (linkedDevRoot) {
        await window.personWorkbench.workbench.writeDesignLink({ designRoot: root, devRoot: linkedDevRoot, devName: baseName(linkedDevRoot) })
      }
      selectDesignProject(root, { name: name.trim() || baseName(root), linkedDevRoot })
      return root
    } catch (error) {
      setShellNotice(errorText(error))
      return null
    }
  }, [selectDesignProject, setShellNotice])

  const openDesignFolder = useCallback(async (): Promise<string | null> => {
    try {
      const picked = await window.personWorkbench.devWorkbench.pickFolder()
      if (!picked) return null
      const root = await window.personWorkbench.workbench.resolveDesignRoot(picked)
      if (!root) return null
      const linkedDevRoot = /(^|\\)design$/i.test(root) ? projectRootOfDesign(root) : null
      selectDesignProject(root, { name: baseName(root) === 'design' ? `${baseName(projectRootOfDesign(root))} · 设计` : baseName(root), linkedDevRoot })
      return root
    } catch (error) {
      setShellNotice(errorText(error))
      return null
    }
  }, [selectDesignProject, setShellNotice])

  const linkDesignProject = useCallback(async (root: string, devRootToLink: string | null): Promise<void> => {
    try {
      await window.personWorkbench.workbench.writeDesignLink({
        designRoot: root,
        devRoot: devRootToLink,
        devName: devRootToLink ? baseName(devRootToLink) : null,
      })
      persistDesignState(linkDesignProjectState(designStateRef.current, root, devRootToLink))
    } catch (error) {
      setShellNotice(errorText(error))
    }
  }, [persistDesignState, setShellNotice])

  const removeDesignProjectFromList = useCallback((root: string): void => {
    const next = removeDesignProject(designStateRef.current, root)
    persistDesignState(next)
    clearScopedSession('design', root)
    if (samePath(designRootRef.current, root)) {
      designRootRef.current = next.active
      confirmedDesignRootRef.current = null
      setDesignSessionId(next.active ? scopedSessionFor('design', next.active) : null)
    }
  }, [persistDesignState])

  useEffect(() => { designSessionIdRef.current = designSessionId }, [designSessionId])
  useEffect(() => { videoSessionIdRef.current = videoSessionId }, [videoSessionId])

  const switchWorkbench = useCallback((id: WorkbenchId): void => {
    // 用户手动切 tab 就放弃等待中的跨项目会话激活，避免稍后又把界面抢回开发页。
    clearPendingDevHistory()
    activeWorkbenchRef.current = id
    setActiveWorkbench(id)
    setShellNotice(null)
    const seq = ++workbenchSeqRef.current
    if (id === 'dev') {
      setWorkbenchSwitching(false)
      const sessionId = devRootRef.current ? devSessionForRoot(devRootRef.current) : devSessionIdRef.current
      if (sessionId) openConfirmed(sessionId, seq)
      return
    }
    if (id === 'design') {
      const root = designRootRef.current
      if (!root) {
        setWorkbenchSwitching(false)
        return
      }
      setWorkbenchSwitching(true)
      void ensureScopedSession('design', root).then((sessionId) => {
        if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'design') return
        if (!sessionId) {
          setWorkbenchSwitching(false)
          setShellNotice('打开设计会话失败')
          return
        }
        setDesignSessionId(sessionId)
        designSessionIdRef.current = sessionId
        confirmedDesignRootRef.current = root
        openConfirmed(sessionId, seq)
      })
      return
    }
    if (id === 'video') {
      const root = videoProjectRootRef.current
      if (!root) {
        setWorkbenchSwitching(false)
        return
      }
      setWorkbenchSwitching(true)
      void ensureScopedSession('video', root).then((sessionId) => {
        if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'video') return
        if (!sessionId) {
          setWorkbenchSwitching(false)
          setShellNotice('打开视频会话失败')
          return
        }
        setVideoSessionId(sessionId)
        videoSessionIdRef.current = sessionId
        confirmedVideoRootRef.current = root
        openConfirmed(sessionId, seq)
      })
      return
    }
    setWorkbenchSwitching(true)
    void ensureMemorySession().then((sessionId) => {
      if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'memory') return
      if (!sessionId) {
        setWorkbenchSwitching(false)
        setShellNotice('打开记忆会话失败')
        return
      }
      setMemorySessionId(sessionId)
      memorySessionRef.current = sessionId
      openConfirmed(sessionId, seq)
    })
  }, [clearPendingDevHistory, ensureMemorySession, ensureScopedSession, openConfirmed, setShellNotice])

  // 刷新后可能停在记忆/设计/视频 tab：DSH 自己会恢复上次会话，但不保证就是该 tab 的会话，
  // 所以页面可用后按当前 tab 再打开一次缓存的会话；开发 tab 交给 DevWorkbenchPane 处理。
  useEffect(() => {
    if (!url || workbenchRestoredRef.current) return
    workbenchRestoredRef.current = true
    if (activeWorkbench !== 'dev') switchWorkbench(activeWorkbench)
  }, [activeWorkbench, switchWorkbench, url])

  // 进入视频页时确保存在视频工作台自己的独立工作区（userData/videos），不依赖开发项目。
  useEffect(() => {
    if (activeWorkbench !== 'video') return
    void ensureVideoWorkspaceRoot()
  }, [activeWorkbench, ensureVideoWorkspaceRoot])

  const handleDevRootChange = useCallback((root: string | null): void => {
    // 只更新开发工作台自己的项目与会话；不修改设计、视频的选择和会话。
    setDevRoot(root)
    devRootRef.current = root
    const mapped = root ? devSessionForRoot(root) : null
    setDevSessionId(mapped)
    devSessionIdRef.current = mapped
    if (!root) {
      clearPendingDevHistory()
    }
    // 对账旧版挂在开发项目下的多片视频映射：项目已不存在的旧记录不再占用会话。
    if (root) {
      const legacyWorkspace = videoWorkspaceOf(root)
      if (legacyWorkspace) {
        void window.personWorkbench.video.listProjects({ workspaceRoot: legacyWorkspace })
          .then((projects) => {
            pruneDevSessionsUnder(videoProjectsDir(legacyWorkspace), projects.map((project) => project.root))
            clearScopedSessionsUnder('video', videoProjectsDir(legacyWorkspace), projects.map((project) => project.root))
          })
          .catch(() => {
            // 旧视频工作区可能还没建；对账失败不影响开发页。
          })
      }
    }
    // 会话中心跨项目打开开发会话时，root 真正切成功后才写映射并激活开发 tab。
    // 取消切换时不会走到这里，原映射、原 tab、原聊天都保持不变。
    const pending = pendingDevHistoryRef.current
    if (pending && root && devSessionKey(root) === devSessionKey(pending.path)) {
      clearPendingDevHistory()
      setDevSessionForRoot(root, pending.sessionId)
      setDevSessionId(pending.sessionId)
      devSessionIdRef.current = pending.sessionId
      workbenchSeqRef.current += 1
      activeWorkbenchRef.current = 'dev'
      setWorkbenchSwitching(false)
      setActiveWorkbench('dev')
      void sendOpenSession(pending.sessionId).then((result) => {
        if (result === 'failed') setShellNotice('右侧聊天未能切换到目标会话，请重试')
      })
    } else if (pending) {
      clearPendingDevHistory()
    }
    if (!root) return
    if (activeWorkbenchRef.current === 'dev') {
      const name = baseName(root)
      recordActivity('dev', `打开工作区 ${name}`, root, 'dev.workspace')
    }
  }, [clearPendingDevHistory, recordActivity, sendOpenSession, setShellNotice])

  // 同步当前项目到主进程记忆（保留原开发项目同步），并登记设计/视频等独立项目根，
  // 让自动提炼按真实会话 cwd 找到各自项目，而不是借用最近开发项目。
  useEffect(() => {
    if (!port) return
    void window.personWorkbench.memory.syncProject(devRoot ?? '').catch(() => undefined)
  }, [devRoot, port])

  useEffect(() => {
    if (!port) return
    const roots = [
      ...designProjects.map(item => item.root),
      ...videoProjects.map(item => item.root),
      ...videoWorkspaces,
    ].filter(Boolean)
    void window.personWorkbench.memory.registerProjectRoots(roots).catch(() => undefined)
  }, [designProjects, videoProjects, videoWorkspaces, port])

  // 把各工作台的项目登记推给插件：系统提示、design_open、video_open 都以真实会话 cwd
  // 和这份登记解析工作对象，不再假设所有目录都属于最近打开的开发项目。
  useEffect(() => {
    if (!port) return
    const payload = {
      dev: devRoot ? [{ root: devRoot, name: baseName(devRoot) }] : [],
      design: designProjects.map(item => ({ root: item.root, name: item.name, linkedDevRoot: item.linkedDevRoot })),
      video: videoProjects.map(item => ({ root: item.root, name: item.name, workspaceRoot: item.workspaceRoot })),
      videoWorkspaces,
    }
    void window.personWorkbench.devWorkbench.request('/workbench/registry', 'POST', payload).catch(() => undefined)
  }, [devRoot, designProjects, videoProjects, videoWorkspaces, port])

  const handleDevSession = useCallback((sessionId: string): void => {
    if (activeWorkbenchRef.current !== 'dev') return
    const root = devRootRef.current
    if (root) setDevSessionForRoot(root, sessionId)
    setDevSessionId(sessionId)
    devSessionIdRef.current = sessionId
    const seq = ++workbenchSeqRef.current
    openConfirmed(sessionId, seq)
  }, [openConfirmed])

  const openHistorySession = useCallback(async (session: WorkbenchSessionSummary): Promise<void> => {
    setSessionCenterOpen(false)
    clearPendingDevHistory()
    // 用户明确选了会话，先前还没完成的工作台切换不应再回来抢右侧聊天。
    const seq = ++workbenchSeqRef.current
    if (session.workbench === 'dev') {
      if (devRootRef.current && devSessionKey(devRootRef.current) === devSessionKey(session.cwd)) {
        setDevSessionForRoot(session.cwd, session.id)
        setDevSessionId(session.id)
        devSessionIdRef.current = session.id
        activeWorkbenchRef.current = 'dev'
        setActiveWorkbench('dev')
        setWorkbenchSwitching(false)
        openConfirmed(session.id, seq)
        return
      }
      // 跨项目：先请求切 root，等 root 真正切成功后再写映射、激活开发 tab 和打开会话。
      // 用户取消未保存文件确认时，映射、tab、聊天全部保持原样。
      pendingDevHistoryRef.current = { path: session.cwd, sessionId: session.id }
      setRootRequest({ path: session.cwd, seq: ++rootRequestSeqRef.current })
      return
    }
    if (session.workbench === 'design') {
      const root = session.cwd
      const next = upsertDesignProject(designStateRef.current, {
        root,
        name: session.projectName || baseName(root),
      })
      persistDesignState(next)
      setScopedSession('design', root, session.id)
      designRootRef.current = root
      confirmedDesignRootRef.current = root
      setDesignSessionId(session.id)
      designSessionIdRef.current = session.id
      activeWorkbenchRef.current = 'design'
      setWorkbenchSwitching(false)
      setActiveWorkbench('design')
      openConfirmed(session.id, seq)
      return
    }
    if (session.workbench === 'video') {
      const root = session.cwd
      const match = root.match(/^(.*[\\/]video)[\\/]projects[\\/][^\\/]+$/i)
      const workspaceRoot = match ? match[1] : root
      const next = selectVideoProjectState(videoStateRef.current, {
        root,
        workspaceRoot,
        name: session.projectName || baseName(root),
      })
      persistVideoState(next)
      setScopedSession('video', root, session.id)
      videoProjectRootRef.current = root
      confirmedVideoRootRef.current = root
      setVideoSessionId(session.id)
      videoSessionIdRef.current = session.id
      activeWorkbenchRef.current = 'video'
      setWorkbenchSwitching(false)
      setActiveWorkbench('video')
      openConfirmed(session.id, seq)
      return
    }
    writeMemorySession(session.id)
    memorySessionRef.current = session.id
    setMemorySessionId(session.id)
    activeWorkbenchRef.current = 'memory'
    setWorkbenchSwitching(false)
    setActiveWorkbench('memory')
    openConfirmed(session.id, seq)
  }, [clearPendingDevHistory, openConfirmed, persistDesignState, persistVideoState])

  useEffect(() => {
    activeWorkbenchRef.current = activeWorkbench
    // 切到某个工作台就表示用户看到了它，完成绿点立即消失。
    setTaskDots((current) => current[activeWorkbench] ? { ...current, [activeWorkbench]: false } : current)
  }, [activeWorkbench])

  useEffect(() => {
    devSessionIdRef.current = devSessionId
  }, [devSessionId])

  useEffect(() => {
    devRootRef.current = devRoot
  }, [devRoot])

  useEffect(() => {
    return window.personWorkbench.task.onTurnEnd(({ sessionId }) => {
      // 按会话真实归属点亮后台工作台；不再用「当前可见 tab」猜归属。
      let owner: WorkbenchId | null = workbenchOwnerOfSession(sessionId)
      if (!owner) {
        if (sessionId === devSessionIdRef.current) owner = 'dev'
        else if (sessionId === designSessionIdRef.current) owner = 'design'
        else if (sessionId === videoSessionIdRef.current) owner = 'video'
        else if (sessionId === memorySessionRef.current) owner = 'memory'
      }
      // 只点亮后台工作台；当前可见的工作台结束时不打扰。
      if (!owner || owner === activeWorkbenchRef.current) return
      setTaskDots((current) => current[owner] ? current : { ...current, [owner]: true })
    })
  }, [])

  // 插件在用户提到设计 / 模型调 design_open / 设计文件变化时广播 type=design；
  // 设计工作台独立打开自己的设计项目，不切换开发项目。
  useEffect(() => {
    return window.personWorkbench.design.onSignal((signal) => {
      if (!signal || signal.type !== 'design' || !signal.root) return
      if (signal.action === 'open') {
        const root = signal.root
        const existing = designStateRef.current.projects.find(item => devSessionKey(item.root) === devSessionKey(root))
        if (!existing) {
          const legacyDev = /(^|\\)design$/i.test(root) ? projectRootOfDesign(root) : null
          persistDesignState(upsertDesignProject(designStateRef.current, {
            root,
            name: baseName(root) === 'design' && legacyDev ? `${baseName(legacyDev)} · 设计` : baseName(root),
            linkedDevRoot: legacyDev,
          }))
        } else {
          persistDesignState(upsertDesignProject(designStateRef.current, { root }))
        }
        designRootRef.current = root
        confirmedDesignRootRef.current = null
        const seq = ++workbenchSeqRef.current
        clearPendingDevHistory()
        activeWorkbenchRef.current = 'design'
        setActiveWorkbench('design')
        setWorkbenchSwitching(true)
        setDesignChangeSeq((value) => value + 1)
        setDesignSessionId(scopedSessionFor('design', root))
        void ensureScopedSession('design', root).then((sessionId) => {
          if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'design') return
          if (!sessionId) {
            setWorkbenchSwitching(false)
            setShellNotice('打开设计会话失败')
            return
          }
          setDesignSessionId(sessionId)
          designSessionIdRef.current = sessionId
          confirmedDesignRootRef.current = root
          openConfirmed(sessionId, seq)
        })
        recordActivity('design', '打开设计工作台', root, 'design.canvas')
        return
      }
      if (signal.action === 'change') {
        setDesignChangeSeq((value) => value + 1)
      }
    })
  }, [clearPendingDevHistory, ensureScopedSession, openConfirmed, persistDesignState, recordActivity, setShellNotice])

  // 模型调 video_open 时插件广播 type=video：视频工作台独立选择自己的片子，不切换开发项目。
  useEffect(() => {
    return window.personWorkbench.video.onSignal((signal) => {
      if (!signal || signal.type !== 'video' || !signal.root) return
      const root = signal.root
      const existing = videoStateRef.current.projects.find(item => devSessionKey(item.root) === devSessionKey(root))
      const match = root.match(/^(.*[\\/]video)[\\/]projects[\\/][^\\/]+$/i)
      const workspaceRoot = existing?.workspaceRoot ?? (match ? match[1] : root)
      const name = existing?.name ?? (match ? baseName(root).replace(/-/g, ' ') : baseName(root))
      persistVideoState(selectVideoProjectState(videoStateRef.current, { root, workspaceRoot, name }))
      videoProjectRootRef.current = root
      confirmedVideoRootRef.current = null
      const seq = ++workbenchSeqRef.current
      activeWorkbenchRef.current = 'video'
      setActiveWorkbench('video')
      setWorkbenchSwitching(true)
      setVideoSessionId(scopedSessionFor('video', root))
      void ensureScopedSession('video', root).then((sessionId) => {
        if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== 'video') return
        if (!sessionId) {
          setWorkbenchSwitching(false)
          setShellNotice('打开视频会话失败')
          return
        }
        setVideoSessionId(sessionId)
        videoSessionIdRef.current = sessionId
        confirmedVideoRootRef.current = root
        openConfirmed(sessionId, seq)
      })
      recordActivity('video', '打开视频工作台', root, 'video.workbench')
    })
  }, [ensureScopedSession, openConfirmed, persistVideoState, recordActivity, setShellNotice])

  const createHistorySession = useCallback(async (): Promise<void> => {
    if (!port) throw new Error('DSH 还没有启动')
    const workbench = activeWorkbenchRef.current
    const seq = ++workbenchSeqRef.current
    let path: string | null = null
    if (workbench === 'dev') {
      path = devRootRef.current
      if (!path) throw new Error('请先在开发工作台选择项目')
    } else if (workbench === 'design') {
      path = designRootRef.current
      if (!path) throw new Error('请先选择或新建设计项目')
    } else if (workbench === 'video') {
      path = videoProjectRootRef.current
      if (!path) throw new Error('请先选择或新建视频项目')
    } else {
      path = await window.personWorkbench.workbench.ensureWorkspace('memory')
    }
    if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== workbench) return
    if (!path) throw new Error('没有可用的工作区')
    const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
      '/session',
      'POST',
      { path, reuse: false },
    )
    // 创建期间用户已经切换项目或工作台：保留新会话历史，但不抢当前选择。
    if (seq !== workbenchSeqRef.current || activeWorkbenchRef.current !== workbench) return
    if (!created?.sessionId) throw new Error('DSH 没有返回会话')
    if (workbench === 'memory') {
      writeMemorySession(created.sessionId)
      memorySessionRef.current = created.sessionId
      setMemorySessionId(created.sessionId)
    } else if (workbench === 'design') {
      setScopedSession('design', path, created.sessionId)
      setDesignSessionId(created.sessionId)
      designSessionIdRef.current = created.sessionId
      confirmedDesignRootRef.current = path
    } else if (workbench === 'video') {
      setScopedSession('video', path, created.sessionId)
      setVideoSessionId(created.sessionId)
      videoSessionIdRef.current = created.sessionId
      confirmedVideoRootRef.current = path
    } else {
      setDevSessionForRoot(path, created.sessionId)
      setDevSessionId(created.sessionId)
      devSessionIdRef.current = created.sessionId
    }
    setSessionCenterOpen(false)
    const result = await sendOpenSession(created.sessionId)
    if (seq === workbenchSeqRef.current) {
      setWorkbenchSwitching(false)
      if (result === 'failed') throw new Error('会话已创建，但右侧聊天未能切换，请重试')
    }
  }, [port, sendOpenSession])

  const createSessionFromBar = useCallback(async (): Promise<void> => {
    if (creatingSession) return
    setCreatingSession(true)
    try {
      await createHistorySession()
      setShellNotice('已新建会话')
    } catch (failure) {
      setShellNotice(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setCreatingSession(false)
    }
  }, [createHistorySession, creatingSession, setShellNotice])

  useEffect(() => {
    try {
      localStorage.setItem(WORKBENCH_STORAGE_KEY, activeWorkbench)
    } catch {
      // 只是恢复当前 tab 的偏好，写失败下次回到开发工作台。
    }
  }, [activeWorkbench])

  useEffect(() => {
    if (lastWorkbenchRef.current === activeWorkbench) return
    lastWorkbenchRef.current = activeWorkbench
    const definition = WORKBENCHES.find(item => item.id === activeWorkbench)
    recordActivity(activeWorkbench, `切换到${definition?.label ?? ''}工作台`, undefined, 'shell.workbench-tabs')
  }, [activeWorkbench, recordActivity])

  const currentSessionId = activeWorkbench === 'memory'
    ? memorySessionId
    : activeWorkbench === 'design'
      ? designSessionId
      : activeWorkbench === 'video'
        ? videoSessionId
        : devSessionId

  return {
    activeWorkbench,
    workbenchSwitching,
    taskDots,
    devRoot,
    devSessionId,
    designRoot,
    designProjects,
    designProjectName: currentDesignProject?.name ?? null,
    linkedDevRoot: currentDesignProject?.linkedDevRoot ?? null,
    designSessionId,
    videoProjectRoot,
    videoProjects,
    videoWorkspaces,
    videoDefaultWorkspace: videoState.activeWorkspace ?? videoWorkspaces[0] ?? null,
    videoProjectName: currentVideoProject?.name ?? null,
    videoSessionId,
    memorySessionId,
    designChangeSeq,
    rootRequest,
    currentSessionId,
    sessionCenterOpen,
    setSessionCenterOpen,
    creatingSession,
    switchWorkbench,
    handleDevRootChange,
    selectVideoProject,
    forgetVideoProject,
    addVideoWorkspace,
    selectDesignProject,
    createDesignProject,
    openDesignFolder,
    linkDesignProject,
    removeDesignProject: removeDesignProjectFromList,
    handleDevSession,
    openHistorySession,
    createSessionFromBar,
  }
}
