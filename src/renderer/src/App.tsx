import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement, RefObject } from 'react'
import type { BootProgress } from '../../shared/boot'
import {
  clampChatWidth,
  clampLayout,
  clampPublishRatio,
  DEFAULT_LAYOUT,
  LAYOUT_STORAGE_KEY,
  LAYOUT_VERSION,
  maxDevSideWidth,
  parseLayout,
} from '../../shared/layout'
import type { LayoutPreferences } from '../../shared/layout'
import { matchesAccelerator } from '../../shared/settings'
import type { SettingsState } from '../../shared/settings'
import type { DshState } from '../../shared/types'
import type { DevSessionCreateResponse } from '../../shared/dev-workbench'
import { designDirOf, projectRootOfDesign, sameDesignRoot } from '../../shared/design'
import type {
  RootSwitchRequest,
  WorkbenchSessionSummary,
} from '../../shared/session-center'
import {
  parseWorkbenchId,
  WORKBENCHES,
  type WorkbenchArea,
  type WorkbenchId,
} from '../../shared/workbench'
import { DesignPane } from './DesignPane'
import { DevWorkbenchPane } from './DevWorkbenchPane'
import { LaunchScreen } from './LaunchScreen'
import { MemoryPane } from './MemoryPane'
import { SessionCenter } from './SessionCenter'
import { SettingsDialog } from './SettingsDialog'
import { TopBar } from './components/TopBar'

const isDev = import.meta.env.DEV
const BOOT_MIN_MS = 1_800
const BOOT_HOLD_MS = 600
const BOOT_FADE_MS = 520

/** 布局只属于当前安装/当前用户；localStorage 写失败时静默回默认值。 */
function readStoredLayout(): LayoutPreferences {
  try {
    return parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY))
  } catch {
    return DEFAULT_LAYOUT
  }
}

const WORKBENCH_STORAGE_KEY = 'person-workbench.workbench.v1'
const WORKBENCH_SESSIONS_KEY = 'person-workbench.workbench-sessions.v1'
const DEV_SESSIONS_KEY = 'person-workbench.dev-sessions.v2'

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

/** 与 DevWorkbenchPane 的 pathKey 保持同一规则，才能找回该项目上次的会话。 */
function devSessionForRoot(root: string): string | null {
  try {
    const raw = localStorage.getItem(DEV_SESSIONS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const key = root.trim().replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase()
    const sessionId = (parsed as Record<string, unknown>)[key]
    return typeof sessionId === 'string' && sessionId ? sessionId : null
  } catch {
    return null
  }
}

function devSessionKey(root: string): string {
  return root.trim().replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase()
}

/** 会话中心跨项目打开时，先写映射；DevWorkbenchPane 切换 root 后会用它恢复会话。 */
function setDevSessionForRoot(root: string, sessionId: string): void {
  try {
    const raw = localStorage.getItem(DEV_SESSIONS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    const map = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {}
    map[devSessionKey(root)] = sessionId
    localStorage.setItem(DEV_SESSIONS_KEY, JSON.stringify(map))
  } catch {
    // 映射只是恢复加速；写失败时退化为重新建会话。
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type WebviewElement = HTMLElement & {
  src: string
  reload?: () => void
  openDevTools?: () => void
  executeJavaScript?: (code: string) => Promise<unknown>
  insertCSS?: (css: string) => Promise<string>
  removeInsertedCSS?: (key: string) => Promise<void>
}

interface WebviewFailEvent extends Event {
  errorCode?: number
  errorDescription?: string
}

interface PaneProps {
  label: string
  url: string
  partition: string
  className: string
  onReady: () => void
  onFail: (message: string) => void
  register: (element: WebviewElement | null) => void
  error?: string | null
}

function Pane(props: PaneProps): ReactElement {
  const ref = useRef<HTMLElement | null>(null)
  const { label, url, partition, className, onReady, onFail, register, error } = props

  useEffect(() => {
    const element = ref.current as WebviewElement | null
    register(element)
    if (!element) return

    const ready = (): void => onReady()
    const fail = (event: Event): void => {
      const detail = event as WebviewFailEvent
      onFail(`${detail.errorDescription ?? '加载失败'}（${detail.errorCode ?? '未知错误'}）`)
    }

    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-fail-load', fail)
    return () => {
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-fail-load', fail)
      register(null)
    }
  }, [url, onReady, onFail, register])

  return (
    <section className={`pane ${className}`}>
      <div className="pane-head">{label}</div>
      <div className="pane-body">
        <webview
          ref={ref as unknown as RefObject<WebviewElement>}
          className="dsh-frame"
          src={url}
          partition={partition}
          allowpopups=""
          webpreferences="contextIsolation=yes,sandbox=yes"
        />
        {error ? <div className="pane-error">{error}</div> : null}
      </div>
    </section>
  )
}

export function App(): ReactElement {
  const [state, setState] = useState<DshState | null>(null)
  const [chatPage, setChatPage] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [chatError, setChatError] = useState<string | null>(null)
  // 布局偏好只在本机生效：每个安装/每个 Windows 用户各自一份。
  // 读取时一次性收敛三项，避免分别 clamp 时三项互相挤压。
  const [initialLayout] = useState<LayoutPreferences>(() => clampLayout(readStoredLayout(), window.innerWidth))
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [chatWidth, setChatWidth] = useState(initialLayout.chatWidth)
  const [devSideWidth, setDevSideWidth] = useState(initialLayout.devSideWidth)
  const [publishRatio, setPublishRatio] = useState(initialLayout.publishRatio)
  const [publishHost, setPublishHost] = useState<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [vDragging, setVDragging] = useState(false)
  const [boot, setBoot] = useState<BootProgress>({
    phase: 'idle',
    progress: 4,
    label: '准备工作台',
    detail: '正在创建窗口',
    at: Date.now(),
  })
  const [uiProgress, setUiProgress] = useState(0)
  const [splashVisible, setSplashVisible] = useState(true)
  const [splashLeaving, setSplashLeaving] = useState(false)
  const [settings, setSettings] = useState<SettingsState | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shellNotice, setShellNotice] = useState<string | null>(null)
  const [activeWorkbench, setActiveWorkbench] = useState<WorkbenchId>(readActiveWorkbench)
  // 开发页是常驻挂载的（保住预览与文件状态），切回来时靠重挂 class 让入场动画重播。
  const [paneEntering, setPaneEntering] = useState(false)
  const [devRoot, setDevRoot] = useState<string | null>(null)
  const [devSessionId, setDevSessionId] = useState<string | null>(null)
  // 设计稿固定落在项目根的 design/；根目录切换时一起复位。
  const [designRoot, setDesignRoot] = useState<string | null>(null)
  // 设计服务器文件变化只推进这个序号，由 DesignPane 重新拉状态并刷新 iframe。
  const [designChangeSeq, setDesignChangeSeq] = useState(0)
  // 每次打开会话递增；旧会话的延迟重试必须失效，否则快速切 tab 后会被旧事件抢回去。
  const openSessionSeqRef = useRef(0)
  const [workbenchSwitching, setWorkbenchSwitching] = useState(false)
  const [sessionCenterOpen, setSessionCenterOpen] = useState(false)
  // 顶栏直接新建会话：与弹窗内原按钮共用 createHistorySession，避免两套建会话逻辑。
  const [creatingSession, setCreatingSession] = useState(false)
  const [rootRequest, setRootRequest] = useState<RootSwitchRequest | null>(null)
  const [taskDots, setTaskDots] = useState<Partial<Record<WorkbenchId, boolean>>>({})
  const rootRequestSeqRef = useRef(0)
  // 跨项目点开开发会话时，root 切换要等用户确认未保存文件；确认前不能先切 tab。
  const pendingDevHistoryRef = useRef<{ path: string; sessionId: string } | null>(null)
  useLayoutEffect(() => {
    setPaneEntering(true)
    const timer = window.setTimeout(() => setPaneEntering(false), 220)
    return () => window.clearTimeout(timer)
  }, [activeWorkbench])

  const activeWorkbenchRef = useRef(activeWorkbench)
  const devSessionIdRef = useRef<string | null>(null)
  const devRootRef = useRef<string | null>(null)
  // 设计信号若来自另一个项目，先请求切根；等 DevWorkbenchPane 切成功后再打开画布。
  const pendingDesignOpenRef = useRef<string | null>(null)
  const designSessionPromiseRef = useRef<Promise<string | null> | null>(null)
  const designSessionPromiseRootRef = useRef<string | null>(null)
  const workbenchSessionsRef = useRef<WorkbenchSessions>(readWorkbenchSessions())
  const workbenchSeqRef = useRef(0)
  const workbenchRestoredRef = useRef(false)
  const lastWorkbenchRef = useRef<WorkbenchId>(activeWorkbench)
  const bootStartRef = useRef(Date.now())
  const fadeTimerRef = useRef<number | null>(null)
  const chatRef = useRef<WebviewElement | null>(null)
  const dividerRef = useRef<HTMLDivElement | null>(null)
  const chatPaneRef = useRef<HTMLDivElement | null>(null)
  const publishSplitRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    latest: number
  } | null>(null)
  const rafRef = useRef<number | null>(null)
  const vDragRef = useRef<{
    pointerId: number
    startY: number
    startRatio: number
    height: number
    latest: number
  } | null>(null)
  const vRafRef = useRef<number | null>(null)
  const pendingSessionRef = useRef<string | null>(null)
  const lastSessionRef = useRef<string | null>(null)
  const chatReadyRef = useRef(false)
  /** 当前注入到 DSH webview 的 chrome CSS 句柄，改设置时先撤掉旧的再插新的。 */
  const chromeCssKeyRef = useRef<string | null>(null)

  // 拖动时状态每帧都在变，写 localStorage 必须防抖；最后一次调整停手后
  // 160ms 落盘，用户马上关窗也不会白调。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(
          LAYOUT_STORAGE_KEY,
          JSON.stringify({
            version: LAYOUT_VERSION,
            chatWidth,
            devSideWidth,
            publishRatio,
          }),
        )
      } catch {
        // 布局只是个人偏好，写失败不影响本次使用。
      }
    }, 160)
    return () => window.clearTimeout(timer)
  }, [chatWidth, devSideWidth, publishRatio])

  useEffect(() => {
    let alive = true
    void window.personWorkbench.getDshState().then((next) => {
      if (alive) setState(next)
    })
    const off = window.personWorkbench.onDshState((next) => setState(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.personWorkbench.boot.getState().then((next) => {
      if (alive && next) setBoot((current) => (next.progress >= current.progress ? next : current))
    })
    const off = window.personWorkbench.boot.onProgress((next) => {
      if (alive) setBoot(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.personWorkbench.settings
      .getState()
      .then((next) => {
        if (alive) setSettings(next)
      })
      .catch(() => {
        // 设置读取失败不阻塞工作台；弹窗里会显示当前为空，快捷键仍按全局注册状态工作。
      })
    const off = window.personWorkbench.settings.onChanged((next) => {
      if (alive) setSettings(next)
    })
    // DSH webview 里的 Ctrl+, 不会冒泡到壳；主进程转发后在这里打开设置。
    const offOpen = window.personWorkbench.settings.onOpenRequested(() => {
      if (alive) setSettingsOpen(true)
    })
    return () => {
      alive = false
      off()
      offOpen()
    }
  }, [])

  const url = state?.url ?? null

  useEffect(() => {
    if (!url) return
    setChatPage('loading')
    setChatError(null)
    setUiProgress((value) => Math.max(value, 45))
  }, [url])

  const finishDrag = useCallback((): void => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    setChatWidth(drag.latest)
    setDragging(false)
    document.body.classList.remove('dragging')
    const divider = dividerRef.current
    if (divider?.hasPointerCapture(drag.pointerId)) {
      divider.releasePointerCapture(drag.pointerId)
    }
  }, [])

  // 指针捕捉 + 全窗遮罩：鼠标移进 webview 时，指针事件仍归壳，不会中断拖动。
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const startWidth = chatPaneRef.current?.getBoundingClientRect().width ?? chatWidth
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth, latest: startWidth }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    document.body.classList.add('dragging')
  }

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      finishDrag()
      return
    }
    drag.latest = clampChatWidth(drag.startWidth + drag.startX - event.clientX, devSideWidth, viewportWidth)
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      const current = dragRef.current
      if (current) setChatWidth(current.latest)
    })
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.preventDefault()
    finishDrag()
  }

  const finishVDrag = useCallback((): void => {
    const drag = vDragRef.current
    if (!drag) return
    vDragRef.current = null
    if (vRafRef.current !== null) {
      cancelAnimationFrame(vRafRef.current)
      vRafRef.current = null
    }
    setPublishRatio(drag.latest)
    setVDragging(false)
    document.body.classList.remove('dragging-v')
    const splitter = publishSplitRef.current
    if (splitter?.hasPointerCapture(drag.pointerId)) {
      splitter.releasePointerCapture(drag.pointerId)
    }
  }, [])

  // 纵向分隔条同样用 pointer capture + 全窗遮罩；右侧是 webview，
  // 没有遮罩时鼠标一进入 webview 就收不到 pointermove。
  const startVDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const rect = chatPaneRef.current?.getBoundingClientRect()
    if (!rect || rect.height <= 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    vDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startRatio: publishRatio,
      height: rect.height,
      latest: publishRatio,
    }
    setVDragging(true)
    document.body.classList.add('dragging-v')
  }

  const moveVDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = vDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      finishVDrag()
      return
    }
    drag.latest = clampPublishRatio(drag.startRatio + (event.clientY - drag.startY) / drag.height)
    if (vRafRef.current !== null) return
    vRafRef.current = requestAnimationFrame(() => {
      vRafRef.current = null
      const current = vDragRef.current
      if (current) setPublishRatio(current.latest)
    })
  }

  const endVDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = vDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.preventDefault()
    finishVDrag()
  }

  useEffect(() => {
    const end = (): void => {
      finishDrag()
      finishVDrag()
    }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
    }
  }, [finishDrag, finishVDrag])

  useEffect(() => {
    const onResize = (): void => {
      const width = window.innerWidth
      const next = clampLayout({ version: LAYOUT_VERSION, chatWidth, devSideWidth, publishRatio }, width)
      setViewportWidth(width)
      setChatWidth(next.chatWidth)
      setDevSideWidth(next.devSideWidth)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      document.body.classList.remove('dragging')
      document.body.classList.remove('dragging-v')
      document.body.classList.remove('dragging-side')
    }
  }, [chatWidth, devSideWidth, publishRatio])

  // 左栏选中目录后，把对应 DSH 会话交给官方客户端打开。这里不 reload，
// 而是给 dev-workbench 插件派发事件；插件在页面内调 uiWorkspace.openSession。
  // 同时写一份全局值，插件晚于事件加载时还能补开一次。
  const sendOpenSession = useCallback((sessionId: string): void => {
    const seq = ++openSessionSeqRef.current
    lastSessionRef.current = sessionId
    const encoded = JSON.stringify(sessionId)
    const code = `window.__personWorkbenchLastSession=${encoded};window.dispatchEvent(new CustomEvent('person-workbench:open-session',{detail:{sessionId:${encoded}}}));`
    const webview = chatRef.current
    // 刷新时 webview 元素的 executeJavaScript 已存在，但 guest 还没 dom-ready；
    // 提前调用会同步抛 "The WebView must be attached..."。这里先挂起，
    // 等 chatReady 后再统一补发，避免恢复 tab 时弹错误提示。
    if (!chatReadyRef.current || !webview?.executeJavaScript) {
      pendingSessionRef.current = sessionId
      return
    }
    let attempts = 0
    const send = (): void => {
      // 快速切换时，旧会话的 500ms 重试可能晚于新会话；用序号作废旧重试，
      // 否则界面会先打开 A、又被 B 的延迟事件抢回去。
      if (seq !== openSessionSeqRef.current) return
      attempts += 1
      try {
        const task = webview.executeJavaScript?.(code)
        if (task) {
          void task.catch(() => {
            // webview 正在切换页面时 executeJavaScript 会失败；稍后再试。
          })
        }
      } catch {
        // guest 尚未挂载时同步抛错，等 chatReady 或下一轮重试。
      }
      if (attempts < 3) window.setTimeout(send, 500)
    }
    send()
  }, [])

  const registerChat = useCallback((element: WebviewElement | null): void => {
    chatRef.current = element
  }, [])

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
  }, [clearPendingDevHistory, designRoot, devRoot, devSessionId, ensureDesignSession, sendOpenSession])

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
    if (!root) pendingDesignOpenRef.current = null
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
    if (!root || (activeWorkbench !== 'dev' && !activateDev)) return
    const name = root.split(/[\\/]/).filter(Boolean).pop() ?? root
    recordActivity('dev', `打开工作区 ${name}`, root, 'dev.workspace')
  }, [activeWorkbench, clearPendingDevHistory, ensureDesignSession, recordActivity, sendOpenSession])

  // 项目记忆注入由 DSH 插件的 agent/pre-step 完成；主进程需要先把当前项目的
  // 只读快照推给插件。引擎可能比页面晚就绪，所以 port 变化时也补一次。
  useEffect(() => {
    if (!devRoot || !state?.port) return
    void window.personWorkbench.memory.syncProject(devRoot).catch(() => undefined)
  }, [devRoot, state?.port])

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
        ? activeWorkbenchRef.current === 'design' ? 'design' : 'dev'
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

  const createHistorySession = useCallback(async (): Promise<void> => {
    if (!state?.port) throw new Error('DSH 还没有启动')
    if ((activeWorkbench === 'dev' || activeWorkbench === 'design') && !devRoot) {
      throw new Error('请先在左侧选择一个项目')
    }
    const path = activeWorkbench === 'memory'
      ? await window.personWorkbench.workbench.ensureWorkspace('memory')
      : devRoot
    if (!path) throw new Error('没有可用的工作区')
    const created = await window.personWorkbench.devWorkbench.request<DevSessionCreateResponse>(
      '/session',
      'POST',
      { path },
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
  }, [activeWorkbench, devRoot, sendOpenSession, state?.port])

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
  }, [createHistorySession, creatingSession])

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

  // 右栏只保留对话：隐藏 DSH 顶部 view tab 条、会话标题栏和左侧栏。
  // 工作台入口已经在左侧原生栏，这些 DSH 导航在右栏是重复的；只通过
  // insertCSS 隐藏 DOM，不改官方 UI 代码。选择器优先用 data 属性和结构，
  // DSH 升级后失效时最多恢复显示，不影响聊天本身。
  // 侧边栏是否隐藏由设置里的「显示 DSH 侧边栏」决定，改完立刻重注一次。
  const hideSidebar = settings?.chat.hideSidebar ?? true
  const hideChatChrome = useCallback((): void => {
    const webview = chatRef.current
    if (!webview?.insertCSS || !webview.removeInsertedCSS) return
    const css = `
      [data-conversation-tabs] { display: none !important; }
      div:has(> [data-conversation-tabs]) { display: none !important; }
      ${hideSidebar ? `
      [data-slot="sidebar"] { display: none !important; }
      div:has(> [data-slot="sidebar"]) { display: none !important; }
      [data-side="sidebar"], [data-width-handle="left"] { display: none !important; }
      [data-sidebar-opener="true"] { display: none !important; }
      header[data-window-drag="true"] { display: none !important; }
      [data-rightbar-collapsed] { grid-template-columns: 0 minmax(0, 1fr) 0 !important; }
      ` : ''}
    `
    const insert = (): void => {
      void webview.insertCSS?.(css).then((key) => {
        // insertCSS 返回的 key 用来撤掉上一次注入；否则改了开关也会叠加两份 CSS。
        if (key === undefined) return
        const previous = chromeCssKeyRef.current
        chromeCssKeyRef.current = key
        if (previous !== null) void webview.removeInsertedCSS?.(previous).catch(() => undefined)
      }).catch(() => {
        // 页面正在重载时 insertCSS 会失败，下次 dom-ready 会再插。
      })
    }
    insert()
    window.setTimeout(insert, 300)
  }, [hideSidebar])

  const chatReady = useCallback((): void => {
    chatReadyRef.current = true
    setChatPage('ready')
    setUiProgress((value) => Math.max(value, 78))
    hideChatChrome()
    const sessionId = pendingSessionRef.current ?? lastSessionRef.current
    pendingSessionRef.current = null
    if (sessionId) window.setTimeout(() => sendOpenSession(sessionId), 500)
  }, [hideChatChrome, sendOpenSession])

  const chatFail = useCallback((message: string): void => {
    chatReadyRef.current = false
    // 页面重载后旧的 CSS 句柄已失效，别拿它去撤新页面的样式。
    chromeCssKeyRef.current = null
    setChatPage('failed')
    setChatError(message)
  }, [])

  // 设置里的「显示 DSH 侧边栏」改动后立刻对当前页面生效，不必重载或重启。
  useEffect(() => {
    if (chatReadyRef.current) hideChatChrome()
  }, [hideChatChrome])

  // DSH 的 dom-ready 只代表页面壳加载完；插件状态接口能应答才算工作台真正可用。
  // 探针失败时重试几次，仍失败也放行，避免插件坏掉把启动层永久卡住。
  useEffect(() => {
    if (chatPage !== 'ready') return
    let alive = true
    let attempts = 0
    let timer: number | null = null
    const probe = (): void => {
      attempts += 1
      void window.personWorkbench.devWorkbench
        .request('/state')
        .then(() => {
          if (alive) setUiProgress(94)
        })
        .catch(() => {
          if (!alive) return
          if (attempts < 6) {
            timer = window.setTimeout(probe, 350)
          } else {
            setUiProgress(94)
          }
        })
    }
    probe()
    return () => {
      alive = false
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [chatPage])

  const maxSide = maxDevSideWidth(viewportWidth, chatWidth)
  const running = state?.status === 'running'
  const starting = state?.status === 'starting'
  const statusText = starting
    ? '正在启动 DSH'
    : running
      ? `DSH 已连接 · ${state?.port ?? ''}`
      : state?.status === 'error'
        ? 'DSH 启动失败'
        : 'DSH 未启动'

  const reload = (): void => {
    chatReadyRef.current = false
    chatRef.current?.reload?.()
    setChatPage('loading')
    setChatError(null)
  }

  // 打开 DSH 原生设置。供应商/API Key/模型等配置都由 DSH 自己管理，壳只负责
  // 把用户送到原生入口，不另存一份配置；菜单是 DSH DOM，升级后结构变化时
  // 按钮可能失效，但不影响聊天。
  // 右侧 DSH 栏默认隐藏了侧边栏，账号菜单按钮常常被一起藏起来，直接 click
  // 没有反应；这里在点击瞬间临时恢复 chrome 树的布局（不影响最终状态），
  // 拿到真实的「账号菜单」按钮后点「设置」，再还原样式。
  const openDshSettings = (): void => {
    const webview = chatRef.current
    if (!webview?.executeJavaScript) return
    const code = `(() => {
      const chrome = [document.documentElement, document.body];
      const click = (el) => { if (el) el.click() };
      const visible = (el) => el !== null && el.getBoundingClientRect().width > 0;
      const accountButton = () => document.querySelector('button[aria-label="账号菜单"]');
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find((el) => (el.innerText || '').includes('通用设置'));
      if (dialog) return 'focused';
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const dropStyles = () => {
        chrome.forEach((el) => { el.style.display = el.dataset.pwChromeDisplay || ''; delete el.dataset.pwChromeDisplay });
      };
      const liftStyles = () => {
        chrome.forEach((el) => { el.dataset.pwChromeDisplay = el.style.display; el.style.display = 'block' });
      };
      if (!visible(accountButton())) {
        liftStyles();
      }
      setTimeout(() => {
        click(accountButton());
        setTimeout(() => {
          const item = [...document.querySelectorAll('button, [role="menuitem"]')].find((el) => (el.innerText || '').trim().startsWith('设置'));
          click(item);
          // 等菜单卸载后再收起临时样式，避免菜单随侧边栏一起被隐藏。
          setTimeout(dropStyles, 300);
        }, 400);
      }, 100);
      return 'opening';
    })()`
    void webview.executeJavaScript(code).catch(() => {
      // 页面尚未 ready 时 executeJavaScript 会失败；用户可稍后再点。
    })
  }

  const restart = (): void => {
    chatReadyRef.current = false
    if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current)
    fadeTimerRef.current = null
    bootStartRef.current = Date.now()
    setBoot({
      phase: 'idle',
      progress: 4,
      label: '准备工作台',
      detail: '正在重启本地引擎',
      at: Date.now(),
    })
    setUiProgress(0)
    setSplashVisible(true)
    setSplashLeaving(false)
    setChatPage('loading')
    setChatError(null)
    void window.personWorkbench.restartDsh().then((next) => setState(next))
  }

  const startScreenshot = useCallback(async (): Promise<void> => {
    setShellNotice(null)
    try {
      const result = await window.personWorkbench.screenshot.start()
      if (!result.ok) setShellNotice(result.error ?? '无法开始截图')
    } catch (error) {
      setShellNotice(error instanceof Error ? error.message : String(error))
    }
  }, [])

  // 全局截图键注册失败时（被其他程序占用）至少还能在应用内触发截图；
  // 注册成功时只走 globalShortcut，避免同一次按键触发两次覆盖层。
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (settingsOpen) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      const openKey = settings?.shortcuts.openSettings
      if (openKey && matchesAccelerator(event, openKey)) {
        event.preventDefault()
        setSettingsOpen(true)
        return
      }
      const shotKey = settings?.shortcuts.screenshot
      if (shotKey && settings?.status.screenshot.ok === false && matchesAccelerator(event, shotKey)) {
        event.preventDefault()
        void startScreenshot()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settings, settingsOpen, startScreenshot])

  useEffect(() => {
    if (!shellNotice) return
    const timer = window.setTimeout(() => setShellNotice(null), 5_000)
    return () => window.clearTimeout(timer)
  }, [shellNotice])

  const bootError = state?.status === 'error' ? state.error : boot.error
  const splashError = bootError ?? (chatPage === 'failed' ? chatError : null)
  const bootReady = !splashError && state?.status === 'running' && chatPage === 'ready' && uiProgress >= 94
  const rawBootProgress = Math.max(boot.progress, uiProgress)
  const bootTarget = splashError ? Math.min(99, rawBootProgress) : bootReady ? 100 : Math.min(99, rawBootProgress)
  const bootLabel = splashError
    ? '启动失败'
    : bootReady
      ? '准备就绪'
      : chatPage === 'ready' && uiProgress < 94
        ? '载入工作台'
        : boot.label
  const bootDetail = splashError
    ? splashError
    : bootReady
      ? '本地工作台已连接'
      : chatPage === 'ready' && uiProgress < 94
        ? 'DSH 页面已就绪，正在连接插件'
        : boot.detail

  // 完成态至少展示 1.8s，再停留 0.6s 后淡出；慢启动则等真实阶段，不人为拖长。
  useEffect(() => {
    if (!splashVisible) return
    if (splashError) {
      setSplashLeaving(false)
      return
    }
    if (bootTarget < 100) return
    const elapsed = Date.now() - bootStartRef.current
    const delay = Math.max(0, BOOT_MIN_MS - elapsed) + BOOT_HOLD_MS
    const timer = window.setTimeout(() => {
      setSplashLeaving(true)
      fadeTimerRef.current = window.setTimeout(() => {
        setSplashVisible(false)
        fadeTimerRef.current = null
      }, BOOT_FADE_MS)
    }, delay)
    return () => {
      window.clearTimeout(timer)
      if (fadeTimerRef.current !== null) {
        window.clearTimeout(fadeTimerRef.current)
        fadeTimerRef.current = null
      }
    }
  }, [bootTarget, splashError, splashVisible])

  // 启动画面彻底移除后再抓截图缓存，避免第一次截图先闪一帧深色启动页。
  useEffect(() => {
    if (splashVisible || splashError) return
    void window.personWorkbench.screenshot.prewarm().catch(() => undefined)
  }, [splashVisible, splashError])

  const retrySplash = (): void => {
    if (state?.status === 'error') {
      restart()
      return
    }
    reload()
  }

  const handoffToChat = useCallback(async (text: string): Promise<boolean> => {
    const webview = chatRef.current
    if (chatReadyRef.current && webview?.executeJavaScript) {
      // 和 P-067 的 Git 交接一致：写入官方 Lexical 输入框，不自动发送。
      // 换行会被 Lexical 折叠，调用方用分号保持一段。
      const code = `(() => {
        const element = document.querySelector('textarea, [contenteditable="true"]');
        if (!element) return false;
        element.focus();
        document.execCommand('insertText', false, ${JSON.stringify(text)});
        return true;
      })()`
      try {
        const inserted = await webview.executeJavaScript(code)
        if (inserted === true) return true
      } catch {
        // webview 正在切换会话时可能拒绝执行；退到剪贴板，不丢内容。
      }
    }
    await window.personWorkbench.clipboard.writeText(text)
    return false
  }, [])

  const currentSessionId = activeWorkbench === 'memory'
    ? workbenchSessionsRef.current.memory ?? null
    : activeWorkbench === 'design'
      ? devSessionId ?? workbenchSessionsRef.current.design ?? null
      : devSessionId

  return (
    <div className="app">
      <TopBar
        state={state}
        statusText={statusText}
        isDev={isDev}
        running={running}
        screenshotShortcut={settings?.shortcuts.screenshot ?? ''}
        onScreenshot={() => void startScreenshot()}
        onOpenSettings={() => setSettingsOpen(true)}
        onReload={reload}
        onOpenDshSettings={openDshSettings}
      />

      <nav className="workbench-tabs" role="tablist" aria-label="工作台">
        {WORKBENCHES.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={activeWorkbench === item.id}
            aria-busy={workbenchSwitching && activeWorkbench === item.id ? true : undefined}
            className={`workbench-tab${activeWorkbench === item.id ? ' is-active' : ''}`}
            onClick={() => switchWorkbench(item.id)}
            disabled={!url}
            title={item.description}
          >
            <span>{item.label}</span>
            {item.status === 'planned' ? <small>规划中</small> : null}
            {taskDots[item.id] ? <span className="workbench-tab-task-dot" title="后台会话已完成" /> : null}
            {workbenchSwitching && activeWorkbench === item.id ? <span className="workbench-tab-dot" /> : null}
          </button>
        ))}
        <button
          type="button"
          className="workbench-session-trigger"
          onClick={() => setSessionCenterOpen(true)}
          disabled={!url}
          title="新建或查找当前工作台的会话"
        >
          会话
        </button>
        <button
          type="button"
          className="workbench-session-trigger is-new"
          onClick={() => void createSessionFromBar()}
          disabled={!url || creatingSession}
          title="在当前工作台新建一个会话"
        >
          {creatingSession ? '创建中…' : '新建会话'}
        </button>
      </nav>

      <main className="stage">
        {url ? (
          <div className={`workspace ${dragging ? 'is-dragging' : ''}`}>
            <section className={`pane pane-dev${activeWorkbench === 'dev' ? '' : ' is-hidden'}${paneEntering && activeWorkbench === 'dev' ? ' is-entering' : ''}`}>
              <DevWorkbenchPane
                port={state?.port ?? null}
                publishHost={publishHost}
                active={activeWorkbench === 'dev'}
                onOpenSession={handleDevSession}
                onRootChange={handleDevRootChange}
                rootRequest={rootRequest}
                devSideWidth={devSideWidth}
                maxDevSideWidth={maxSide}
                onDevSideWidthChange={setDevSideWidth}
              />
            </section>
            {activeWorkbench === 'memory' ? (
              <MemoryPane projectRoot={devRoot} sessionId={devSessionId} />
            ) : null}
            {activeWorkbench === 'design' ? (
              <DesignPane
                root={designRoot}
                projectRoot={devRoot}
                active={activeWorkbench === 'design'}
                changeSeq={designChangeSeq}
                onHandoff={handoffToChat}
              />
            ) : null}
            <div
              ref={dividerRef}
              className="divider"
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={finishDrag}
              onDoubleClick={() => setChatWidth(clampChatWidth(DEFAULT_LAYOUT.chatWidth, devSideWidth, viewportWidth))}
            />
            <div ref={chatPaneRef} className={`pane-right${activeWorkbench === 'dev' ? '' : ' is-chat-only'}`} style={{ width: chatWidth }}>
              <div
                className="publish-slot"
                ref={setPublishHost}
                style={{ flexBasis: `${publishRatio * 100}%` }}
              />
              <div
                ref={publishSplitRef}
                className="publish-splitter"
                onPointerDown={startVDrag}
                onPointerMove={moveVDrag}
                onPointerUp={endVDrag}
                onPointerCancel={endVDrag}
                onLostPointerCapture={finishVDrag}
                onDoubleClick={() => setPublishRatio(DEFAULT_LAYOUT.publishRatio)}
              />
              <dialog open className="chat-slot" aria-label="DSH 对话">
                <Pane
                  label="DSH"
                  url={url}
                  partition="persist:person-workbench-dsh"
                  className="pane-chat-inner"
                  onReady={chatReady}
                  onFail={chatFail}
                  register={registerChat}
                />
                {chatPage === 'failed' ? (
                  <div className="overlay">
                    <div className="card">
                      <div className="card-title">DSH 页面加载失败</div>
                      <div className="error">{chatError}</div>
                      <button type="button" className="primary" onClick={reload}>
                        重载页面
                      </button>
                    </div>
                  </div>
                ) : null}
              </dialog>
            </div>
          </div>
        ) : null}

        {!url && (starting || !state) ? (
          <div className="overlay">
            <div className="card">
              <div className="spinner" />
              <div className="card-title">正在启动 DSH</div>
            </div>
          </div>
        ) : null}

        {!url && state?.status === 'error' ? (
          <div className="overlay">
            <div className="card">
              <div className="card-title">DSH 启动失败</div>
              <div className="error">{state.error}</div>
              <div className="meta">Node: {state.nodePath ?? '未找到'}</div>
              <div className="meta">DSH_HOME: {state.dshHome}</div>
              <button type="button" className="primary" onClick={restart}>
                重试
              </button>
            </div>
          </div>
        ) : null}
      </main>
      {dragging ? (
        <div
          className="drag-shield"
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      ) : null}
      {vDragging ? (
        <div
          className="drag-shield vertical"
          onPointerMove={moveVDrag}
          onPointerUp={endVDrag}
          onPointerCancel={endVDrag}
        />
      ) : null}
      {splashVisible ? (
        <LaunchScreen
          progress={bootTarget}
          label={bootLabel}
          detail={bootDetail}
          error={splashError}
          leaving={splashLeaving}
          port={state?.port ?? null}
          onRetry={retrySplash}
        />
      ) : null}
      {sessionCenterOpen ? (
        <SessionCenter
          activeWorkbench={activeWorkbench}
          devRoot={devRoot}
          activeSessionId={currentSessionId}
          onClose={() => setSessionCenterOpen(false)}
          onOpen={openHistorySession}
        />
      ) : null}
      <SettingsDialog
        open={settingsOpen}
        state={settings}
        onState={setSettings}
        onClose={() => setSettingsOpen(false)}
      />
      {shellNotice ? (
        <div className="shell-toast" role="status">
          <span>{shellNotice}</span>
          <button type="button" onClick={() => setShellNotice(null)} title="关闭提示">
            ×
          </button>
        </div>
      ) : null}
    </div>
  )
}
