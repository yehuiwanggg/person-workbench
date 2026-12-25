import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLogDrawer } from './useLogDrawer'
import { useBuildLogs } from './useBuildLogs'
import { useLogFollow } from './useLogFollow'
import { createPortal } from 'react-dom'
import hljs from 'highlight.js/lib/common'
import powershell from 'highlight.js/lib/languages/powershell'
import dos from 'highlight.js/lib/languages/dos'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import groovy from 'highlight.js/lib/languages/groovy'
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode,
} from 'react'
import { GitDialog } from '../git/GitDialog'
import { EnvironmentDialog } from '../environment/EnvironmentDialog'
import { BACKGROUND_OPEN_EVENT, takePendingBackgroundOpen } from '../preview/background-open'
import { DEFAULT_LAYOUT, MIN_DEV_SIDE_WIDTH } from '../../../../shared/layout'
import type { RootSwitchRequest } from '../../../../shared/session-center'

import type { EnvironmentState } from '../../../../shared/environment'
import type { HotReloadInspection, HotReloadStatus } from '../../../../shared/hot-reload'
import type {
  DevScanResponse,
  DevTreeEntry,
  MavenGoal,
} from '../../../../shared/dev-workbench'


// common 包已包含大部分前端/后端语言，这里补常见但不在 common 里的几种。
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('dos', dos)
hljs.registerLanguage('dockerfile', dockerfile)
hljs.registerLanguage('groovy', groovy)

import { TreeRow } from './files/TreeRow'
import { ServerPanel } from './ServerPanel'
import { FileContextMenu, FileTabMenu } from './files/ContextMenu'
import { LogView } from '../preview/WorkbenchPreviewBody'
import { CodeStream } from './CodeStream'
import { useCodeFlow } from './useCodeFlow'

import { WorkbenchSidebar } from './WorkbenchSidebar'
import { FileTabPane } from './files/FileTabPane'
import { ProjectConfigDialog } from './ProjectConfigDialog'
import { ProjectOverview } from './ProjectOverview'
import { recordScopeFor } from './record-scope'
import { LocalTerminalPanel } from '../terminal/LocalTerminalPanel'
import { useLocalTerminals } from '../terminal/useLocalTerminals'
import {
  api,
  baseName,
  errorText,

  HOT_KEY,
  isPathUnder,
  pathKey,
  tabClosable,
  MAX_OPEN_TABS,
  parentPath,
  samePath,
  serverLabel,
} from './dev-workbench-ui'
import type {
  FileView,
  FileMenuState,
  FilePromptState,
  FileTarget,
} from './dev-workbench-ui'
import { PreviewModal } from '../preview/PreviewModal'
import { useWorkbenchTree } from './files/useWorkbenchTree'
import { useWorkbenchFiles } from './files/useWorkbenchFiles'
import { useWorkbenchLogs } from './useWorkbenchLogs'
import { useWorkbenchState } from './useWorkbenchState'
import { useWorkbenchProjects } from './useWorkbenchProjects'
import { useProjectRunActions } from './useProjectRunActions'
import { useWorkbenchActionRunner } from './useWorkbenchActionRunner'
import { useBuildActions } from './useBuildActions'
import { useWorkbenchWorkspace } from './useWorkbenchWorkspace'
import { useWorkspaceSession } from './useWorkspaceSession'
import { setDevSessionForRoot } from './project-session'
import { DevelopmentRecord } from '../development-record/DevelopmentRecord'
import { useWorkspaceSelection } from './useWorkspaceSelection'
import { useWorkspaceLoading } from './useWorkspaceLoading'
import { useWorkbenchSearch } from './files/useWorkbenchSearch'





interface Props {
  port: number | null
  publishHost: HTMLElement | null
  active: boolean
  onOpenSession: (sessionId: string) => void
  onRootChange: (root: string | null) => void
  rootRequest: RootSwitchRequest | null
  devSideWidth: number
  maxDevSideWidth: number
  onDevSideWidthChange: (width: number) => void
}


export function DevWorkbenchPane({
  port,
  publishHost,
  active,
  onOpenSession,
  onRootChange,
  rootRequest,
  devSideWidth,
  maxDevSideWidth,
  onDevSideWidthChange,
}: Props): ReactElement {
  const {
    root,
    setRoot,
    recentRoots,
    rememberRoot,
    activePath,
    setActivePath,
    openPaths,
    setOpenPaths,
    openPathsRef,
    addTab,
  } = useWorkbenchWorkspace()
  // SSE 事件只做“该刷新了”的提醒，真正的状态仍以 /state、/logs 的返回为准。
  const serverIdRef = useRef<string | null>(null)
  const refreshLogsRef = useRef<() => void>(() => {})
  const { snapshot, setSnapshot, scan, setScan, refreshState } =
    useWorkbenchState(port, serverIdRef, refreshLogsRef)
  const [environment, setEnvironment] = useState<EnvironmentState | null>(null)
  const [envOpen, setEnvOpen] = useState(false)
  const [gitPath, setGitPath] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState<{
    path: string
    url: string
    mode: 'web' | 'h5'
    sessionId?: string
  } | null>(null)
  const [previewEnded, setPreviewEnded] = useState(false)
  const previewOpenRequestRef = useRef<string | null>(null)
  const previewCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const {
    pages,
    treeError,
    expanded,
    setExpanded,
    selected,
    setSelected,
    refreshTree,
    loadDir,
    loadMore,
    refreshDirectory,
  } = useWorkbenchTree(root, port)
  const [previewTab, setPreviewTab] = useState<'app' | 'file' | 'record'>('app')
  // 开发记录默认看工作区；从项目卡片进入时只看该项目，避免多个项目混在一条时间线上。
  const [recordProject, setRecordProject] = useState<string | null>(null)
  // 切换工作区后，旧项目记录不再属于当前工作区，回到工作区总览。
  useEffect(() => {
    setRecordProject((current) =>
      current && recordScopeFor(current, root) === current ? current : null
    )
  }, [root])
  const recordScope = recordScopeFor(recordProject, root)
  // 从搜索命中打开文件时记下行号，编辑器滚到那一行并在标题栏提示。
  const [focusLine, setFocusLine] = useState<number | null>(null)
  const [fileMenu, setFileMenu] = useState<FileMenuState | null>(null)
  const [filePrompt, setFilePrompt] = useState<FilePromptState | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const { query, setQuery, results, setResults, hits, searching, searchError, searchTruncated, matchCase, setMatchCase, wholeWord, setWholeWord, regex, setRegex } = useWorkbenchSearch(root, port)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const {
    fileTabs,
    activeFilePath,
    setActiveFilePath,
    tabMenu,
    setTabMenu,
    fileEditing,
    setFileView,
    updateFileDraft,
    discardFileEdit,
    previewFile,
    closeFileTab,
    closeFileTabs,
    openExternalFile,
    startFileEditing,
    cancelFileEditing,
    saveFileEdits,
  } = useWorkbenchFiles({ root, setSelected, setPreviewTab, setNotice })
  const [view, setView] = useState<'preview' | 'logs'>('preview')
  // 项目总览：卡片网格替代中间的单项目运行区；日志抽屉继续留在下方。
  
  // 底部日志抽屉当前页：运行/构建/Maven/终端。默认跟运行日志。
  const [requestedLogTab, setLogTab] = useState<'run' | 'build' | 'task' | 'terminal'>('run')
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null)
  const {
    sessions: terminalSessions,
    create: createTerminal,
    close: closeTerminal,
    subscribe: subscribeTerminal,
    subscribeExit: subscribeTerminalExit,
  } = useLocalTerminals()
  const {
    drawerRef, logHeight, logCollapsed, logDragging, toggleLogCollapsed,
    expandLogDrawer, startLogDrag, moveLogDrag, finishLogDrag,
  } = useLogDrawer()
  const autoPreviewPathRef = useRef<string | null>(null)
  const [hotInfo, setHotInfo] = useState<HotReloadInspection | null>(null)
  const [hotEnabled, setHotEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HOT_KEY) === '1'
    } catch {
      return false
    }
  })
  const [, setHotStatus] = useState<HotReloadStatus | null>(null)
  const [sideDragging, setSideDragging] = useState(false)
  const sideSplitRef = useRef<HTMLDivElement | null>(null)
  const sideDragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    latest: number
  } | null>(null)
  const sideRafRef = useRef<number | null>(null)

  const reportWorkspaceError = useCallback((text: string): void => {
    setNotice({ tone: 'error', text })
  }, [])
  useWorkspaceSession({ root, port, active, onRootChange, onOpenSession, onError: reportWorkspaceError })

  // 别的入口（例如插件面板）启动的服务也要出现在 tab 里，否则用户
  // 只能看到当前 activePath 的应用，跑着的服务会被藏起来。
  useEffect(() => {
    const running = (snapshot?.servers ?? [])
      .filter((item) => item.status === 'running' || item.status === 'starting' || item.status === 'installing')
      .flatMap((item) => (item.path ? [item.path] : []))
    if (!running.length) return
    setOpenPaths((current) => {
      let next = current
      for (const path of running) {
        if (!next.some((item) => samePath(item, path))) next = [...next, path].slice(-MAX_OPEN_TABS)
      }
      return next
    })
  }, [snapshot, setOpenPaths])

  const resetWorkspaceView = useCallback((): void => {
    setResults(null)
    setQuery('')
    setGitPath(null)
    setNotice(null)
  }, [setQuery, setResults])
  const { workspaces, reloadWorkspace, rescanWorkspace, inspectDirectory, pickProject } = useWorkspaceLoading({
    port, root, setRoot, rememberRoot, activePath, setActivePath, openPathsRef,
    setSnapshot, setScan,
    resetWorkspaceView, onError: reportWorkspaceError,
  })

  const loadEnvironment = useCallback(
    async (path: string | null, force = false): Promise<EnvironmentState | null> => {
      if (!path) {
        setEnvironment(null)
        return null
      }
      try {
        const next = await window.personWorkbench.environment.getState(path, force)
        setEnvironment(next)
        return next
      } catch {
        // 环境服务不可用时仍允许运行（回退到系统环境），不阻塞工作台。
        setEnvironment(null)
        return null
      }
    },
    [],
  )

  useEffect(() => {
    void loadEnvironment(activePath ?? root)
  }, [activePath, root, loadEnvironment])

  const {
    activeProject,
    targetOptions,
    activeTarget,
    server,
    serverForPath,
    projectForPath,
    isMiniprogram,
    isMaven,
    running,
  } = useWorkbenchProjects({ snapshot, scan, root, activePath })

  // 开发记录自动采集只认「工作台登记过的项目根」。把当前工作区、已知项目和服务目录
  // 一并推给主进程；DSH 里普通的项目会话不必再从记录面板手动开启。
  const recordRootsKey = useMemo(() => {
    const roots = new Set<string>()
    if (root) roots.add(root)
    if (activePath) roots.add(activePath)
    for (const item of snapshot?.projects ?? []) if (item.path) roots.add(item.path)
    for (const item of scan?.projects ?? scan?.runnable ?? []) if (item.path) roots.add(item.path)
    for (const item of snapshot?.servers ?? []) if (item.path) roots.add(item.path)
    return [...roots].sort().join('|')
  }, [snapshot, scan, root, activePath])

  useEffect(() => {
    const roots = recordRootsKey ? recordRootsKey.split('|') : []
    void window.personWorkbench.developmentRecord.setRoots(roots).catch(() => {
      // 记录服务未启动时不阻塞工作台，下次状态变化会再推。
    })
  }, [recordRootsKey])
  const { logs, clearLogs: clearLogsCache, refreshLogs } = useWorkbenchLogs(activePath, server, port)
  const openBuildLog = useCallback((tab: 'build' | 'task') => {
    autoPreviewPathRef.current = null
    setLogTab(tab)
  }, [])
  const { mavenJob, buildLogs, taskOutputLogs } =
    useBuildLogs(snapshot?.jobs, activePath, openBuildLog)
  const runningBuildPaths = useMemo(() => {
    const paths = new Set<string>()
    for (const job of snapshot?.jobs ?? []) {
      if (job.kind === 'build' && job.status === 'running' && job.path) paths.add(job.path)
    }
    return [...paths]
  }, [snapshot?.jobs])
  const showMavenLog = isMaven || Boolean(mavenJob)
  const logTab = requestedLogTab === 'task' && !showMavenLog ? 'run' : requestedLogTab
  const visibleLogs = logTab === 'build' ? buildLogs : logTab === 'task' ? taskOutputLogs : logs
  const { logsRef, onLogsScroll } = useLogFollow(
    activePath, logTab, view, !logCollapsed && logTab !== 'terminal' && previewTab === 'app', visibleLogs,
  )
  refreshLogsRef.current = refreshLogs

  // AI 每写/改一个文件就推一条：面板浮在预览上，实时显示改了哪几行。
  const {
    items: codeFlowItems,
    visible: codeFlowVisible,
    dismiss: dismissCodeFlow,
    clear: clearCodeFlow,
    show: showCodeFlow,
  } = useCodeFlow(port, activePath || root || '')

  useEffect(() => {
    if (!activePath) {
      setHotInfo(null)
      setHotStatus(null)
      return
    }
    let alive = true
    void window.personWorkbench.hotReload
      .inspect(activePath)
      .then((info) => {
        if (alive) setHotInfo(info)
      })
      .catch(() => {
        if (alive) setHotInfo(null)
      })
    return () => {
      alive = false
    }
  }, [activePath])

  useEffect(() => {
    return window.personWorkbench.hotReload.onStatus((status) => {
      setHotStatus(status)
    })
  }, [])

  // 热更新是“运行中才有意义”的旁路：服务起来后自动开监听，停止/切项目时关掉。
  // 清理函数必须 stop，否则旧项目的 watcher 会在后台继续编译。
  useEffect(() => {
    if (!activePath || !running || !hotEnabled || !hotInfo?.supported || !hotInfo.devtools) return
    let alive = true
    void window.personWorkbench.hotReload.start(activePath).then((status) => {
      if (alive) setHotStatus(status)
    })
    return () => {
      alive = false
      void window.personWorkbench.hotReload.stop(activePath)
    }
  }, [activePath, running, hotEnabled, hotInfo?.supported, hotInfo?.devtools])

  
  const previewUrl = isMiniprogram
    ? ''
    : server?.url ||
      (activeProject?.detected?.port
        ? `http://127.0.0.1:${activeProject.detected.port}/`
        : activeTarget?.port
          ? `http://127.0.0.1:${activeTarget.port}/`
          : '')
  // 只认已探测到的端口/地址：没有预览能力的项目启动后不该被强行拽到预览页。
  const previewKnownFor = useCallback(
    (path: string): boolean => {
      const item = snapshot?.servers?.find(
        (entry) => typeof entry.path === 'string' && samePath(entry.path, path),
      )
      if (item?.url) return true
      const project = snapshot?.projects?.find((entry) => samePath(entry.path, path))
      if (project?.detected?.port) return true
      const target = targetOptions.find((entry) => samePath(entry.path, path))
      return Boolean(target?.port)
    },
    [snapshot, targetOptions],
  )
  // 从项目栏选择一个探测到的可运行项目：登记成运行实例 tab、切为当前项。
  // 只是选中不启动，真正启动仍要用户点「启动」，避免点一下就拉服务。
  const openProject = useCallback(
    (path: string): void => {
      setOpenPaths((current) =>
        current.some((item) => samePath(item, path)) ? current : [...current, path],
      )
      setActivePath(path)
      autoPreviewPathRef.current = null
      setView(previewKnownFor(path) ? 'preview' : 'logs')
    },
    [previewKnownFor, setOpenPaths, setActivePath, setView],
  )
  const previewUrlFor = useCallback(
    (path: string): string => {
      const target = targetOptions.find((item) => samePath(item.path, path))
      const server = serverForPath(path)
      return server?.url || (target?.port ? `http://127.0.0.1:${target.port}/` : '')
    },
    [serverForPath, targetOptions],
  )

  const openPreviewAt = useCallback(
    (path: string): void => {
      const url = previewUrlFor(path)
      if (!url) {
        setNotice({ tone: 'error', text: '项目还没启动，先启动再预览' })
        return
      }
      openProject(path)
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
      setPreviewEnded(false)
      setPreviewOpen({ path, url, mode: 'web' })
      setView('preview')
    },
    [openProject, previewUrlFor],
  )

  // 顶部状态条里的「打开」：把后台验证窗口的地址显示成可见预览。
  // 不走 openPreviewAt，避免项目未启动时被拒绝——验证本身已经证明页面可访问。
  useEffect(() => {
    const openFromBackground = (event: Event): void => {
      const detail = (event as CustomEvent<{ path?: string; url?: string }>).detail
      if (!detail?.url) return
      // 事件已经送达，清掉暂存，避免面板重新挂载时重复打开。
      takePendingBackgroundOpen()
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
      setPreviewEnded(false)
      setPreviewOpen({ path: detail.path || detail.url, url: detail.url, mode: 'web' })
      setView('preview')
    }
    window.addEventListener(BACKGROUND_OPEN_EVENT, openFromBackground)
    // DSH 引擎就绪前点击「打开」时事件没有人接，这里补上。
    const missed = takePendingBackgroundOpen()
    if (missed?.url) {
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
      setPreviewEnded(false)
      setPreviewOpen({ path: missed.path || missed.url, url: missed.url, mode: 'web' })
      setView('preview')
    }
    return () => window.removeEventListener(BACKGROUND_OPEN_EVENT, openFromBackground)
  }, [])

  // 只依赖 path/url/mode 三个原始值：会话 id 变化会更新 previewOpen 对象，
// 但预览的注册身份没变，不能因此让 EmbeddedPreview 重新注册/注销。
  const openPreviewPath = previewOpen?.path
  const openPreviewUrl = previewOpen?.url
  const openPreviewMode = previewOpen?.mode

  const registerPreviewGuest = useCallback(
    async (id: number | null): Promise<void> => {
      if (!id || !openPreviewPath || !openPreviewUrl) return
      try {
        await window.personWorkbench.preview.registerGuest({
          path: openPreviewPath,
          url: openPreviewUrl,
          webContentsId: id,
        })
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
        return
      }
      const requestId = previewOpenRequestRef.current
      if (!requestId) return
      previewOpenRequestRef.current = null
      await window.personWorkbench.preview.openResult(requestId, {
        ok: true,
        path: openPreviewPath,
        url: openPreviewUrl,
        webContentsId: id,
        mode: openPreviewMode ?? 'web',
      })
    },
    [openPreviewMode, openPreviewPath, openPreviewUrl],
  )

  useEffect(() => {
    return window.personWorkbench.preview.onOpenRequest((request) => {
      const path = request.path || activePath
      if (!path) {
        void window.personWorkbench.preview.openResult(request.requestId, {
          ok: false,
          error: '没有指定要预览的项目',
        })
        return
      }
      const url = request.url || previewUrlFor(path)
      if (!url) {
        void window.personWorkbench.preview.openResult(request.requestId, {
          ok: false,
          error: '项目还没启动，先启动再预览',
        })
        return
      }
      openProject(path)
      previewOpenRequestRef.current = request.requestId
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
      setPreviewEnded(false)
      setPreviewOpen({
        path,
        url,
        mode: request.mode ?? 'web',
        sessionId: request.sessionId,
      })
      setView('preview')
    })
  }, [activePath, openProject, previewUrlFor, setView])

  useEffect(() => {
    return window.personWorkbench.preview.onCloseRequest((request) => {
      if (!previewOpen) return
      if (request.path && !samePath(request.path, previewOpen.path)) return
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
      setPreviewEnded(false)
      setPreviewOpen(null)
      previewOpenRequestRef.current = null
    })
  }, [previewOpen])

  // 主进程在 DSH 会话通过工具打开这个预览时补发 verifying；
  // 手动打开的预览没有 sessionId，不显示状态。
  useEffect(() => {
    return window.personWorkbench.preview.onVerifying((event) => {
      setPreviewOpen((current) =>
        current && samePath(current.path, event.path)
          ? { ...current, sessionId: event.sessionId }
          : current,
      )
      setPreviewEnded(false)
    })
  }, [])

  // 会话回合结束后先显示「已完成」，留 1.2 秒让用户看到最终结果再自动关闭。
  useEffect(() => {
    return window.personWorkbench.preview.onSessionEnded((event) => {
      if (!previewOpen?.sessionId) return
      if (event.path && !samePath(event.path, previewOpen.path)) return
      setPreviewEnded(true)
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
      previewCloseTimer.current = setTimeout(() => {
        previewCloseTimer.current = null
        setPreviewOpen(null)
      }, 1_200)
    })
  }, [previewOpen])

  useEffect(() => {
    return () => {
      if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
    }
  }, [])

  // 项目卡片的标题/框架/命令/版本/图标来自磁盘文件，不在运行状态事件里。
  // 开发页可见时每 4 秒轻量重扫当前工作区；内容和当前 scan 完全一致就不 setState，
  // 避免无意义的整棵卡片重渲染。页面隐藏或切到别的页签时停止。
  useEffect(() => {
    if (!active || !root || !port) return
    let stopped = false
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void api()
        .request<DevScanResponse>(`/scan?path=${encodeURIComponent(root)}`)
        .then((next) => {
          if (stopped) return
          if (JSON.stringify(next) !== JSON.stringify(scan)) setScan(next)
        })
        .catch(() => {
          // 扫描失败保留上一份结果，不打断正在进行的操作。
        })
    }, 4_000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [active, root, port, scan])

  useEffect(() => {
    const pending = autoPreviewPathRef.current
    // 只切当前应用，避免上一个项目迟到的 URL 把新 tab 拽走。
    if (!pending || !previewUrl || !activePath || !samePath(pending, activePath)) return
    autoPreviewPathRef.current = null
    setView('preview')
  }, [previewUrl, activePath])
  // 小程序没有网页可预览，切过去时直接落到日志，避免停在空预览页。
  useEffect(() => {
    if (!isMiniprogram) return
    autoPreviewPathRef.current = null
    if (view !== 'logs') setView('logs')
  }, [isMiniprogram, view])
  

  // 卡片/总览上的终端入口：项目已有终端就切过去，没有才新建。
  // 终端页签属于底部抽屉，打开时同时展开抽屉并保持当前项目。
  const openTerminalAt = useCallback(
    (path: string): void => {
      openProject(path)
      expandLogDrawer()
      const existing = terminalSessions.find((session) => samePath(session.path, path))
      if (existing) {
        setActiveTerminalId(existing.id)
        setLogTab('terminal')
        return
      }
      void createTerminal(path)
        .then((session) => {
          setActiveTerminalId(session.id)
          setLogTab('terminal')
        })
        .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
    },
    [createTerminal, expandLogDrawer, openProject, terminalSessions],
  )

  const terminalSessionsForActive = useMemo(
    () =>
      activePath
        ? terminalSessions.filter((session) => samePath(session.path, activePath))
        : [],
    [activePath, terminalSessions],
  )

  // 总览始终对应当前工作区：切目录后如果旧的活动项目不属于新目录，
  // 把选中项收回到新目录的默认目标，避免卡片没有选中项、日志却还停在旧项目。
  useEffect(() => {
    const current = root
      ? targetOptions.filter((item) => isPathUnder(item.path, root))
      : targetOptions
    if (!current.length) return
    if (activePath && current.some((item) => samePath(item.path, activePath))) return
    setActivePath(current[0].path)
  }, [activePath, root, setActivePath, targetOptions])

  useEffect(() => {
    if (logTab !== 'terminal') return
    if (!terminalSessionsForActive.length) {
      setLogTab('run')
      setActiveTerminalId(null)
      return
    }
    if (!terminalSessionsForActive.some((session) => session.id === activeTerminalId)) {
      setActiveTerminalId(terminalSessionsForActive[0].id)
    }
  }, [activeTerminalId, logTab, terminalSessionsForActive])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    serverIdRef.current = server?.id ?? null
  }, [server?.id])


  const envFor = useCallback(
    async (path: string): Promise<Record<string, string>> => {
      // 每次启动都重新解析，避免用户刚改完环境还拿旧变量。
      const next = await loadEnvironment(path, true)
      if (next?.resolved?.blocking) {
        setEnvOpen(true)
        throw new Error(next.resolved.blocking)
      }
      return next?.resolved?.vars ?? {}
    },
    [loadEnvironment],
  )

  const { busy, runAction } = useWorkbenchActionRunner(setNotice, refreshState)
  const { buildProjectAt, mavenGoalAt } = useBuildActions(envFor, runAction)
  const {
    projectConfig,
    setProjectConfig,
    projectSaving,
    startTarget,
    stopProject,
    openProjectConfig,
    saveProjectConfig,
  } = useProjectRunActions({
    root,
    setActivePath,
    addTab,
    closeMenus: () => setFileMenu(null),
    envFor,
    runAction,
    previewKnownFor,
    setView,
    autoPreviewPathRef,
    setNotice,
    refreshState,
    setScan,
  })
  
  const { changeRoot, pickFolder, workspaceOptions } = useWorkspaceSelection({
    root, setRoot, rootRequest, recentRoots, workspaces, discardFileEdit, onError: reportWorkspaceError,
  })

  useEffect(() => {
    if (!fileEditing || previewTab !== 'file') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveFileEdits()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [fileEditing, previewTab, saveFileEdits])

  const toggleDir = (entry: DevTreeEntry): void => {
    const key = pathKey(entry.path)
    const opening = !expanded[key]
    setExpanded((current) => ({ ...current, [key]: opening }))
    if (!opening || pages.has(key)) return
    loadDir(entry.path)
    // 展开目录时顺便发现初始项目扫描范围以外的项目。
    if (!projectForPath(entry.path)) inspectDirectory(entry)
  }

  

  const toggleHotReload = (): void => {
    if (!activePath) return
    if (!hotInfo || !hotInfo.supported) {
      setNotice({ tone: 'error', text: hotInfo?.reason ?? '项目不支持热更新' })
      return
    }
    if (hotEnabled) {
      setHotEnabled(false)
      localStorage.setItem(HOT_KEY, '0')
      void window.personWorkbench.hotReload.stop(activePath)
      setHotStatus(null)
      return
    }
    if (!hotInfo.devtools) {
      if (!window.confirm('项目还没有 spring-boot-devtools。现在添加到 pom.xml？添加后需要重启应用。')) return
      void (async () => {
        try {
          const result = await window.personWorkbench.hotReload.addDevtools(activePath)
          setHotInfo(result.inspection)
          setNotice({ tone: 'ok', text: result.message })
        } catch (error) {
          setNotice({ tone: 'error', text: errorText(error) })
        }
      })()
      return
    }
    setHotEnabled(true)
    localStorage.setItem(HOT_KEY, '1')
  }

  const clearLogs = (): void => {
    const id = server?.id || activeProject?.id
    if (!id || !activePath) return
    void runAction('clear', () => api().request('/server', 'POST', { action: 'clear', id }), '日志已清空').then(
      (ok) => {
        if (ok) clearLogsCache(activePath)
      },
    )
  }


  const openFileMenuAt = (x: number, y: number, target: FileTarget | null): void => {
    if (!root) return
    setFileMenu({
      // 菜单是 fixed 定位；贴边右键时往回收，避免跑出窗口。
      x: Math.max(8, Math.min(x, window.innerWidth - 198)),
      y: Math.max(8, Math.min(y, window.innerHeight - 248)),
      target,
    })
  }

  const openFileMenu = (
    event: ReactMouseEvent<HTMLElement>,
    target: FileTarget | null,
  ): void => {
    openFileMenuAt(event.clientX, event.clientY, target)
  }

  const menuParent = (): string | null => {
    if (!root) return null
    if (!fileMenu?.target) return root
    return fileMenu.target.dir ? fileMenu.target.path : parentPath(fileMenu.target.path)
  }

  const beginCreate = (mode: 'file' | 'folder'): void => {
    const parent = menuParent()
    if (!parent) return
    setFileMenu(null)
    setFilePrompt({ mode, parent, value: '' })
  }

  const protectsRunTarget = (path: string): boolean =>
    (activePath !== null && isPathUnder(activePath, path)) ||
    openPaths.some((item) => isPathUnder(item, path)) ||
    (snapshot?.servers ?? []).some((item) =>
      item.path && !tabClosable(item.status) && isPathUnder(item.path, path),
    )

  const beginRename = (): void => {
    const target = fileMenu?.target
    if (!target) return
    if (target.dir && protectsRunTarget(target.path)) {
      setNotice({ tone: 'error', text: '这个目录正在运行或已打开，先停止并关闭后再重命名' })
      return
    }
    setFileMenu(null)
    setFilePrompt({
      mode: 'rename',
      parent: parentPath(target.path),
      path: target.path,
      directory: target.dir,
      value: target.name,
    })
  }

  const copyFilePath = (path: string): void => {
    setFileMenu(null)
    void window.personWorkbench.clipboard
      .writeText(path)
      .then(() => setNotice({ tone: 'ok', text: '路径已复制' }))
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const revealFile = (path: string): void => {
    setFileMenu(null)
    if (!root) return
    void window.personWorkbench.files
      .reveal(root, path)
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const trashFile = (): void => {
    const target = fileMenu?.target
    if (!root || !target) return
    setFileMenu(null)
    if (target.dir && protectsRunTarget(target.path)) {
      setNotice({ tone: 'error', text: '这个目录正在运行或已打开，先停止并关闭后再删除' })
      return
    }
    if (!window.confirm(`移到回收站？\n${target.path}`)) return
    void window.personWorkbench.files
      .trash(root, target.path)
      .then(async () => {
        if (selected && isPathUnder(selected, target.path)) setSelected(null)
        await refreshDirectory(parentPath(target.path))
        setNotice({ tone: 'ok', text: '已移到回收站' })
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const submitFilePrompt = (event?: { preventDefault: () => void }): void => {
    event?.preventDefault()
    if (!root || !filePrompt || fileBusy) return
    if (filePrompt.mode === 'rename' && filePrompt.directory && filePrompt.path && protectsRunTarget(filePrompt.path)) {
      setNotice({ tone: 'error', text: '这个目录正在运行或已打开，先停止并关闭后再重命名' })
      return
    }
    const name = filePrompt.value.trim()
    if (!name) return
    setFileBusy(true)
    void (async () => {
      try {
        let nextPath: string
        if (filePrompt.mode === 'file') {
          nextPath = await window.personWorkbench.files.createFile(root, filePrompt.parent, name)
        } else if (filePrompt.mode === 'folder') {
          nextPath = await window.personWorkbench.files.createFolder(root, filePrompt.parent, name)
        } else {
          nextPath = await window.personWorkbench.files.rename(
            root,
            filePrompt.path ?? '',
            name,
          )
        }
        const source = filePrompt.path
        setFilePrompt(null)
        if (filePrompt.mode !== 'rename') {
          setExpanded((current) => ({ ...current, [pathKey(filePrompt.parent)]: true }))
        }
        if (source && filePrompt.mode === 'rename') {
          setSelected((current) =>
            current && isPathUnder(current, source)
              ? nextPath + current.slice(source.length)
              : current,
          )
        } else {
          setSelected(nextPath)
        }
        await refreshDirectory(filePrompt.parent)
        setNotice({
          tone: 'ok',
          text:
            filePrompt.mode === 'rename'
              ? '已重命名'
              : filePrompt.mode === 'folder'
                ? '文件夹已创建'
                : '文件已创建',
        })
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
      } finally {
        setFileBusy(false)
      }
    })()
  }

  useEffect(() => {
    if (!fileMenu) return
    const close = (): void => setFileMenu(null)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [fileMenu])

  const renderTree = (entry: DevTreeEntry): ReactNode => (
    <TreeRow
      key={entry.path}
      entry={entry}
      depth={0}
      expanded={expanded}
      pages={pages}
      onLoadMore={loadMore}
      selected={selected}
      onToggle={toggleDir}
      onSelect={setSelected}
      onOpen={(path) => {
        setFocusLine(null)
        // 总览是项目卡片，文件预览属于项目视图；打开文件时切出去，
        // 否则文件页签栏（含「← 项目」）会被总览隐藏，只能关文件才能回去。
          void previewFile(path)
      }}
      onMenu={(event, item) =>
        openFileMenu(event, { path: item.path, name: item.name, dir: item.dir })
      }
    />
  )

  const handleFileViewChange = useCallback(
    (path: string, nextView: FileView) => setFileView(nextView, path),
    [setFileView],
  )
  const handleFileReload = useCallback(
    (path: string) => {
      void previewFile(path)
    },
    [previewFile],
  )
  const handleFileExternal = useCallback(
    (path: string) => {
      void openExternalFile(path)
    },
    [openExternalFile],
  )
  const handleFileEdit = useCallback(() => startFileEditing(), [startFileEditing])
  const handleFileSave = useCallback(() => {
    void saveFileEdits()
  }, [saveFileEdits])

  const finishSideDrag = useCallback((): void => {
    const drag = sideDragRef.current
    if (!drag) return
    sideDragRef.current = null
    if (sideRafRef.current !== null) {
      cancelAnimationFrame(sideRafRef.current)
      sideRafRef.current = null
    }
    onDevSideWidthChange(drag.latest)
    setSideDragging(false)
    document.body.classList.remove('dragging-side')
    const splitter = sideSplitRef.current
    if (splitter?.hasPointerCapture(drag.pointerId)) {
      splitter.releasePointerCapture(drag.pointerId)
    }
  }, [onDevSideWidthChange])

  useEffect(() => {
    const end = (): void => finishSideDrag()
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
      document.body.classList.remove('dragging-side')
    }
  }, [finishSideDrag])

  // 文件树宽度也允许拖；和左/右分栏一样用 pointer capture，避免鼠标
  // 移动到预览 iframe 后事件被网页吃掉。
  const startSideDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    sideDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: devSideWidth,
      latest: devSideWidth,
    }
    setSideDragging(true)
    document.body.classList.add('dragging-side')
  }

  const moveSideDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = sideDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      finishSideDrag()
      return
    }
    drag.latest = Math.max(
      MIN_DEV_SIDE_WIDTH,
      Math.min(maxDevSideWidth, drag.startWidth + event.clientX - drag.startX),
    )
    if (sideRafRef.current !== null) return
    sideRafRef.current = requestAnimationFrame(() => {
      sideRafRef.current = null
      const current = sideDragRef.current
      if (current) onDevSideWidthChange(current.latest)
    })
  }

  // 日志抽屉高度拖动：向上拖变高、向下拖变矮；夹在 96 与「主区高度 - 180」之间，
  // 避免把预览压没。松手后把最终高度存本地，下次打开沿用。
  return (
    <div className="dev-pane">
      <div className="dev-head">
        <span className="dev-title">开发工作台</span>
        <select
          className="dev-select"
          value={root ?? ''}
          onChange={(event) => changeRoot(event.target.value || null)}
          disabled={!workspaceOptions.length}
        >
          <option value="">选择工作区</option>
          {workspaceOptions.map((item) => (
            <option key={`${item.id}:${item.path}`} value={item.path}>
              {item.title || baseName(item.path)}
            </option>
          ))}
        </select>
        <button type="button" onClick={pickFolder} disabled={!port} title="选择一个本地文件夹作为工作区">
          打开文件夹
        </button>
        <button
          type="button"
          onClick={() => {
            void refreshTree()
            reloadWorkspace()
          }}
          disabled={!root}
          title="重新读取目录树、Git 信息和运行状态"
        >
          刷新
        </button>
        <button
          type="button"
          className={`dev-env${environment?.resolved?.blocking || environment?.resolved?.warnings.length ? ' is-warn' : ''}`}
          onClick={() => setEnvOpen(true)}
          title="环境设置：检测/配置 JDK、Maven、本地仓库和 Git"
        >
          环境{environment?.resolved?.blocking ? ' !' : ''}
        </button>
      </div>

      <div className="dev-body">
        <WorkbenchSidebar
          width={devSideWidth}
          root={root}
          treePage={root ? pages.get(pathKey(root)) : undefined}
          onLoadMore={loadMore}
          treeError={treeError}
          query={query}
          onQuery={setQuery}
          searching={searching}
          searchError={searchError}
          searchTruncated={searchTruncated}
          results={results}
          hits={hits}
          selected={selected}
          activeHitLine={focusLine}
          matchCase={matchCase}
          wholeWord={wholeWord}
          regex={regex}
          onToggleMatchCase={() => setMatchCase((v) => !v)}
          onToggleWholeWord={() => setWholeWord((v) => !v)}
          onToggleRegex={() => setRegex((v) => !v)}
          onOpenResult={(item) => {
            setFocusLine(null)
            setSelected(item.path)
            // 搜索/引用打开文件同样属于项目视图，先退出总览再加载文件。
                  void previewFile(item.path)
          }}
          onOpenHit={(item) => {
            const openTab = fileTabs.find((tab) => samePath(tab.path, item.path))
            setSelected(item.path)
                  setPreviewTab('file')
            setActiveFilePath(item.path)
            setFocusLine(item.line)
            // 同一文件已经打开时只切行号，不再重读文件，避免整块闪成「读取文件…」。
            if (!openTab || !openTab.preview) void previewFile(item.path)
          }}
          onResultMenu={(event, item) => {
            event.preventDefault()
            event.stopPropagation()
            openFileMenu(event, {
              path: item.path,
              name: item.rel || item.name || baseName(item.path),
              dir: false,
            })
          }}
          onTreeMenu={(event) => {
            event.preventDefault()
            openFileMenu(event, null)
          }}
          onMenuAt={(x, y) => openFileMenuAt(x, y, null)}
          renderTree={renderTree}
          serverSlot={publishHost ? <ServerPanel host={publishHost} activePath={activePath} /> : null}
        />

        <div
          ref={sideSplitRef}
          className="dev-side-splitter"
          onPointerDown={startSideDrag}
          onPointerMove={moveSideDrag}
          onPointerUp={finishSideDrag}
          onPointerCancel={finishSideDrag}
          onLostPointerCapture={finishSideDrag}
          onDoubleClick={() => onDevSideWidthChange(Math.min(maxDevSideWidth, DEFAULT_LAYOUT.devSideWidth))}
        />

        <section className="dev-main">
          <div className="dev-open-tabs">
            <button
              type="button"
              className={previewTab === 'app' ? 'is-active' : ''}
              title="项目卡片"
              onClick={() => setPreviewTab('app')}
            >
              项目
            </button>
            <button
              type="button"
              className={previewTab === 'record' ? 'is-active' : ''}
              aria-pressed={previewTab === 'record'}
              title="查看当前工作区的开发记录"
              disabled={!root}
              onClick={() => {
                setRecordProject(null)
                setPreviewTab('record')
              }}
            >
              开发记录
            </button>
            {fileTabs.map((tab) => {
                const dirty =
                  tab.editing &&
                  tab.preview?.kind === 'text' &&
                  tab.draft !== (tab.preview.text ?? '')
                const active = previewTab === 'file' && samePath(tab.path, activeFilePath)
                return (
                  <div
                    key={tab.path}
                    className={`dev-open-file-tab${active ? ' is-active' : ''}`}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      setTabMenu({
                        x: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)),
                        y: Math.max(8, Math.min(event.clientY, window.innerHeight - 150)),
                        path: tab.path,
                      })
                    }}
                  >
                    <button
                      type="button"
                      className="dev-open-file-name"
                      title={tab.path}
                      onClick={() => {
                        setFocusLine(null)
                        setActiveFilePath(tab.path)
                        setPreviewTab('file')
                      }}
                    >
                      <svg
                        className="dev-open-file-icon"
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path d="M7 3h7l5 5v13H7z" />
                      </svg>
                      {tab.preview?.name ?? baseName(tab.path)}
                      {dirty ? (
                        <span className="dev-file-dirty" title="有未保存的修改">
                          {' '}
                          ●
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="dev-open-file-close"
                      title="关闭文件预览"
                      onClick={() => closeFileTab(tab.path)}
                    >
                      ×
                    </button>
                  </div>
                )
              })}
              {codeFlowItems.length > 0 ? (
                <button
                  type="button"
                  className={`dev-editflow-toggle${codeFlowVisible ? ' is-active' : ''}${
                    codeFlowItems.some((item) => item.status === 'writing') ? ' is-busy' : ''
                  }`}
                  onClick={() => (codeFlowVisible ? dismissCodeFlow() : showCodeFlow())}
                  aria-expanded={codeFlowVisible}
                  title={codeFlowVisible ? '收起编辑流' : '查看 AI 修改的文件与具体行'}
                >
                  <svg
                    className="dev-editflow-icon"
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M8 6l-5 6 5 6" />
                    <path d="M16 6l5 6-5 6" />
                    <path d="M13.5 4l-3 16" />
                  </svg>
                  <span>编辑流</span>
                  {codeFlowItems.some((item) => item.status === 'writing') ? (
                    <i className="dev-editflow-dot" aria-hidden="true" />
                  ) : null}
                  <span className="dev-op-count">{codeFlowItems.length}</span>
                </button>
              ) : null}
            </div>

          <div className={`dev-app-view${previewTab !== 'app' ? ' is-hidden' : ''}`}>
            <div className="dev-card-stage">
              <ProjectOverview
                root={root}
                items={targetOptions}
                activePath={activePath}
                busy={busy}
                envFor={envFor}
                runningBuildPaths={runningBuildPaths}
                hotPath={activePath}
                hotEnabled={hotEnabled}
                serverForPath={serverForPath}
                onOpen={(path) => openProject(path)}
                onRecord={(path) => {
                  setRecordProject(root && samePath(path, root) ? null : path)
                  setPreviewTab('record')
                }}
                onStart={(path, keepView) => startTarget(path, { keepView })}
                onStop={(path) => stopProject(path)}
                onBuild={(path) => {
                  setActivePath(path)
                  setLogTab('build')
                  buildProjectAt(path)
                }}
                onMaven={(path, goal: MavenGoal) => {
                  setActivePath(path)
                  setLogTab('task')
                  mavenGoalAt(path, goal)
                }}
                onPreview={openPreviewAt}
                // 多服务面板里的单服务预览：直接开该服务的地址，不再按项目根端口推算。
                onPreviewService={(path, url) => {
                  if (!url) return
                  openProject(path)
                  if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
                  setPreviewEnded(false)
                  setPreviewOpen({ path, url, mode: 'web' })
                  setView('preview')
                }}
                onGit={(path) => {
                  setActivePath(path)
                  setGitPath(path)
                }}
                onHot={(path) => {
                  if (!samePath(path, activePath ?? '')) {
                    setActivePath(path)
                    setNotice({ tone: 'ok', text: '已切换到该项目，再点一次热更新开启' })
                    return
                  }
                  toggleHotReload()
                }}
                onTerminal={openTerminalAt}
                onPickFolder={pickFolder}
                onPickProject={() => {
                  void pickProject().then((item) => {
                    if (item) openProjectConfig(projectForPath(item.path) ?? item)
                  })
                }}
                onConfig={openProjectConfig}
                onRefresh={rescanWorkspace}
              />
              {codeFlowVisible ? (
                <CodeStream items={codeFlowItems} onDismiss={dismissCodeFlow} onClear={clearCodeFlow} />
              ) : null}
            </div>

            <div
              ref={drawerRef}
              className={`dev-drawer${logDragging ? ' is-resizing' : ''}${logCollapsed ? ' is-collapsed' : ''}`}
              style={logCollapsed ? undefined : { flexBasis: logHeight }}
            >
              {/* 抽屉顶部拖动条：上下拖改日志高度，预览区随之伸缩。 */}
              <div
                className="dev-drawer-resize"
                title="拖动调整日志高度"
                onPointerDown={startLogDrag}
                onPointerMove={moveLogDrag}
                onPointerUp={finishLogDrag}
                onPointerCancel={finishLogDrag}
                onLostPointerCapture={finishLogDrag}
              />
              <div className="dev-logtabs">
                <button
                  type="button"
                  className={`dev-ltab${logTab === 'run' ? ' is-on' : ''}`}
                  onClick={() => setLogTab('run')}
                >
                  运行日志<span className="dev-ln">{logs.length}</span>
                </button>
                <button
                  type="button"
                  className={`dev-ltab${logTab === 'build' ? ' is-on' : ''}`}
                  onClick={() => setLogTab('build')}
                >
                  构建日志<span className="dev-ln">{buildLogs.length}</span>
                </button>
                {showMavenLog ? (
                  <button
                    type="button"
                    className={`dev-ltab${logTab === 'task' ? ' is-on' : ''}`}
                    onClick={() => setLogTab('task')}
                  >
                    Maven<span className="dev-ln">{taskOutputLogs.length}</span>
                  </button>
                ) : null}
                {terminalSessionsForActive.length ? (
                  <button
                    type="button"
                    className={`dev-ltab${logTab === 'terminal' ? ' is-on' : ''}`}
                    onClick={() => setLogTab('terminal')}
                  >
                    终端<span className="dev-ln">{terminalSessionsForActive.length}</span>
                  </button>
                ) : null}
                <span className="dev-spacer" />
                <span className={`dev-log-state is-${server?.status ?? 'stopped'}`}>
                  {serverLabel(server?.status)}
                </span>
                <button
                  type="button"
                  className="dev-log-clear"
                  onClick={clearLogs}
                  disabled={logTab !== 'run' || !server || Boolean(busy)}
                >
                  清空
                </button>
                <button
                  type="button"
                  className="dev-log-toggle"
                  onClick={toggleLogCollapsed}
                  title={logCollapsed ? '展开日志' : '收起日志'}
                  aria-label={logCollapsed ? '展开日志' : '收起日志'}
                  aria-expanded={!logCollapsed}
                >
                  <svg
                    className={`dev-log-toggle-icon${logCollapsed ? ' is-collapsed' : ''}`}
                    viewBox="0 0 16 16"
                    width="12"
                    height="12"
                    aria-hidden="true"
                  >
                    <path
                      d="M4 6l4 4 4-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>{logCollapsed ? '展开' : '收起'}</span>
                </button>
              </div>
              <div className="dev-drawer-body">
                {logTab === 'terminal' ? (
                  <LocalTerminalPanel
                    path={activePath}
                    sessions={terminalSessions}
                    activeId={activeTerminalId}
                    onSelect={setActiveTerminalId}
                    onCreate={(path) => {
                      void createTerminal(path)
                        .then((session) => setActiveTerminalId(session.id))
                        .catch((error) =>
                          setNotice({ tone: 'error', text: errorText(error) }),
                        )
                    }}
                    onClose={(id) => {
                      closeTerminal(id)
                    }}
                    subscribe={subscribeTerminal}
                    subscribeExit={subscribeTerminalExit}
                  />
                ) : (
                  <LogView logs={visibleLogs} logsRef={logsRef} onLogsScroll={onLogsScroll} />
                )}
              </div>
            </div>
          </div>
          <div className={`dev-file-stack${previewTab !== 'file' ? ' is-hidden' : ''}`}>
            {fileTabs.map((tab) => (
              <FileTabPane
                key={tab.path}
                tab={tab}
                root={root}
                active={previewTab === 'file' && samePath(tab.path, activeFilePath)}
                focusLine={focusLine}
                onViewChange={handleFileViewChange}
                onEdit={handleFileEdit}
                onCancelEdit={cancelFileEditing}
                onSave={handleFileSave}
                onDraftChange={updateFileDraft}
                onReload={handleFileReload}
                onExternal={handleFileExternal}
              />
            ))}
          </div>
          {previewTab === 'record' && recordScope && (
            <DevelopmentRecord
              key={recordScope}
              root={recordScope}
              online={Boolean(port)}
              onBack={recordProject ? () => setRecordProject(null) : undefined}
              openSession={(id) => {
                // 会话 cwd 就是 recordScope（项目或工作区），映射到同一个键，
                // 下次打开这个项目/工作区时才能恢复刚才的会话。
                setDevSessionForRoot(recordScope, id)
                onOpenSession(id)
              }}
            />
          )}
        </section>
      </div>

      {sideDragging ? (
        <div
          className="drag-shield"
          onPointerMove={moveSideDrag}
          onPointerUp={finishSideDrag}
          onPointerCancel={finishSideDrag}
        />
      ) : null}

      {gitPath && gitPath === activePath ? (
        <GitDialog key={gitPath} path={gitPath} paths={openPaths} onPath={p => { setGitPath(p); setActivePath(p) }} onClose={() => setGitPath(null)} />
      ) : null}

      {previewOpen ? (
        <PreviewModal
          path={previewOpen.path}
          url={previewOpen.url}
          initialMode={previewOpen.mode}
          status={previewOpen.sessionId ? (previewEnded ? 'completed' : 'verifying') : undefined}
          onClose={() => {
            if (previewCloseTimer.current) clearTimeout(previewCloseTimer.current)
            setPreviewEnded(false)
            setPreviewOpen(null)
            previewOpenRequestRef.current = null
          }}
          onGuest={registerPreviewGuest}
        />
      ) : null}

      {tabMenu ? (
        <FileTabMenu
          menu={tabMenu}
          tabs={fileTabs}
          onClose={closeFileTabs}
          onDismiss={() => setTabMenu(null)}
        />
      ) : null}

      {fileMenu ? (
        <FileContextMenu
          menu={fileMenu}
          root={root}
          onDismiss={() => setFileMenu(null)}
          actions={{
            createFile: () => beginCreate('file'),
            createFolder: () => beginCreate('folder'),
            openExternal: (path) => void openExternalFile(path),
            rename: beginRename,
            trash: trashFile,
            reveal: revealFile,
            copyPath: copyFilePath,
            refresh: () => void refreshTree(),
          }}
        />
      ) : null}

      {projectConfig ? (
        <ProjectConfigDialog
          config={projectConfig}
          saving={projectSaving}
          onChange={setProjectConfig}
          onClose={() => setProjectConfig(null)}
          onSave={() => void saveProjectConfig()}
        />
      ) : null}

      {filePrompt ? createPortal(
        <div
          className="file-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setFilePrompt(null)
          }}
        >
          <form
            className="file-dialog"
            onSubmit={submitFilePrompt}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setFilePrompt(null)
            }}
          >
            <div className="file-dialog-title">
              {filePrompt.mode === 'file'
                ? '新建文件'
                : filePrompt.mode === 'folder'
                  ? '新建文件夹'
                  : '重命名'}
            </div>
            <input
              autoFocus
              value={filePrompt.value}
              onChange={(event) => setFilePrompt({ ...filePrompt, value: event.target.value })}
              placeholder="名称"
              aria-label="名称"
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
            <div className="file-dialog-actions">
              <button type="button" onClick={() => setFilePrompt(null)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={!filePrompt.value.trim() || fileBusy}>
                {fileBusy ? '处理中…' : '确定'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      ) : null}

      {envOpen ? (
        <EnvironmentDialog
          projectPath={activePath ?? root}
          onClose={() => setEnvOpen(false)}
          onChanged={() => {
            void loadEnvironment(activePath ?? root, true)
          }}
        />
      ) : null}

      {notice ? (
        <div className={`dev-toast ${notice.tone}`} onDoubleClick={() => setNotice(null)}>
          {notice.text}
        </div>
      ) : null}
    </div>
  )
}
