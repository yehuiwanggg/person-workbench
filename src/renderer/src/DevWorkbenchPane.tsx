import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as QRCode from 'qrcode'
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
import { GitDialog } from './GitDialog'
import { EnvironmentDialog } from './EnvironmentDialog'
import { H5_DEVICES, h5DeviceLabel, isLoopbackUrl, toPhoneUrl } from '../../shared/h5-devices'
import { DEFAULT_LAYOUT, MIN_DEV_SIDE_WIDTH } from '../../shared/layout'
import type { RootSwitchRequest } from '../../shared/session-center'

import type { EnvironmentState } from '../../shared/environment'
import type { HotReloadInspection, HotReloadStatus } from '../../shared/hot-reload'
import { syntaxLanguageFor } from '../../shared/file-preview'
import type {
  DevDeploy,
  DevJob,
  DevRunnable,
  DevScanResponse,
  DevSessionCreateResponse,
  DevStateSnapshot,
  DevTreeEntry,
  DevTreeResponse,
  DevWorkspace,
  DevWorkspacesResponse,
  DevContextResponse,
  MavenGoal,
} from '../../shared/dev-workbench'


// common 包已包含大部分前端/后端语言，这里补常见但不在 common 里的几种。
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('dos', dos)
hljs.registerLanguage('dockerfile', dockerfile)
hljs.registerLanguage('groovy', groovy)

import { TreeRow } from './components/TreeRow'
import { PublishPanel } from './components/PublishPanel'
import { FileContextMenu, FileTabMenu } from './components/ContextMenu'
import { LogView, WorkbenchPreviewBody } from './components/WorkbenchPreviewBody'
import { CodeStream } from './components/CodeStream'
import { useCodeFlow } from './hooks/useCodeFlow'
import { ServiceStatusPanel } from './components/ServiceStatusPanel'
import { WorkbenchSidebar } from './components/WorkbenchSidebar'
import { FilePreview } from './components/FilePreview'
import { ProjectConfigDialog } from './components/ProjectConfigDialog'
import { ProjectOverview } from './components/ProjectOverview'
import { LocalTerminalPanel } from './components/LocalTerminalPanel'
import { useLocalTerminals } from './hooks/useLocalTerminals'
import {
  ACTIVE_KEY,
  api,
  baseName,
  collectRunnable,
  errorText,
  escapeCodeHtml,

  HISTORY_KEY,
  HOT_KEY,
  isPathUnder,
  MAX_OPEN_TABS,
  parentPath,
  readSessionMap,
  relativeLabel,
  ROOT_KEY,
  samePath,
  SESSION_KEY,
  serverLabel,
  sessionKey,
  tabClosable,
} from './lib/dev-workbench-ui'
import type {
  FileMenuState,
  FilePromptState,
  FileTarget,
} from './lib/dev-workbench-ui'
import { useWorkbenchPreview } from './hooks/useWorkbenchPreview'
import { useWorkbenchTree } from './hooks/useWorkbenchTree'
import { useWorkbenchFiles } from './hooks/useWorkbenchFiles'
import { useWorkbenchLogs } from './hooks/useWorkbenchLogs'
import { useWorkbenchState } from './hooks/useWorkbenchState'
import { useWorkbenchProjects } from './hooks/useWorkbenchProjects'
import { useWorkbenchActions } from './hooks/useWorkbenchActions'
import { useWorkbenchWorkspace } from './hooks/useWorkbenchWorkspace'
import { useWorkbenchSearch } from './hooks/useWorkbenchSearch'


// 运行类按钮的行内转圈：构建/启动/clean/install 执行期间给一个明确的进行中反馈。
function BusySpin(): ReactElement {
  return <span className="dev-btn-spin" aria-hidden="true" />
}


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
    setRecentRoots,
    activePath,
    setActivePath,
    openPaths,
    setOpenPaths,
    openPathsRef,
    addTab,
    closeTab,
  } = useWorkbenchWorkspace()
  const handledRootRequestRef = useRef(0)
  const [workspaces, setWorkspaces] = useState<DevWorkspace[]>([])
  // SSE 事件只做“该刷新了”的提醒，真正的状态仍以 /state、/logs 的返回为准。
  const serverIdRef = useRef<string | null>(null)
  const refreshLogsRef = useRef<() => void>(() => {})
  const { snapshot, setSnapshot, scan, setScan, refreshState } =
    useWorkbenchState(port, serverIdRef, refreshLogsRef)
  const [environment, setEnvironment] = useState<EnvironmentState | null>(null)
  const [envOpen, setEnvOpen] = useState(false)
  const [gitPath, setGitPath] = useState<string | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
  // 项目选择菜单的位置：跟随触发按钮，用 portal 渲染，避免被 tab 区的横向滚动裁掉。
  const [pickMenu, setPickMenu] = useState<{ x: number; y: number } | null>(null)
  const [qrUrl, setQrUrl] = useState('')
  const [qrImage, setQrImage] = useState('')
  const [qrError, setQrError] = useState('')
  const [qrBusy, setQrBusy] = useState(false)
  const [qrCopied, setQrCopied] = useState(false)

  // 菜单是 fixed 定位的 portal：Esc、窗口尺寸变化或滚动都会让它错位，直接关掉。
  useEffect(() => {
    if (!pickMenu) return
    const close = () => setPickMenu(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [pickMenu])
  const {
    tree,
    setTree,
    treeError,
    setTreeError,
    expanded,
    setExpanded,
    selected,
    setSelected,
    refreshTree,
    loadDir,
    resetTree,
  } = useWorkbenchTree(root, port)
  const [previewTab, setPreviewTab] = useState<'app' | 'file'>('app')
  // 从搜索命中打开文件时记下行号，编辑器滚到那一行并在标题栏提示。
  const [focusLine, setFocusLine] = useState<number | null>(null)
  const [fileMenu, setFileMenu] = useState<FileMenuState | null>(null)
  const [filePrompt, setFilePrompt] = useState<FilePromptState | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const { query, setQuery, results, setResults, hits, searching, matchCase, setMatchCase, wholeWord, setWholeWord, regex, setRegex } = useWorkbenchSearch(root, port)
  const [reloadKey, setReloadKey] = useState(0)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const {
    fileTabs,
    setFileTabs,
    activeFilePath,
    setActiveFilePath,
    tabMenu,
    setTabMenu,
    filePreviewPath,
    filePreview,
    filePreviewLoading,
    filePreviewError,
    fileEditing,
    fileDraft,
    fileSaving,
    fileSaveError,
    fileDirty,
    fileView,
    setFileView,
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
  const [overview, setOverview] = useState(true)
  // 底部日志抽屉当前页：运行/构建/Maven/终端。默认跟运行日志。
  const [logTab, setLogTab] = useState<'run' | 'build' | 'task' | 'terminal'>('run')
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null)
  const {
    sessions: terminalSessions,
    create: createTerminal,
    close: closeTerminal,
    subscribe: subscribeTerminal,
    subscribeExit: subscribeTerminalExit,
  } = useLocalTerminals()
  // 底部日志抽屉高度可拖；记在 localStorage，重开应用保持上次高度。
  const [logHeight, setLogHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('person-workbench.log-height'))
      return Number.isFinite(saved) && saved >= 96 ? saved : 168
    } catch {
      return 168
    }
  })
  // 日志抽屉折叠状态：折叠只留一行页签，点 +/− 展开收起，记在本地。
  const [logCollapsed, setLogCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('person-workbench.log-collapsed') === '1'
    } catch {
      return false
    }
  })
  const toggleLogCollapsed = (): void => {
    setLogCollapsed((current) => {
      const next = !current
      try {
        localStorage.setItem('person-workbench.log-collapsed', next ? '1' : '0')
      } catch {
        // 本地存储不可用时只影响记忆，不影响折叠本身。
      }
      return next
    })
  }
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const logDragRef = useRef<{
    pointerId: number
    startY: number
    startHeight: number
    latest: number
  } | null>(null)
  const [logDragging, setLogDragging] = useState(false)
  const [taskJobId, setTaskJobId] = useState<string | null>(null)
  const [taskTabActive, setTaskTabActive] = useState(false)
  const taskAutoOpenedRef = useRef<string | null>(null)
  const taskLogsStickRef = useRef(true)
  // 启动时还没有预览地址的项目先停在日志页，等 Host 报出 URL 再切预览。
  const autoPreviewPathRef = useRef<string | null>(null)
  // TODO(待删候选): skipBuild 只服务「部署时跳过构建」，部署功能观察后若确认不要，一起删。
  const [skipBuild, setSkipBuild] = useState(false)
  const [hotInfo, setHotInfo] = useState<HotReloadInspection | null>(null)
  const [hotEnabled, setHotEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HOT_KEY) === '1'
    } catch {
      return false
    }
  })
  const [hotStatus, setHotStatus] = useState<HotReloadStatus | null>(null)
  const [sideDragging, setSideDragging] = useState(false)
  const sideSplitRef = useRef<HTMLDivElement | null>(null)
  const sideDragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    latest: number
  } | null>(null)
  const sideRafRef = useRef<number | null>(null)

  // 路径 → DSH sessionId。只做“这个目录上次聊过哪条会话”的本地记忆；
  // 不写 DSH 的 workspace，避免用户还要在 DSH 里手动同步建项目。
  const initialSessionMap = useMemo(readSessionMap, [])
  const sessionMapRef = useRef<Record<string, string>>(initialSessionMap)
  const onOpenSessionRef = useRef(onOpenSession)
  const onRootChangeRef = useRef(onRootChange)
  const linkingRef = useRef<string | null>(null)

  useEffect(() => {
    onOpenSessionRef.current = onOpenSession
  }, [onOpenSession])

  useEffect(() => {
    onRootChangeRef.current = onRootChange
  }, [onRootChange])

  useEffect(() => {
    onRootChangeRef.current(root)
  }, [root])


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

  useEffect(() => {
    if (!port) {
      setWorkspaces([])
      setRoot(null)
      setSnapshot(null)
      setTree(null)
      setTreeError(null)
      return
    }
    let alive = true
    void (async () => {
      const [workspaceResult, contextResult] = await Promise.all([
        api()
          .request<DevWorkspacesResponse>('/workspaces')
          .catch(() => null),
        api()
          .request<DevContextResponse>('/context')
          .catch(() => null),
      ])
      if (!alive) return
      setWorkspaces(workspaceResult?.workspaces ?? [])
      const saved = localStorage.getItem(ROOT_KEY)
      const next =
        saved ||
        contextResult?.root ||
        contextResult?.directory ||
        workspaceResult?.workspaces?.[0]?.path ||
        null
      setRoot(next)
    })()
    return () => {
      alive = false
    }
  }, [port, setTree, setTreeError, setSnapshot, setRoot])

  useEffect(() => {
    if (!root || !port) return
    let alive = true
    localStorage.setItem(ROOT_KEY, root)
    // 记录最近打开过的目录。项目本身不是 DSH workspace，只靠 /workspaces
    // 无法让它在切走之后继续留在下拉里；最近目录是独立于工作区名单的。
    setRecentRoots((current) => {
      const next = [root, ...current.filter((item) => !samePath(item, root))].slice(0, 8)
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
      } catch {
        // localStorage 写满时不影响当前选择，最多丢历史。
      }
      return next
    })
    resetTree()
    setResults(null)
    setQuery('')
    setGitPath(null)
    setNotice(null)
    setScan(null)

    void (async () => {
      try {
        // addWorkspace 对同一路径是幂等的；这样即使还没在插件里打开过这个目录，
        // 下面的 build/deploy/server 也能按 path 直接找到项目。
        await api().request('/workspace', 'POST', { action: 'add', path: root })
        const [treeResult, stateResult, scanResult] = await Promise.all([
          api().request<DevTreeResponse>(`/tree?path=${encodeURIComponent(root)}&depth=3`),
          api().request<DevStateSnapshot>('/state'),
          api()
            .request<DevScanResponse>(`/scan?path=${encodeURIComponent(root)}`)
            .catch(() => null),
        ])
        if (!alive) return
        setTree(treeResult.tree.entries)
        setSnapshot(stateResult)
        setScan(scanResult)
        const rootProject = stateResult.projects?.find((item) => samePath(item.path, root))
        const runnable = collectRunnable(root, rootProject, scanResult)
        const savedActive = localStorage.getItem(ACTIVE_KEY)
        const preferred =
          runnable.find((item) => samePath(item.path, savedActive)) ??
          runnable.find((item) => samePath(item.path, root)) ??
          runnable[0]
        // 切目录时不要把已经打开的 tab 踢掉；只有当前目标不属于任何 tab
        // 且不是新目录的默认目标时，才回到默认目标。
        setActivePath((current) => {
          const inTabs = Boolean(current && openPathsRef.current.some((item) => samePath(item, current)))
          if (current && (inTabs || samePath(current, preferred?.path) || samePath(current, root))) {
            return current
          }
          const stored = localStorage.getItem(ACTIVE_KEY)
          if (stored && openPathsRef.current.some((item) => samePath(item, stored))) return stored
          if (openPathsRef.current.length) return openPathsRef.current[0]
          return preferred?.path ?? root
        })
      } catch (error) {
        if (alive) setTreeError(errorText(error))
      }
    })()

    return () => {
      alive = false
    }
  }, [root, port, reloadKey, resetTree, setTree, setTreeError, setSnapshot, setScan, openPathsRef, setActivePath, setRecentRoots, setQuery, setResults])

  useEffect(() => {
    if (!port) return
    if (!activePath) return
    let alive = true
    void (async () => {
      try {
        await api().request('/workspace', 'POST', { action: 'add', path: activePath })
        const next = await api().request<DevStateSnapshot>('/state')
        if (alive) setSnapshot(next)
      } catch {
        // 目标还不能登记时先保持目录状态，启动动作会给出具体原因。
      }
    })()
    return () => {
      alive = false
    }
  }, [activePath, port, setSnapshot])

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

  // 会话中心可能在壳层直接改当前项目的映射（新建/打开历史会话）。Pane 内部缓存是
  // 初始化时读的，不刷新就会在切回开发 tab 时把右栏抢回旧会话。
  useEffect(() => {
    if (!root) return
    const key = sessionKey(root)
    const stored = readSessionMap()[key]
    if (stored && stored !== sessionMapRef.current[key]) {
      sessionMapRef.current = { ...sessionMapRef.current, [key]: stored }
    }
  }, [active, root])

  // 左栏选中的工作区根目录才对应右侧聊天；预览目标（activePath）只是启动/构建的作用对象，
  // 不能因为它自动选到某个子目录就把聊天工作区也切过去。
  useEffect(() => {
    // 非开发工作台时不碰右侧聊天：设计/记忆 tab 有自己的会话，
    // 这里继续跑会把用户刚切过去的会话又抢回开发目录。
    if (!active || !root || !port) return
    const key = sessionKey(root)
    const existing = sessionMapRef.current[key]
    if (existing) {
      onOpenSessionRef.current(existing)
      return
    }
    if (linkingRef.current === key) return
    linkingRef.current = key
    let alive = true
    // 工作区切换后等 300ms 再建，避免连续切换时建出一串空会话。
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const created = await api().request<DevSessionCreateResponse>('/session', 'POST', {
            path: root,
          })
          if (!alive || !created?.sessionId) return
          const next = { ...sessionMapRef.current, [key]: created.sessionId }
          sessionMapRef.current = next
          try {
            localStorage.setItem(SESSION_KEY, JSON.stringify(next))
          } catch {
            // localStorage 写满时只丢映射，不阻断这次聊天。
          }
          onOpenSessionRef.current(created.sessionId)
        } catch (error) {
          if (alive) setNotice({ tone: 'error', text: `聊天关联失败：${errorText(error)}` })
        } finally {
          if (linkingRef.current === key) linkingRef.current = null
        }
      })()
    }, 300)
    return () => {
      alive = false
      window.clearTimeout(timer)
      if (linkingRef.current === key) linkingRef.current = null
    }
  }, [root, port, active])


  const {
    activeProject,
    targetOptions,
    activeTarget,
    server,
    serverForPath,
    projectForPath,
    serverStatusForPath,
    isMiniprogram,
    isMaven,
    activeBuildCommand,
    targets,
    running,
    starting,
  } = useWorkbenchProjects({ snapshot, scan, root, activePath })
  const {
    logs,
    logsRef,
    onLogsScroll,
    clearLogs: clearLogsCache,
    resetFollow,
    refreshLogs,
  } = useWorkbenchLogs(activePath, server, port, view)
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

  const activeHotStatus =
    hotStatus && activePath && samePath(hotStatus.path, activePath) ? hotStatus : null
  const hotPhase = hotEnabled ? activeHotStatus?.phase ?? 'off' : 'off'
  const hotTitle = !hotInfo
    ? '正在检查项目'
    : !hotInfo.supported
      ? hotInfo.reason ?? '项目不支持热更新'
      : !hotInfo.devtools
        ? '项目缺少 spring-boot-devtools，点击添加'
        : !running
          ? '启动应用后监听源码变更'
          : activeHotStatus?.message ?? '运行中监听源码变更'
  const previewUrl = isMiniprogram
    ? ''
    : server?.url ||
      (activeProject?.detected?.port
        ? `http://127.0.0.1:${activeProject.detected.port}/`
        : activeTarget?.port
          ? `http://127.0.0.1:${activeTarget.port}/`
          : '')
  const hasPreview = !isMiniprogram && running && Boolean(previewUrl)
  // 纯后端/接口服务（FastAPI、Flask、Django、Spring、Java/Go 等）没有网页可预览，
  // 用服务状态卡代替空白/JSON 预览；接口清单不展示，只留运行状态与关键指标。
  // server 未启动时也要认得类型：依次退回项目探测结果、可运行项目条目、启动命令关键字。
  const runnable = targetOptions.find((item) => samePath(item.path, activePath ?? ''))
  const runCommand = server?.command || runnable?.devCommand || activeProject?.detected?.devCommand || ''
  const apiFramework = (
    server?.framework ||
    activeProject?.detected?.framework ||
    runnable?.framework ||
    ''
  ).toLowerCase()
  const apiKind = (
    server?.kind ||
    activeProject?.detected?.kind ||
    runnable?.kind ||
    ''
  ).toLowerCase()
  const isApiService =
    ['fastapi', 'flask', 'django', 'spring', 'springboot', 'spring-boot'].includes(apiFramework) ||
    ['python', 'java', 'go', 'dotnet'].includes(apiKind) ||
    /spring-boot|springframework|uvicorn|gunicorn|flask\s+run|manage\.py|dotnet\s+run/.test(runCommand)
  // 状态卡上的框架名按用户能看懂的说法显示（maven 工程跑 spring-boot:run 就写 Spring Boot）。
  const apiFrameworkLabel = /spring-boot|springframework/.test(runCommand)
    ? 'Spring Boot'
    : apiFramework === 'fastapi'
      ? 'FastAPI'
      : apiFramework === 'flask'
        ? 'Flask'
        : apiFramework === 'django'
          ? 'Django'
          : apiFramework || apiKind || ''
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
      setTaskTabActive(false)
      setOverview(false)
      setActivePath(path)
      autoPreviewPathRef.current = null
      setView(previewKnownFor(path) ? 'preview' : 'logs')
    },
    [previewKnownFor, setOpenPaths, setActivePath, setView],
  )
  useEffect(() => {
    const pending = autoPreviewPathRef.current
    // 只切当前应用，避免上一个项目迟到的 URL 把新 tab 拽走。
    if (!pending || !previewUrl || !activePath || !samePath(pending, activePath)) return
    autoPreviewPathRef.current = null
    resetFollow()
    setView('preview')
  }, [previewUrl, activePath, resetFollow])
  // 小程序没有网页可预览，切过去时直接落到日志，避免停在空预览页。
  useEffect(() => {
    if (!isMiniprogram) return
    autoPreviewPathRef.current = null
    if (view !== 'logs') setView('logs')
  }, [isMiniprogram, view])
  // 给 iframe 一个跟“这次运行”绑定的 key：切 tab / 重启服务时 React 会换掉
  // 整个 iframe，旧页面立即消失；否则浏览器会一直显示上一个项目的画面，
  // 直到新地址响应，用户会以为串台了。
  const {
    previewMode,
    setPreviewMode,
    h5Device,
    setH5Device,
    h5PreviewScale,
    h5FrameWidth,
    h5FrameHeight,
    previewStage,
    previewStageRef,
    previewWebviewRef,
    previewError,
    previewLoading,
    handlePreviewGuest,
    handlePreviewError,
    handlePreviewLoading,
    refreshPreview,
    openPreviewDevtools,
  } = useWorkbenchPreview(activePath, hasPreview, view)

  const openPreviewExternal = useCallback((): void => {
    if (!previewUrl) return
    void window.personWorkbench.preview
      .external(previewUrl)
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }, [previewUrl])

  // 卡片/总览上的终端入口：项目已有终端就切过去，没有才新建。
  // 终端页签属于底部抽屉，打开时同时展开抽屉并保持当前项目。
  const openTerminalAt = useCallback(
    (path: string): void => {
      openProject(path)
      setLogCollapsed(false)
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
    [createTerminal, openProject, terminalSessions],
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
    if (!overview) return
    const current = root
      ? targetOptions.filter((item) => isPathUnder(item.path, root))
      : targetOptions
    if (!current.length) return
    if (activePath && current.some((item) => samePath(item.path, activePath))) return
    setActivePath(current[0].path)
  }, [activePath, overview, root, setActivePath, targetOptions])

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

  const qrLoopback = isLoopbackUrl(previewUrl)
  const openPhoneAccess = useCallback(async (): Promise<void> => {
    if (!previewUrl) return
    setQrOpen(true)
    setQrBusy(true)
    setQrImage('')
    setQrError('')
    setQrCopied(false)
    setQrUrl('')
    try {
      const lanAddress = await window.personWorkbench.network.lanAddress()
      const phoneUrl = toPhoneUrl(previewUrl, lanAddress)
      setQrUrl(phoneUrl)
      const image = await QRCode.toDataURL(phoneUrl, {
        width: 240,
        margin: 1,
        color: { dark: '#1f2d26', light: '#ffffff' },
      })
      setQrImage(image)
    } catch (error) {
      setQrError(error instanceof Error ? error.message : String(error))
    } finally {
      setQrBusy(false)
    }
  }, [previewUrl])

  const copyQrUrl = useCallback(async (): Promise<void> => {
    if (!qrUrl) return
    try {
      await window.personWorkbench.clipboard.writeText(qrUrl)
      setQrCopied(true)
      setQrError('')
      window.setTimeout(() => setQrCopied(false), 1500)
    } catch {
      setQrError('复制失败，请手动选中地址')
    }
  }, [qrUrl])

  useEffect(() => {
    if (!qrOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setQrOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [qrOpen])

  const lastBuild = useMemo<DevJob | null>(() => {
    if (!activePath) return null
    return (
      snapshot?.jobs?.find(
        (item) =>
          item.kind === 'build' &&
          !item.goal &&
          samePath(item.path, activePath),
      ) ?? null
    )
  }, [snapshot, activePath])
  const lastDeploy = useMemo<DevDeploy | null>(() => {
    if (!activePath) return null
    return snapshot?.deploys?.find((item) => samePath(item.path, activePath)) ?? null
  }, [snapshot, activePath])
  const taskJob = useMemo<DevJob | null>(() => {
    if (!taskJobId) return null
    return snapshot?.jobs?.find((item) => item.id === taskJobId) ?? null
  }, [snapshot, taskJobId])
  // Maven 单独一条日志线：taskJob 是当前打开的 Maven job，切项目后仍按路径查找最近一次。
  const lastMavenJob = useMemo<DevJob | null>(() => {
    if (!activePath) return null
    return (
      snapshot?.jobs?.find(
        (item) => Boolean(item.goal) && samePath(item.path, activePath),
      ) ?? null
    )
  }, [snapshot, activePath])
  const mavenJob = taskJob?.goal ? taskJob : lastMavenJob
  const buildRunning = lastBuild?.status === 'running'
  // 底部抽屉三个 tab 各自的日志源：运行=服务输出，构建=最近一次普通构建，Maven=最近一次 Maven job。
  const buildLogs = useMemo(
    () => (lastBuild?.output ? lastBuild.output.split(/\r?\n/) : []),
    [lastBuild?.output],
  )
  const taskOutputLogs = useMemo(
    () => (mavenJob?.output ? mavenJob.output.split(/\r?\n/) : []),
    [mavenJob?.output],
  )

  useEffect(() => {
    // 只在新任务第一次出现时自动打开，避免用户切回其他 tab 后被每次 jobs 广播强行拉回。
    const running = snapshot?.jobs?.find(
      (item) =>
        item.kind === 'build' &&
        item.status === 'running' &&
        Boolean(activePath) &&
        samePath(item.path, activePath),
    )
    if (!running || taskAutoOpenedRef.current === running.id) return
    taskAutoOpenedRef.current = running.id
    // Maven 产物看 Maven 日志，普通构建看构建日志；两者共用 build job，但页签不同。
    if (running.goal) {
      setTaskJobId(running.id)
      setTaskTabActive(true)
      setLogTab('task')
    } else {
      setTaskTabActive(false)
      setLogTab('build')
    }
    autoPreviewPathRef.current = null
  }, [snapshot, activePath])

  useEffect(() => {
    if (!taskJobId || !snapshot) return
    if (snapshot.jobs?.some((item) => item.id === taskJobId)) return
    setTaskJobId(null)
    setTaskTabActive(false)
  }, [snapshot, taskJobId])

  useEffect(() => {
    if (!taskTabActive) {
      taskLogsStickRef.current = true
      return
    }
    const el = logsRef.current
    if (!el || !taskLogsStickRef.current) return
    el.scrollTop = el.scrollHeight
  }, [taskTabActive, taskJob?.output, logsRef])

  // 切日志 tab 或对应日志增长时跟随底部；共用同一个 pre 引用，只作用于当前渲染的那份。
  useEffect(() => {
    const el = logsRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [logTab, logs.length, buildLogs.length, taskOutputLogs.length, logsRef])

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

  const {
    busy,
    projectConfig,
    setProjectConfig,
    projectSaving,
    runAction,
    startTarget,
    stopProject,
    buildProjectAt,
    buildProject,
    mavenGoal,
    mavenGoalAt,
    deployProject,
    openProjectConfig,
    launchProject,
    saveProjectConfig,
  } = useWorkbenchActions({
    port,
    root,
    activePath,
    skipBuild,
    setActivePath,
    addTab,
    closeMenus: () => setFileMenu(null),
    envFor,
    previewKnownFor,
    setView,
    autoPreviewPathRef,
    setNotice,
    refreshState,
    setScan,
  })
  const buildBusy = Boolean(busy) || buildRunning
  // 每个操作只在自己的 key 处于 busy（或对应 job 运行中）时转圈，避免一个按钮卡住全部高亮。
  const startSpinning = Boolean(starting) || busy === 'start'
  const buildSpinning = Boolean(buildRunning) || busy === 'build'
  const cleanSpinning = busy === 'maven-clean' || (taskJob?.status === 'running' && taskJob.goal === 'clean')
  const installSpinning = busy === 'maven-install' || (taskJob?.status === 'running' && taskJob.goal === 'install')
  // 点运行时先切到对应日志 tab：启动看运行日志、构建看构建日志、Maven 看任务日志。
  const runStart = (): void => {
    setLogTab('run')
    startServer()
  }
  const runBuild = (): void => {
    setLogTab('build')
    buildProject()
  }
  const runMavenGoal = (goal: 'clean' | 'install'): void => {
    setLogTab('task')
    mavenGoal(goal)
  }
  // 先处理未保存文件，再切 root。切完后的会话恢复交给上面的映射 effect。
  useEffect(() => {
    if (!rootRequest || rootRequest.seq === handledRootRequestRef.current) return
    handledRootRequestRef.current = rootRequest.seq
    if (!rootRequest.path || samePath(root, rootRequest.path)) return
    if (!discardFileEdit()) {
      setNotice({ tone: 'error', text: '已取消切换：文件有未保存修改' })
      return
    }
    setRoot(rootRequest.path)
  }, [discardFileEdit, root, rootRequest, setRoot])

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
    const opening = !expanded[entry.path]
    setExpanded((current) => ({ ...current, [entry.path]: opening }))
    // 初始树到第 3 层为止，更深的目录没有 children。展开时补读这一层；
    // 否则点击只会翻转箭头，看起来“点了也不展开”。
    if (!opening || !root || !entry.dir || entry.children !== undefined) return
    void loadDir(entry).catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
    // 初始扫描只看两层；展开更深的目录时顺手探测一次，识别到项目就在行尾补启动图标。
    void api()
      .request<{ detected?: DevRunnable }>(`/inspect?path=${encodeURIComponent(entry.path)}`)
      .then((result) => {
        const detected = result?.detected
        if (!detected || (!detected.runnable && !detected.hbuilderx)) return
        setScan((current) => {
          if (!current) return current
          const projects = [
            ...(current.projects ?? []),
            { ...detected, path: entry.path, name: detected.name || entry.name },
          ].filter(
            (item, index, list) =>
              list.findIndex((other) => samePath(other.path, item.path)) === index,
          )
          return { ...current, projects, runnable: projects.filter((item) => item.runnable) }
        })
      })
      .catch(() => {
        // 探测失败（无权限/竞赛删除）不影响展开，图标等下次扫描。
      })
  }

  const startServer = (): void => {
    if (!activePath) return
    startTarget(activePath)
  }

  const stopServer = (): void => {
    autoPreviewPathRef.current = null
    // 以真实的服务记录为准：重复项目记录会让 activeProject.id 指向另一条已停止的旧记录。
    const id = server?.id || activeProject?.id
    if (!id) return
    void runAction('stop', () => api().request('/server', 'POST', { action: 'stop', id }), '已停止')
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


  const changeRoot = (next: string | null): void => {
    // 切工作区会清空预览；有未保存草稿时先让用户确认，不能静默丢修改。
    if (!samePath(next, root) && !discardFileEdit()) return
    setRoot(next)
  }

  const pickFolder = (): void => {
    void api()
      .pickFolder()
      .then((picked) => {
        // 切工作区会清空预览；有未保存草稿时先让用户确认，不能静默丢修改。
        if (picked && !samePath(picked, root) && !discardFileEdit()) return
        if (picked) setRoot(picked)
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const workspaceOptions = useMemo<DevWorkspace[]>(() => {
    const options: DevWorkspace[] = []
    const seen = new Set<string>()
    // 原生 select 的 value 必须和 option 的字符串完全一致，所以这里统一用
    // 原始 path 作为 value，只把归一化后的路径用于去重。
    // 来源：当前目录 + 最近打开目录 + DSH 工作区。
    // 项目不是 DSH workspace，只把 /workspaces 当来源时，切走后项目就会
    // 从下拉里消失；最近目录保证“选过的 project 还在”。
    const push = (item: DevWorkspace): void => {
      if (!item.path) return
      const key = item.path.replace(/[\\/]+$/, '').toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      options.push(item)
    }
    if (root) push({ id: 'current', path: root, title: baseName(root) })
    for (const path of recentRoots) push({ id: `recent:${path}`, path, title: baseName(path) })
    for (const item of workspaces) push(item)
    return options
  }, [workspaces, root, recentRoots])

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

  const beginRename = (): void => {
    const target = fileMenu?.target
    if (!target) return
    setFileMenu(null)
    setFilePrompt({
      mode: 'rename',
      parent: parentPath(target.path),
      path: target.path,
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
    // 正在运行或已在 tab 里的目录先不动：改名/删除会让运行目标瞬间失效。
    if (
      target.dir &&
      ((activePath && isPathUnder(activePath, target.path)) ||
        openPaths.some((path) => isPathUnder(path, target.path)))
    ) {
      setNotice({ tone: 'error', text: '这个目录正在运行或已打开，先停止并关闭后再删除' })
      return
    }
    if (!window.confirm(`移到回收站？\n${target.path}`)) return
    void window.personWorkbench.files
      .trash(root, target.path)
      .then(async () => {
        if (selected && isPathUnder(selected, target.path)) setSelected(null)
        await refreshTree()
        setNotice({ tone: 'ok', text: '已移到回收站' })
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const submitFilePrompt = (event?: { preventDefault: () => void }): void => {
    event?.preventDefault()
    if (!root || !filePrompt || fileBusy) return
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
        if (filePrompt.mode === 'folder') {
          setExpanded((current) => ({ ...current, [filePrompt.parent]: true }))
        }
        if (source && filePrompt.mode === 'rename') {
          setExpanded((current) => {
            const next: Record<string, boolean> = {}
            for (const [key, value] of Object.entries(current)) {
              next[isPathUnder(key, source) ? nextPath + key.slice(source.length) : key] = value
            }
            return next
          })
          setSelected((current) =>
            current && isPathUnder(current, source)
              ? nextPath + current.slice(source.length)
              : current,
          )
        } else {
          setSelected(nextPath)
        }
        await refreshTree()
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
      selected={selected}
      onToggle={toggleDir}
      onSelect={setSelected}
      onOpen={(path) => {
        setFocusLine(null)
        void previewFile(path)
      }}
      onMenu={(event, item) =>
        openFileMenu(event, { path: item.path, name: item.name, dir: item.dir })
      }
      project={projectForPath(entry.path)}
      serverStatus={serverStatusForPath(entry.path)}
      projectFor={projectForPath}
      serverStatusFor={serverStatusForPath}
      onLaunch={launchProject}
      onStop={stopProject}
      onConfig={openProjectConfig}
    />
  )

  // 一次高亮整份文件，再和左侧行号一起渲染；按行高亮会打断跨行的注释/字符串。
  const fileCode = useMemo(() => {
    // 大文件只走虚拟列表，不能把全文交给 highlight.js。
    if (filePreview?.kind !== 'text' || filePreview.large) return null
    const source = (filePreview.text ?? '').split('\n').slice(0, 4000).join('\n')
    const language = syntaxLanguageFor(filePreview.name)
    let html: string
    try {
      html = language
        ? hljs.highlight(source, { language, ignoreIllegals: true }).value
        : escapeCodeHtml(source)
    } catch {
      html = escapeCodeHtml(source)
    }
    return { html, lines: source.split('\n').length }
  }, [filePreview])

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
  const finishLogDrag = useCallback((): void => {
    const drag = logDragRef.current
    if (!drag) return
    logDragRef.current = null
    setLogDragging(false)
    document.body.classList.remove('dragging-log')
    try {
      localStorage.setItem('person-workbench.log-height', String(drag.latest))
    } catch {
      /* 隐私模式下写不了也没关系 */
    }
    const el = drawerRef.current
    if (el?.hasPointerCapture(drag.pointerId)) el.releasePointerCapture(drag.pointerId)
  }, [])

  useEffect(() => {
    const end = (): void => finishLogDrag()
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
    }
  }, [finishLogDrag])

  const startLogDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    logDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: logHeight,
      latest: logHeight,
    }
    setLogDragging(true)
    document.body.classList.add('dragging-log')
  }

  const moveLogDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.buttons === 0) {
      finishLogDrag()
      return
    }
    const drag = logDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const mainHeight = drawerRef.current?.parentElement?.clientHeight ?? 600
    const maxHeight = Math.max(160, mainHeight - 180)
    const next = Math.max(96, Math.min(maxHeight, drag.startHeight - (event.clientY - drag.startY)))
    drag.latest = next
    setLogHeight(next)
  }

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
          onClick={() => setReloadKey((value) => value + 1)}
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
          tree={tree}
          treeError={treeError}
          query={query}
          onQuery={setQuery}
          searching={searching}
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
          publishSlot={
            publishHost ? (
              <PublishPanel
                host={publishHost}
                activePath={activePath}
                targets={targets}
                busy={busy}
                building={buildRunning}
                lastDeploy={lastDeploy}
                skipBuild={skipBuild}
                onSkipBuild={setSkipBuild}
                onDeploy={deployProject}
              />
            ) : null
          }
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
          <div className="dev-run-tabs">
            {/* 项目栏 = 已打开的项目/运行实例 tab。选择项目不再要求先启动： */}
            {/* 点「＋选择项目」从探测结果 targetOptions 里加一条即可出现在这里。 */}
            <span className="dev-projects-label">项目</span>
            {/* tab 区单独滚动，选择项目的下拉固定在行尾，不被横向滚动裁掉。 */}
            <div className="dev-run-tabs-scroll">
            {taskJob ? (
              <div className={`dev-run-tab${taskTabActive ? ' is-active' : ''}`} key={`task-${taskJob.id}`}>
                <button
                  type="button"
                  className="dev-run-tab-main"
                  title={taskJob.path ?? ''}
                  onClick={() => {
                    setTaskTabActive(true)
                    taskLogsStickRef.current = true
                    const taskPath = taskJob.path
                    if (taskPath && (!activePath || !samePath(activePath, taskPath))) setActivePath(taskPath)
                    autoPreviewPathRef.current = null
                    setLogTab('task')
                  }}
                >
                  <span
                    className={`dev-dot ${
                      taskJob.status === 'running'
                        ? 'starting'
                        : taskJob.status === 'success'
                          ? 'running'
                          : taskJob.status === 'failure'
                            ? 'error'
                            : 'stopped'
                    }`}
                  />
                  <span className="dev-run-tab-name">{relativeLabel(taskJob.path ?? '', root)}</span>
                  <span className="dev-muted">
                    {taskJob.goal ? `Maven ${taskJob.goal}` : '构建'}
                    {taskJob.status === 'running' ? ' · 运行中' : taskJob.status === 'failure' ? ' · 失败' : ''}
                  </span>
                </button>
                <button
                  type="button"
                  className="dev-run-tab-close"
                  title="关闭任务日志"
                  onClick={() => {
                    setTaskJobId(null)
                    setTaskTabActive(false)
                  }}
                >
                  ×
                </button>
              </div>
            ) : null}
            {openPaths.map((path) => {
              const tab = serverForPath(path)
              const active = !taskTabActive && samePath(activePath, path)
              const closable = tabClosable(tab?.status) && !busy
              return (
                <div className={`dev-run-tab${active ? ' is-active' : ''}`} key={path}>
                  <button
                    type="button"
                    className="dev-run-tab-main"
                    title={path}
                    onClick={() => {
                      setTaskTabActive(false)
                      setOverview(false)
                      setActivePath(path)
                      autoPreviewPathRef.current = null
                      setLogTab('run')
                      setView(previewKnownFor(path) ? 'preview' : 'logs')
                    }}
                  >
                    <span className={`dev-dot ${tab?.status ?? 'stopped'}`} />
                    <span className="dev-run-tab-name">{relativeLabel(path, root)}</span>
                    <span className="dev-muted">{serverLabel(tab?.status)}</span>
                  </button>
                  <button
                    type="button"
                    className="dev-run-tab-close"
                    title={closable ? '关闭标签' : '先停止应用再关闭'}
                    disabled={!closable}
                    onClick={() => closeTab(path)}
                  >
                    ×
                  </button>
                </div>
              )
            })}
            </div>
            <button
              type="button"
              className={`dev-overview-toggle${overview ? ' is-active' : ''}`}
              title="项目总览：卡片查看和操作所有可运行项目"
              aria-pressed={overview}
              onClick={() => {
                setOverview((current) => !current)
                setPreviewTab('app')
                setPickMenu(null)
              }}
            >
              总览
            </button>
            <button
              type="button"
              className="dev-add-tab dev-add-select"
              disabled={!targetOptions.length}
              aria-haspopup="listbox"
              aria-expanded={pickMenu ? 'true' : 'false'}
              title="从识别到的可运行项目里选择，加入项目栏（不会自动启动）"
              onClick={(event) => {
                if (pickMenu) {
                  setPickMenu(null)
                  return
                }
                const rect = event.currentTarget.getBoundingClientRect()
                const width = 460
                setPickMenu({
                  x: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
                  y: rect.bottom + 6,
                })
              }}
            >
              ＋ 选择项目 ({targetOptions.length})
            </button>
            {pickMenu
              ? createPortal(
                  <div className="file-menu-backdrop" onMouseDown={() => setPickMenu(null)}>
                    <div
                      className="dev-pick-menu"
                      style={{ left: pickMenu.x, top: pickMenu.y }}
                      role="listbox"
                      onMouseDown={(event) => event.stopPropagation()}
                    >
                      {targetOptions.map((item) => {
                        const opened = openPaths.some((path) => samePath(path, item.path))
                        const status = serverStatusForPath(item.path)
                        const live =
                          status === 'running' || status === 'starting' || status === 'installing'
                        return (
                          <button
                            key={item.path}
                            type="button"
                            role="option"
                            className="dev-pick-row"
                            title={item.path}
                            onClick={() => {
                              setPickMenu(null)
                              openProject(item.path)
                            }}
                          >
                            <span className={`dev-dot ${status ?? 'stopped'}`} />
                            <span className="dev-pick-name">{relativeLabel(item.path, root)}</span>
                            <span className="dev-pick-cmd">
                              {item.devCommand || item.buildCommand || '未探测到命令'}
                            </span>
                            <span className={`dev-pick-state${live ? ' is-live' : ''}`}>
                              {serverLabel(status ?? undefined)}
                            </span>
                            {opened ? <span className="dev-pick-tag">已打开</span> : null}
                          </button>
                        )
                      })}
                    </div>
                  </div>,
                  document.body,
                )
              : null}
          </div>

          {fileTabs.length && !overview ? (
            <div className="dev-open-tabs">
              <button
                type="button"
                className={previewTab === 'app' ? 'is-active' : ''}
                onClick={() => setPreviewTab('app')}
              >
                应用预览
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
            </div>
          ) : null}

          <div className={`dev-app-view${previewTab === 'file' ? ' is-hidden' : ''}`}>
            {overview ? (
              <ProjectOverview
                root={root}
                items={targetOptions}
                activePath={activePath}
                busy={busy}
                hotPath={activePath}
                hotEnabled={hotEnabled}
                serverForPath={serverForPath}
                onOpen={(path) => openProject(path)}
                onStart={(path) => startTarget(path)}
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
                onBrowser={(path) => {
                  const target = serverForPath(path)
                  const url =
                    target?.url ??
                    (target?.port ? `http://127.0.0.1:${target.port}/` : '')
                  if (!url) return
                  void window.personWorkbench.preview
                    .external(url)
                    .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
                }}
                onGit={(path) => {
                  setActivePath(path)
                  setGitPath(path)
                }}
                onHot={(path) => {
                  if (!samePath(path, activePath ?? '')) {
                    setActivePath(path)
                    setNotice({ tone: 'ok', text: '已切换到该项目，热更新在运行区开启' })
                    return
                  }
                  toggleHotReload()
                }}
                onTerminal={openTerminalAt}
                onPickFolder={pickFolder}
                onRefresh={() => {
                  if (!root) return
                  void api()
                    .request<DevScanResponse>(`/scan?path=${encodeURIComponent(root)}`)
                    .then((result) => setScan(result))
                    .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
                }}
              />
            ) : (
              <>
            <div className="dev-ops">
              <span className="dev-ops-label">运行</span>
              {isMiniprogram ? (
                <button
                  type="button"
                  className="primary"
                  onClick={runBuild}
                  disabled={Boolean(busy) || !activeBuildCommand}
                  title={
                    activeBuildCommand
                      ? activeBuildCommand
                      : '没有构建命令，先在配置里填写（例如 npm run build:mp-weixin）'
                  }
                >
                  {buildSpinning ? <BusySpin /> : null}
                  {buildSpinning ? '构建中' : '构建小程序'}
                </button>
              ) : running || starting || busy === 'start' ? (
                // 启动/安装阶段也要能中断：端口没就绪时只给禁用的启动会让用户只能等超时。
                <button
                  type="button"
                  className="primary"
                  onClick={stopServer}
                  disabled={Boolean(busy) && busy !== 'start'}
                  title="停止"
                >
                  {startSpinning ? <BusySpin /> : null}
                  停止
                </button>
              ) : (
                <button type="button" className="primary" onClick={runStart} disabled={!activePath || Boolean(busy)}>
                  启动
                </button>
              )}
              {!isMiniprogram ? (
                <button type="button" onClick={runBuild} disabled={buildBusy}>
                  {buildSpinning ? <BusySpin /> : null}
                  {buildSpinning ? '构建中' : '构建'}
                </button>
              ) : null}
              {isMaven ? (
                <>
                  <button
                    type="button"
                    onClick={() => runMavenGoal('clean')}
                    disabled={!activePath || Boolean(busy) || buildBusy}
                    title="mvn clean"
                  >
                    {cleanSpinning ? <BusySpin /> : null}
                    {cleanSpinning ? 'Clean 中' : 'Maven Clean'}
                  </button>
                  <button
                    type="button"
                    onClick={() => runMavenGoal('install')}
                    disabled={!activePath || Boolean(busy) || buildBusy}
                    title="mvn -DskipTests install"
                  >
                    {installSpinning ? <BusySpin /> : null}
                    {installSpinning ? 'Install 中' : 'Maven Install'}
                  </button>
                </>
              ) : null}
              <span className="dev-spacer" />
              {codeFlowItems.length > 0 ? (
                <button
                  type="button"
                  className={codeFlowVisible ? 'primary' : ''}
                  onClick={() => (codeFlowVisible ? dismissCodeFlow() : showCodeFlow())}
                  title="AI 改文件时实时显示改了哪些行"
                >
                  编辑流<span className="dev-op-count">{codeFlowItems.length}</span>
                </button>
              ) : null}
              {!isMiniprogram ? (
                <button type="button" onClick={openPreviewExternal} disabled={!previewUrl}>
                  浏览器
                </button>
              ) : null}
              {/* Git 操作全部在弹窗里完成，入口和启动/构建同一层 */}
              <button
                type="button"
                onClick={() => setGitPath(activePath)}
                disabled={!activePath}
                title="打开源代码管理"
              >
                Git
              </button>
            </div>

            <div className="dev-browser">
              <div className="dev-browser-bar">
                <span className="dev-browser-dots">
                  <i />
                  <i />
                  <i />
                </span>
                <span className={`dev-dot ${server?.status ?? 'stopped'}`} />
                <span
                  className="dev-browser-url"
                  title={isMiniprogram ? activeBuildCommand : previewUrl ?? ''}
                >
                  {isMiniprogram
                    ? activeBuildCommand || '未配置构建命令'
                    : previewUrl || '未运行'}
                </span>
                <span className="dev-spacer" />
                {!isMiniprogram ? (
                  <>
                    <button type="button" onClick={refreshPreview} disabled={!hasPreview} title="刷新预览页面">
                      刷新预览
                    </button>
                    <button type="button" onClick={openPreviewDevtools} disabled={!hasPreview} title="打开预览的 DevTools">
                      DevTools
                    </button>
                  </>
                ) : null}
                {!isMiniprogram ? (
                  <div className="dev-view-mode" title="预览宽度">
                    <button
                      type="button"
                      className={previewMode === 'web' ? 'is-active' : ''}
                      onClick={() => setPreviewMode('web')}
                      disabled={!activePath}
                    >
                      Web
                    </button>
                    <button
                      type="button"
                      className={previewMode === 'h5' ? 'is-active' : ''}
                      onClick={() => setPreviewMode('h5')}
                      disabled={!activePath}
                    >
                      H5
                    </button>
                  </div>
                ) : null}
                {previewMode === 'h5' && !isMiniprogram ? (
                  <>
                    <select
                      className="dev-device-select"
                      value={h5Device.id}
                      onChange={(event) => setH5Device(event.target.value)}
                      title="H5 设备（真实逻辑视口与 DPR）"
                      aria-label="H5 设备"
                      disabled={!activePath}
                    >
                      {H5_DEVICES.map((device) => (
                        <option key={device.id} value={device.id}>
                          {h5DeviceLabel(device)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="dev-phone-access"
                      onClick={() => void openPhoneAccess()}
                      disabled={!running || !previewUrl}
                      title="用手机扫码打开"
                    >
                      手机访问
                    </button>
                  </>
                ) : null}
                {!isMiniprogram ? (
                  <button
                    type="button"
                    className={`dev-hot${hotEnabled ? ' is-on' : ''} is-${hotPhase}`}
                    onClick={toggleHotReload}
                    disabled={!activePath || !hotInfo || !hotInfo.supported}
                    title={hotTitle}
                  >
                    <span className={`dev-hot-dot is-${hotPhase}`} />
                    热更新
                  </button>
                ) : null}
              </div>
              <WorkbenchPreviewBody
                isMiniprogram={isMiniprogram}
                view="preview"
                hasPreview={hasPreview}
                previewMode={previewMode}
                previewUrl={previewUrl}
                previewError={previewError}
                previewLoading={previewLoading}
                previewStage={previewStage}
                previewStageRef={previewStageRef}
                previewWebviewRef={previewWebviewRef}
                h5Device={h5Device}
                h5PreviewScale={h5PreviewScale}
                h5FrameWidth={h5FrameWidth}
                h5FrameHeight={h5FrameHeight}
                logs={logs}
                logsRef={logsRef}
                onLogsScroll={onLogsScroll}
                onPreviewGuest={handlePreviewGuest}
                onPreviewError={handlePreviewError}
                onPreviewLoading={handlePreviewLoading}
                onOpenExternal={openPreviewExternal}
                activeBuildCommand={activeBuildCommand}
                service={
                  isApiService ? (
                    <ServiceStatusPanel
                      name={activeProject?.name || baseName(activePath ?? '') || '服务'}
                      server={server}
                      framework={apiFrameworkLabel}
                      command={runCommand}
                    />
                  ) : undefined
                }
              />
              {codeFlowVisible ? (
                <CodeStream items={codeFlowItems} onDismiss={dismissCodeFlow} onClear={clearCodeFlow} />
              ) : null}
            </div>
              </>
            )}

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
                {isMaven || taskJob?.goal ? (
                  <button
                    type="button"
                    className={`dev-ltab${logTab === 'task' ? ' is-on' : ''}`}
                    onClick={() => {
                      setTaskTabActive(true)
                      setLogTab('task')
                    }}
                  >
                    Maven<span className="dev-ln">{taskOutputLogs.length}</span>
                  </button>
                ) : null}
                {terminalSessionsForActive.length ? (
                  <button
                    type="button"
                    className={`dev-ltab${logTab === 'terminal' ? ' is-on' : ''}`}
                    onClick={() => {
                      setTaskTabActive(false)
                      setLogTab('terminal')
                    }}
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
                ) : logTab === 'build' ? (
                  <LogView logs={buildLogs} logsRef={logsRef} onLogsScroll={onLogsScroll} />
                ) : logTab === 'task' ? (
                  <LogView logs={taskOutputLogs} logsRef={logsRef} onLogsScroll={onLogsScroll} />
                ) : (
                  <LogView logs={logs} logsRef={logsRef} onLogsScroll={onLogsScroll} />
                )}
              </div>
            </div>
          </div>
          {previewTab === 'file' ? (
            <FilePreview
              path={filePreviewPath}
              preview={filePreview}
              root={root}
              loading={filePreviewLoading}
              error={filePreviewError}
              editing={fileEditing}
              draft={fileDraft}
              saving={fileSaving}
              saveError={fileSaveError}
              dirty={fileDirty}
              view={fileView}
              code={fileCode}
              focusLine={focusLine}
              onViewChange={setFileView}
              onEdit={startFileEditing}
              onCancelEdit={cancelFileEditing}
              onSave={() => void saveFileEdits()}
              onDraftChange={(value) => {
                setFileTabs((current) =>
                  current.map((tab) =>
                    samePath(tab.path, activeFilePath)
                      ? { ...tab, draft: value, saveError: null }
                      : tab,
                  ),
                )
              }}
              onReload={() => {
                if (filePreviewPath) void previewFile(filePreviewPath)
              }}
              onExternal={() => {
                if (filePreviewPath) void openExternalFile(filePreviewPath)
              }}
            />
          ) : null}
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

      {qrOpen
        ? createPortal(
            <div
              className="env-overlay qr-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setQrOpen(false)
              }}
            >
              <section className="env-panel qr-panel" role="dialog" aria-modal="true" aria-label="手机访问">
                <div className="env-head">
                  <div>
                    <b>手机访问</b>
                    <span>{h5DeviceLabel(h5Device)}</span>
                  </div>
                  <button type="button" onClick={() => setQrOpen(false)}>
                    关闭
                  </button>
                </div>
                <div className="env-body qr-body">
                  <div className="qr-stage">
                    {qrBusy ? (
                      <span className="spinner" />
                    ) : qrImage ? (
                      <img className="qr-image" src={qrImage} alt="手机访问二维码" />
                    ) : (
                      <div className="qr-error">{qrError || '二维码生成失败'}</div>
                    )}
                  </div>
                  <input
                    className="qr-url"
                    readOnly
                    value={qrUrl || previewUrl}
                    onFocus={(event) => event.currentTarget.select()}
                    aria-label="手机访问地址"
                  />
                  <div className="env-actions">
                    <button type="button" onClick={() => void copyQrUrl()} disabled={!qrUrl}>
                      {qrCopied ? '已复制' : '复制地址'}
                    </button>
                  </div>
                  {qrError && qrImage ? <div className="env-muted qr-copy-error">{qrError}</div> : null}
                  {qrLoopback ? (
                    <div className="env-muted">
                      手机打不开时，启动命令需要加 --host 0.0.0.0，让开发服务器监听局域网。
                    </div>
                  ) : null}
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}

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
          projectFor={projectForPath}
          statusFor={serverStatusForPath}
          onDismiss={() => setFileMenu(null)}
          actions={{
            createFile: () => beginCreate('file'),
            createFolder: () => beginCreate('folder'),
            launch: (path) => {
              const item = projectForPath(path)
              if (item) launchProject(item)
            },
            stop: stopProject,
            build: (path) => void buildProjectAt(path),
            config: (path) => {
              const item = projectForPath(path) ?? {
                path,
                name: baseName(path),
                devCommand: '',
                runnable: false,
              }
              openProjectConfig(item)
            },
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


