import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { DevSessionCreateResponse } from '../../../shared/dev-workbench'
import { designDirOf, projectRootOfDesign, sameDesignRoot } from '../../../shared/design'
import { projectRootOfVideo, videoProjectsDir, videoWorkspaceOf } from '../../../shared/video'
import type {
  RootSwitchRequest,
  WorkbenchSessionSummary,
} from '../../../shared/session-center'
import {
  parseWorkbenchId,
  WORKBENCHES,
  type WorkbenchArea,
  type WorkbenchId,
} from '../../../shared/workbench'
import { clearDevSessionForRoot, devSessionForRoot, pruneDevSessionsUnder, setDevSessionForRoot } from '../features/dev-workbench/project-session'
import { pathKey as devSessionKey } from '../features/dev-workbench/project-path'

const WORKBENCH_STORAGE_KEY = 'person-workbench.workbench.v1'
const WORKBENCH_SESSIONS_KEY = 'person-workbench.workbench-sessions.v1'

interface WorkbenchSessions {
  design?: string
  memory?: string
}

function readActiveWorkbench(): WorkbenchId {
  try {
    return parseWorkbenchId(localStorage.getItem(WORKBENCH_STORAGE_KEY))
  } catch {
    return parseWorkbenchId(null)
  }
}

function readWorkbenchSessions(): WorkbenchSessions {
  try {
    const raw = localStorage.getItem(WORKBENCH_SESSIONS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed !== 'object') return {}
    const value = parsed as Record<string, unknown>
    return {
      ...(typeof value.design === 'string' && value.design ? { design: value.design } : {}),
      ...(typeof value.memory === 'string' && value.memory ? { memory: value.memory } : {}),
    }
  } catch {
    return {}
  }
}

function writeWorkbenchSessions(value: WorkbenchSessions): void {
  try {
    localStorage.setItem(WORKBENCH_SESSIONS_KEY, JSON.stringify(value))
  } catch {
    // 会话映射只是加速恢复；写失败下次重新建一个会话即可。
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface Options {
  url: string | null
  port: number | null
  sendOpenSession: (sessionId: string) => void
  setShellNotice: Dispatch<SetStateAction<string | null>>
}

export function useWorkbenchSessions({ url, port, sendOpenSession, setShellNotice }: Options) {
  const [activeWorkbench, setActiveWorkbench] = useState<WorkbenchId>(readActiveWorkbench)
  const [devRoot, setDevRoot] = useState<string | null>(null)
  const [devSessionId, setDevSessionId] = useState<string | null>(null)
  // 设计稿固定落在项目根的 design/；根目录切换时一起复位。
  const [designRoot, setDesignRoot] = useState<string | null>(null)
  // 设计服务器文件变化只推进这个序号，由 DesignPane 重新拉状态并刷新 iframe。
  const [designChangeSeq, setDesignChangeSeq] = useState(0)
  const [workbenchSwitching, setWorkbenchSwitching] = useState(false)
  const [sessionCenterOpen, setSessionCenterOpen] = useState(false)
  // 顶栏直接新建会话：与弹窗内原按钮共用 createHistorySession，避免两套建会话逻辑。
  const [creatingSession, setCreatingSession] = useState(false)
  const [rootRequest, setRootRequest] = useState<RootSwitchRequest | null>(null)
  const [taskDots, setTaskDots] = useState<Partial<Record<WorkbenchId, boolean>>>({})
  const rootRequestSeqRef = useRef(0)
  // 跨项目点开开发会话时，root 切换要等用户确认未保存文件；确认前不能先切 tab。
  const pendingDevHistoryRef = useRef<{ path: string; sessionId: string } | null>(null)
  const activeWorkbenchRef = useRef(activeWorkbench)
  const devSessionIdRef = useRef<string | null>(null)
  const devRootRef = useRef<string | null>(null)
  // 设计信号若来自另一个项目，先请求切根；等 DevWorkbenchPane 切成功后再打开画布。
  const pendingDesignOpenRef = useRef<string | null>(null)
  // 视频信号来自另一个项目时同理：等根切成功后再打开视频页。
  const pendingVideoOpenRef = useRef<string | null>(null)
  // 当前选中的视频项目目录（<项目>/video 或 <项目>/video/projects/<id>）。
  // 视频页切换项目时由页面回报，会话跟着它走。
  const selectedVideoProjectRef = useRef<string | null>(null)
  // 视频页使用项目根下的 video/；若当前开发页停在 design/ 或 video/ 子目录，先切回真正的项目根。
  const designSessionPromiseRef = useRef<Promise<string | null> | null>(null)
  const designSessionPromiseRootRef = useRef<string | null>(null)
  const videoSessionPromiseRef = useRef<Promise<string | null> | null>(null)
  const videoSessionPromiseRootRef = useRef<string | null>(null)
  const workbenchSessionsRef = useRef<WorkbenchSessions>(readWorkbenchSessions())
  const workbenchSeqRef = useRef(0)
  const workbenchRestoredRef = useRef(false)
  const lastWorkbenchRef = useRef<WorkbenchId>(activeWorkbench)

  // 设计 tab 复用当前项目会话；项目还没有会话时才新建，避免每开一次设计就多一个空会话。
  const ensureDesignSession = useCallback(async (root: string): Promise<string | null> => {
    const projectRoot = projectRootOfDesign(root)
    if (!projectRoot) return null
    const current = devSessionIdRef.current
    if (current && devRootRef.current && devSessionKey(devRootRef.current) === devSessionKey(projectRoot)) {
      return current
    }
    const mapped = devSessionForRoot(projectRoot)
    if (mapped) {
      setDevSessionId(mapped)
      return mapped
    }
    if (designSessionPromiseRef.current && designSessionPromiseRootRef.current === projectRoot) {
      return designSessionPromiseRef.current
    }
    const promise = (async () => {
      try {
        const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
          '/session',
          'POST',
          { path: projectRoot },
        )
        if (!created?.sessionId) return null
        setDevSessionForRoot(projectRoot, created.sessionId)
        setDevSessionId(created.sessionId)
        return created.sessionId
      } catch {
        return null
      } finally {
        designSessionPromiseRef.current = null
        designSessionPromiseRootRef.current = null
      }
    })()
    designSessionPromiseRef.current = promise
    designSessionPromiseRootRef.current = projectRoot
    return promise
  }, [])

  /**
   * 视频工作台有自己的工作区：<项目>/video，和 design/ 同级。
   * 会话按这个目录登记，DSH 里的「工作区」就是 video，不会跟着开发页挂到项目根。
   * 目录是懒创建的，新项目第一次进视频页时先让视频服务把它建出来再建会话。
   */
  const ensureVideoSession = useCallback(async (videoRoot: string): Promise<string | null> => {
    if (!videoRoot) return null
    const mapped = devSessionForRoot(videoRoot)
    if (mapped) {
      setDevSessionId(mapped)
      return mapped
    }
    if (videoSessionPromiseRef.current && videoSessionPromiseRootRef.current === videoRoot) {
      return videoSessionPromiseRef.current
    }
    const create = (): Promise<DevSessionCreateResponse> =>
      window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>('/session', 'POST', { path: videoRoot })
    const promise = (async () => {
      try {
        let created: DevSessionCreateResponse
        try {
          created = await create()
        } catch {
          // /session 要求目录已经存在；视频工作区可能还没建，建完再试一次。
          await window.personWorkbench.video.openProject(videoRoot).catch(() => null)
          created = await create()
        }
        if (!created?.sessionId) return null
        setDevSessionForRoot(videoRoot, created.sessionId)
        setDevSessionId(created.sessionId)
        return created.sessionId
      } catch {
        return null
      } finally {
        videoSessionPromiseRef.current = null
        videoSessionPromiseRootRef.current = null
      }
    })()
    videoSessionPromiseRef.current = promise
    videoSessionPromiseRootRef.current = videoRoot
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

  /**
   * 视频页切换项目时由页面回调进来：记住选中的片子，并把右侧会话切到它的目录。
   * 只有当前正停在视频页才主动切会话，否则等用户切回来时由 switchWorkbench 处理。
   */
  const selectVideoProject = useCallback((projectRoot: string): void => {
    if (!projectRoot) return
    selectedVideoProjectRef.current = projectRoot
    if (activeWorkbenchRef.current !== 'video') return
    const mapped = devSessionForRoot(projectRoot)
    if (mapped) {
      setDevSessionId(mapped)
      devSessionIdRef.current = mapped
      sendOpenSession(mapped)
      return
    }
    void ensureVideoSession(projectRoot).then((sessionId) => {
      if (selectedVideoProjectRef.current !== projectRoot) return
      if (sessionId) sendOpenSession(sessionId)
    })
  }, [ensureVideoSession, sendOpenSession])

  /**
   * 视频项目被删掉后清掉它的会话映射：不清理的话，以后同名目录再建出来会
   * 直接复用这个已经不存在的项目的旧会话。
   */
  const forgetVideoProject = useCallback((projectRoot: string): void => {
    if (!projectRoot) return
    clearDevSessionForRoot(projectRoot)
    if (selectedVideoProjectRef.current === projectRoot) selectedVideoProjectRef.current = null
  }, [])

  const switchWorkbench = useCallback((id: WorkbenchId): void => {
    // 用户手动切 tab 就放弃等待中的跨项目会话激活，避免稍后又把界面抢回开发页。
    clearPendingDevHistory()
    setActiveWorkbench(id)
    setShellNotice(null)
    const seq = ++workbenchSeqRef.current
    if (id === 'dev') {
      // 会话仍由 DevWorkbenchPane 按 root 创建/维护；但切回来时壳要主动重新打开一次。
      // 只依赖 active=false→true 的 effect，快速点 tab 时可能被 React 合并掉，右栏会停在 B。
      setWorkbenchSwitching(false)
      const sessionId = devRoot ? devSessionForRoot(devRoot) : devSessionId
      if (sessionId) sendOpenSession(sessionId)
      return
    }
    if (id === 'design') {
      const root = designRoot ?? (devRoot ? designDirOf(devRoot) : null)
      if (!root) {
        setWorkbenchSwitching(false)
        setShellNotice('请先在左侧打开一个项目')
        return
      }
      setDesignRoot(root)
      const projectRoot = projectRootOfDesign(root)
      // 设计稿所在项目和开发页当前项目不一致时，先让 DevWorkbenchPane 切根；
      // 直接在这里开另一个项目的会话会让左栏和右栏指向两个项目。
      if (devRoot && devSessionKey(devRoot) !== devSessionKey(projectRoot)) {
        pendingDesignOpenRef.current = root
        setRootRequest({ path: projectRoot, seq: ++rootRequestSeqRef.current })
        setWorkbenchSwitching(false)
        return
      }
      const mapped = devSessionForRoot(projectRoot)
      if (devSessionId && devRoot && devSessionKey(devRoot) === devSessionKey(projectRoot)) {
        setWorkbenchSwitching(false)
        sendOpenSession(devSessionId)
        return
      }
      if (mapped) {
        // 设计复用项目会话：映射里已有会话时也要写回 state/ref，
        // 否则 currentSessionId 和 turn 归属还停留在旧值。
        setDevSessionId(mapped)
        devSessionIdRef.current = mapped
        setWorkbenchSwitching(false)
        sendOpenSession(mapped)
        return
      }
      setWorkbenchSwitching(true)
      void ensureDesignSession(root).then((sessionId) => {
        if (seq !== workbenchSeqRef.current) return
        setWorkbenchSwitching(false)
        if (sessionId) sendOpenSession(sessionId)
        else setShellNotice('打开项目会话失败')
      })
      return
    }

    if (id === 'video') {
      if (!devRoot) {
        setWorkbenchSwitching(false)
        setShellNotice('请先在左侧打开一个项目')
        return
      }
      // 视频页默认用 <项目>/video；用户在工作台里切到 projects/<id> 时以那个为准，
      // 这样每个视频项目各自有会话，Agent 读到的 cwd 就是当前这条片子。
      const videoRoot = selectedVideoProjectRef.current ?? videoWorkspaceOf(devRoot)
      if (!videoRoot) {
        setWorkbenchSwitching(false)
        setShellNotice('请先在左侧打开一个项目')
        return
      }
      const mapped = devSessionForRoot(videoRoot)
      if (mapped) {
        setDevSessionId(mapped)
        devSessionIdRef.current = mapped
        setWorkbenchSwitching(false)
        sendOpenSession(mapped)
        return
      }
      setWorkbenchSwitching(true)
      void ensureVideoSession(videoRoot).then((sessionId) => {
        if (seq !== workbenchSeqRef.current) return
        setWorkbenchSwitching(false)
        if (sessionId) sendOpenSession(sessionId)
        else setShellNotice('打开视频会话失败')
      })
      return
    }

    setWorkbenchSwitching(true)
    void (async () => {
      try {
        let sessionId = workbenchSessionsRef.current[id]
        if (!sessionId) {
          const path = await window.personWorkbench.workbench.ensureWorkspace(id)
          const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
            '/session',
            'POST',
            { path },
          )
          if (!created?.sessionId) throw new Error('DSH 没有返回会话')
          sessionId = created.sessionId
          const next = { ...workbenchSessionsRef.current, [id]: sessionId }
          workbenchSessionsRef.current = next
          writeWorkbenchSessions(next)
        }
        // 用户可能已经快速切走；旧请求返回后不能再抢当前会话。
        if (seq === workbenchSeqRef.current) sendOpenSession(sessionId)
      } catch (error) {
        if (seq === workbenchSeqRef.current) {
          setShellNotice(`切换记忆工作台失败：${errorText(error)}`)
        }
      } finally {
        if (seq === workbenchSeqRef.current) setWorkbenchSwitching(false)
      }
    })()
  }, [clearPendingDevHistory, designRoot, devRoot, devSessionId, ensureDesignSession, ensureVideoSession, sendOpenSession, setShellNotice])

  // 刷新后可能停在记忆/设计 tab：DSH 自己会恢复上次会话，但不保证就是该 tab 的会话，
  // 所以页面可用后按当前 tab 再打开一次缓存的会话；开发 tab 交给 DevWorkbenchPane 处理。
  useEffect(() => {
    if (!url || workbenchRestoredRef.current) return
    workbenchRestoredRef.current = true
    if (activeWorkbench !== 'dev') switchWorkbench(activeWorkbench)
  }, [activeWorkbench, switchWorkbench, url])

  const handleDevRootChange = useCallback((root: string | null): void => {
    // 记忆页按当前项目隔离；即使开发页隐藏，也要保留上次打开的根目录。
    setDevRoot(root)
    // 恢复该项目上次的开发会话；否则刷新停在记忆页时，提炼按钮会因为没有
    // 打开开发 tab 而一直禁用（DevWorkbenchPane 的建会话 effect 只在开发 tab 跑）。
    const mapped = root ? devSessionForRoot(root) : null
    setDevSessionId(mapped)
    if (!root) {
      pendingDesignOpenRef.current = null
      pendingVideoOpenRef.current = null
    }
    // 换了仓库就把视频项目选择复位：上一条片子的目录不属于新仓库。
    selectedVideoProjectRef.current = null
    // 顺手对账多项目会话映射：删过（或手工删掉）的视频项目不该继续占着映射。
    if (root) {
      const videoWorkspace = videoWorkspaceOf(root)
      if (videoWorkspace) {
        void window.personWorkbench.video.listProjects({ workspaceRoot: videoWorkspace })
          .then((projects) => {
            pruneDevSessionsUnder(videoProjectsDir(videoWorkspace), projects.map((project) => project.root))
          })
          .catch(() => {
            // 视频工作区可能还没建；对账失败不影响开发页。
          })
      }
    }
    // 设计稿跟项目根走；根变了画布必须换，否则会继续展示上一个项目的 design/。
    setDesignRoot(root ? designDirOf(root) : null)
    // 启动时若停在设计页，根目录是异步恢复的，先前的“请先打开项目”提示要撤掉。
    if (root) setShellNotice((current) => (current === '请先在左侧打开一个项目' ? null : current))
    // ref 在 effect 之前就要更新：设计信号紧接着切根时不能读到旧项目会话。
    devRootRef.current = root
    devSessionIdRef.current = mapped
    // 会话中心跨项目打开开发会话时，root 真正切成功后才激活开发 tab。
    // 先切 tab 再切 root 会在用户取消未保存文件确认时留下“tab 已切、聊天没切”的状态。
    const pending = pendingDevHistoryRef.current
    const activateDev = Boolean(
      pending && root && devSessionKey(root) === devSessionKey(pending.path),
    )
    if (activateDev && pending) {
      clearPendingDevHistory()
      // 作废还在路上的工作台切换，避免它稍后把右侧会话抢回去。
      workbenchSeqRef.current += 1
      setWorkbenchSwitching(false)
      setActiveWorkbench('dev')
      sendOpenSession(pending.sessionId)
    } else if (pending) {
      // root 先切到了别的项目，说明这次跨项目打开已被覆盖，不再等待。
      clearPendingDevHistory()
    }
    // 设计信号来自另一个项目：根切成功后，再把设计 tab 和项目会话一起打开。
    const pendingDesign = pendingDesignOpenRef.current
    if (pendingDesign && root && sameDesignRoot(pendingDesign, designDirOf(root))) {
      pendingDesignOpenRef.current = null
      workbenchSeqRef.current += 1
      setWorkbenchSwitching(false)
      setActiveWorkbench('design')
      void ensureDesignSession(pendingDesign).then((sessionId) => {
        if (sessionId) sendOpenSession(sessionId)
      })
    }
    // 视频信号同理：根切到它所属的项目后，再切视频页并打开 <项目>/video 会话。
    const pendingVideo = pendingVideoOpenRef.current
    if (pendingVideo && root && devSessionKey(root) === devSessionKey(projectRootOfVideo(pendingVideo))) {
      pendingVideoOpenRef.current = null
      workbenchSeqRef.current += 1
      setWorkbenchSwitching(false)
      setActiveWorkbench('video')
      void ensureVideoSession(pendingVideo).then((sessionId) => {
        if (sessionId) sendOpenSession(sessionId)
      })
    }
    if (!root || (activeWorkbench !== 'dev' && !activateDev)) return
    const name = root.split(/[\\/]/).filter(Boolean).pop() ?? root
    recordActivity('dev', `打开工作区 ${name}`, root, 'dev.workspace')
  }, [activeWorkbench, clearPendingDevHistory, ensureDesignSession, ensureVideoSession, recordActivity, sendOpenSession, setShellNotice])

  // 项目记忆注入由 DSH 插件的 agent/pre-step 完成；主进程需要先把当前项目的
  // 只读快照推给插件。引擎可能比页面晚就绪，所以 port 变化时也补一次。
  useEffect(() => {
    if (!port) return
    // 即使还没选开发项目也要同步：全局记忆不依赖项目根，插件侧按 cwd 匹配项目后再合并。
    void window.personWorkbench.memory.syncProject(devRoot ?? '').catch(() => undefined)
  }, [devRoot, port])

  const handleDevSession = useCallback((sessionId: string): void => {
    setDevSessionId(sessionId)
    sendOpenSession(sessionId)
  }, [sendOpenSession])

  const openHistorySession = useCallback(async (session: WorkbenchSessionSummary): Promise<void> => {
    setSessionCenterOpen(false)
    clearPendingDevHistory()
    // 用户明确选了会话，先前还没完成的工作台切换不应再回来抢右侧聊天。
    workbenchSeqRef.current += 1
    if (session.workbench === 'dev') {
      // 先把目标项目的映射写好；DevWorkbenchPane 切 root 后按映射恢复，
      // 避免右栏开了历史会话、左栏却仍停在旧项目。
      setDevSessionForRoot(session.cwd, session.id)
      if (devRoot && devSessionKey(devRoot) === devSessionKey(session.cwd)) {
        setDevSessionId(session.id)
        // 同一项目先切到开发 tab；再显式打开目标会话，避免本地映射写失败时退回旧会话。
        if (activeWorkbench !== 'dev') switchWorkbench('dev')
        sendOpenSession(session.id)
        return
      }
      // 跨项目：先请求切 root，等 root 真正切成功后再由 handleDevRootChange 激活开发 tab。
      // 这里不先切 tab：用户取消未保存文件确认时，界面应保持在原工作台。
      pendingDevHistoryRef.current = { path: session.cwd, sessionId: session.id }
      setRootRequest({ path: session.cwd, seq: ++rootRequestSeqRef.current })
      return
    }
    // 设计/记忆：先写映射，再切到对应工作台；switchWorkbench 会打开映射里的会话。
    const next = { ...workbenchSessionsRef.current, [session.workbench]: session.id }
    workbenchSessionsRef.current = next
    writeWorkbenchSessions(next)
    if (activeWorkbench === session.workbench) sendOpenSession(session.id)
    else switchWorkbench(session.workbench)
  }, [activeWorkbench, clearPendingDevHistory, devRoot, sendOpenSession, switchWorkbench])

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
      // 设计和开发共用项目会话；turn 结束时只能按当前可见 tab 归属，
      // 否则停在设计页也会去点亮开发页的绿点。
      const owner: WorkbenchId | null = sessionId === devSessionIdRef.current
        ? activeWorkbenchRef.current === 'design'
          ? 'design'
          : activeWorkbenchRef.current === 'video' ? 'video' : 'dev'
        : sessionId === workbenchSessionsRef.current.design
          ? 'design'
          : sessionId === workbenchSessionsRef.current.memory
            ? 'memory'
            : null
      // 只点亮后台工作台；当前可见的工作台结束时不打扰。
      if (!owner || owner === activeWorkbenchRef.current) return
      setTaskDots((current) => current[owner] ? current : { ...current, [owner]: true })
    })
  }, [])

  // 插件在用户提到设计 / 模型调 design_open / 设计文件变化时广播 type=design；
  // 主进程转成 design:signal。这里只负责切 tab 和刷新画布，文件读写仍走设计 API。
  useEffect(() => {
    return window.personWorkbench.design.onSignal((signal) => {
      if (!signal || signal.type !== 'design' || !signal.root) return
      if (signal.action === 'open') {
        const projectRoot = projectRootOfDesign(signal.root)
        setDesignRoot(signal.root)
        setDesignChangeSeq((value) => value + 1)
        workbenchSeqRef.current += 1
        clearPendingDevHistory()
        setWorkbenchSwitching(false)
        setActiveWorkbench('design')
        if (devRootRef.current && devSessionKey(devRootRef.current) !== devSessionKey(projectRoot)) {
          pendingDesignOpenRef.current = signal.root
          setRootRequest({ path: projectRoot, seq: ++rootRequestSeqRef.current })
          return
        }
        void ensureDesignSession(signal.root).then((sessionId) => {
          if (sessionId) sendOpenSession(sessionId)
        })
        recordActivity('design', '打开设计工作台', signal.root, 'design.canvas')
        return
      }
      if (signal.action === 'change') {
        setDesignChangeSeq((value) => value + 1)
      }
    })
  }, [clearPendingDevHistory, ensureDesignSession, recordActivity, sendOpenSession])

  // 模型调 video_open 时插件广播 type=video，主进程转成 video:signal。
  // 这里只切页并打开 <项目>/video 会话；分镜、生成、导出仍由视频工作台自己做。
  useEffect(() => {
    return window.personWorkbench.video.onSignal((signal) => {
      if (!signal || signal.type !== 'video' || !signal.root) return
      const projectRoot = projectRootOfVideo(signal.root)
      const current = devRootRef.current
      if (!current || devSessionKey(current) !== devSessionKey(projectRoot)) {
        // 不是当前项目：先请求切根，切成功后在 handleDevRootChange 里落到视频页。
        pendingVideoOpenRef.current = signal.root
        setRootRequest({ path: projectRoot, seq: ++rootRequestSeqRef.current })
        return
      }
      pendingVideoOpenRef.current = null
      workbenchSeqRef.current += 1
      setWorkbenchSwitching(false)
      setActiveWorkbench('video')
      void ensureVideoSession(signal.root).then((sessionId) => {
        if (sessionId) sendOpenSession(sessionId)
      })
      recordActivity('video', '打开视频工作台', signal.root, 'video.workbench')
    })
  }, [ensureVideoSession, recordActivity, sendOpenSession])

  const createHistorySession = useCallback(async (): Promise<void> => {
    if (!port) throw new Error('DSH 还没有启动')
    if ((activeWorkbench === 'dev' || activeWorkbench === 'design' || activeWorkbench === 'video') && !devRoot) {
      throw new Error('请先在左侧选择一个项目')
    }
    const path = activeWorkbench === 'memory'
      ? await window.personWorkbench.workbench.ensureWorkspace('memory')
      : devRoot
    if (!path) throw new Error('没有可用的工作区')
    const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
      '/session',
      'POST',
      { path, reuse: false },
    )
    if (!created?.sessionId) throw new Error('DSH 没有返回会话')
    if (activeWorkbench === 'memory') {
      const next = { ...workbenchSessionsRef.current, memory: created.sessionId }
      workbenchSessionsRef.current = next
      writeWorkbenchSessions(next)
    } else {
      // 设计 tab 和开发 tab 共用项目会话；新建设计会话实际是给当前项目换一个会话。
      setDevSessionForRoot(path, created.sessionId)
      setDevSessionId(created.sessionId)
      devSessionIdRef.current = created.sessionId
    }
    sendOpenSession(created.sessionId)
    setSessionCenterOpen(false)
  }, [activeWorkbench, devRoot, sendOpenSession, port])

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
    ? workbenchSessionsRef.current.memory ?? null
    : activeWorkbench === 'design'
      ? devSessionId ?? workbenchSessionsRef.current.design ?? null
      : devSessionId

  return {
    activeWorkbench,
    workbenchSwitching,
    taskDots,
    devRoot,
    devSessionId,
    designRoot,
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
    handleDevSession,
    openHistorySession,
    createSessionFromBar,
  }
}
