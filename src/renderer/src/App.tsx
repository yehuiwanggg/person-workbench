import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement, RefObject } from 'react'
import type { BootProgress } from '../../shared/boot'
import { matchesAccelerator } from '../../shared/settings'
import type { SettingsState } from '../../shared/settings'
import type { DshState } from '../../shared/types'
import { WORKBENCHES } from '../../shared/workbench'
import type { OpenSessionResult } from '../../shared/session-center'
import { DesignPane } from './features/design/DesignPane'
import { DevWorkbenchPane } from './features/dev-workbench/DevWorkbenchPane'
import { LaunchScreen } from './LaunchScreen'
import { MemoryPane } from './features/memory/MemoryPane'
import { VideoWorkbenchPane } from './features/video/VideoWorkbenchPane'
import { ResourcesPage } from './features/resources/ResourcesPage'
import { SessionCenter } from './features/sessions/SessionCenter'
import { SettingsDialog } from './features/settings/SettingsDialog'
import { TopBar } from './components/TopBar'
import { useShellLayout } from './shell/useShellLayout'
import { useWorkbenchSessions } from './shell/useWorkbenchSessions'

const isDev = import.meta.env.DEV
const BOOT_MIN_MS = 1_800
const BOOT_HOLD_MS = 600
const BOOT_FADE_MS = 520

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
  className: string
  onReady: () => void
  onFail: (message: string) => void
  register: (element: WebviewElement | null) => void
  error?: string | null
}

function Pane(props: PaneProps): ReactElement {
  const ref = useRef<HTMLElement | null>(null)
  const { label, url, className, onReady, onFail, register, error } = props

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
  const [chatAttempt, setChatAttempt] = useState(0)
  const [chatPage, setChatPage] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [chatError, setChatError] = useState<string | null>(null)
  const {
    chatWidth, devSideWidth, setDevSideWidth, maxSide, publishRatio, publishHost,
    setPublishHost, chatPaneRef, dragging, vDragging, chatDivider, publishDivider,
  } = useShellLayout()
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
  /** 资源页不依赖 DSH，单独一层页面状态；不塞进 WORKBENCHES 避免影响会话路由。 */
  const [resourcesOpen, setResourcesOpen] = useState(false)
  const [resourcesMounted, setResourcesMounted] = useState(false)
  const [shellNotice, setShellNotice] = useState<string | null>(null)
  // 打开新会话后，旧会话的延迟重试失效。
  const openSessionSeqRef = useRef(0)
  const [paneEntering, setPaneEntering] = useState(false)
  const bootStartRef = useRef(Date.now())
  const fadeTimerRef = useRef<number | null>(null)
  const chatRef = useRef<WebviewElement | null>(null)
  const pendingSessionRef = useRef<string | null>(null)
  const lastSessionRef = useRef<string | null>(null)
  /** 右侧聊天最近一次被插件确认已交给官方 UI 的会话。 */
  const chatSyncedSessionRef = useRef<string | null>(null)
  const openResolversRef = useRef(new Map<number, (result: OpenSessionResult) => void>())
  const chatReadyRef = useRef(false)
  /** 当前注入到 DSH webview 的 chrome CSS 句柄，改设置时先撤掉旧的再插新的。 */
  const chromeCssKeyRef = useRef<string | null>(null)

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

  // 左栏选中目录后，把对应 DSH 会话交给官方客户端打开。这里不 reload，
  // 而是给 dev-workbench 插件派发事件；插件在页面内调 uiWorkspace.openSession。
  // 每次请求带序号，插件只执行最新一次并回报结果；壳层按结果确认，不靠固定延时猜测。
  const sendOpenSession = useCallback((sessionId: string): Promise<OpenSessionResult> => {
    const seq = ++openSessionSeqRef.current
    // 旧请求立即失效：它即使稍后成功也不能再把聊天切回旧会话。
    for (const [key, resolve] of openResolversRef.current) {
      if (key < seq) {
        resolve('failed')
        openResolversRef.current.delete(key)
      }
    }
    lastSessionRef.current = sessionId
    const webview = chatRef.current
    // 刷新时 webview 元素的 executeJavaScript 已存在，但 guest 还没 dom-ready；
    // 提前调用会同步抛 "The WebView must be attached..."。这里先挂起，
    // 等 chatReady 后再统一补发，避免恢复 tab 时弹错误提示。
    if (!chatReadyRef.current || !webview?.executeJavaScript) {
      pendingSessionRef.current = sessionId
      return Promise.resolve('pending')
    }
    return new Promise<OpenSessionResult>((resolve) => {
      openResolversRef.current.set(seq, resolve)
      let attempts = 0
      const settle = (result: OpenSessionResult): void => {
        const pending = openResolversRef.current.get(seq)
        if (!pending) return
        openResolversRef.current.delete(seq)
        pending(result)
      }
      const code = `(() => {
        const sessionId = ${JSON.stringify(sessionId)};
        const seq = ${seq};
        window.__personWorkbenchLastSession = sessionId;
        window.__personWorkbenchLastSessionSeq = seq;
        window.__personWorkbenchOpenResult = null;
        window.dispatchEvent(new CustomEvent('person-workbench:open-session', { detail: { sessionId, seq } }));
        return window.__personWorkbenchOpenResult;
      })()`
      const send = (): void => {
        // 快速切换时，旧会话的重试必须作废，否则会抢回新会话。
        if (seq !== openSessionSeqRef.current) {
          settle('failed')
          return
        }
        attempts += 1
        const retry = (): void => {
          if (seq !== openSessionSeqRef.current) {
            settle('failed')
            return
          }
          if (attempts < 12) window.setTimeout(send, 500)
          else settle('failed')
        }
        const finish = (result: unknown): void => {
          if (seq !== openSessionSeqRef.current) {
            settle('failed')
            return
          }
          if (result && typeof result === 'object' && (result as { seq?: unknown }).seq === seq) {
            const value = result as { ok?: unknown; sessionId?: unknown }
            if (value.ok === true && value.sessionId === sessionId) {
              chatSyncedSessionRef.current = sessionId
              settle('ok')
            } else {
              settle('failed')
            }
            return
          }
          // 插件还没加载或桥还没就绪，保持同一序号稍后再试。
          retry()
        }
        try {
          const task = webview.executeJavaScript?.(code)
          if (task && typeof task.then === 'function') {
            task.then(finish).catch(() => {
              // webview 正在切换页面时 executeJavaScript 会失败；稍后再试。
              retry()
            })
          } else {
            finish(undefined)
          }
        } catch {
          // guest 尚未挂载时同步抛错，等下一轮重试。
          retry()
        }
      }
      send()
    })
  }, [])

  const registerChat = useCallback((element: WebviewElement | null): void => {
    chatRef.current = element
  }, [])

  const {
    activeWorkbench, workbenchSwitching, taskDots, devRoot, devSessionId,
    designRoot, designProjects, linkedDevRoot, designChangeSeq, designSessionId,
    videoProjectRoot, videoProjects, videoWorkspaces, videoDefaultWorkspace, videoSessionId,
    rootRequest, currentSessionId, sessionCenterOpen,
    setSessionCenterOpen, creatingSession, switchWorkbench, handleDevRootChange,
    selectVideoProject, forgetVideoProject, handleDevSession, openHistorySession, createSessionFromBar,
    addVideoWorkspace, selectDesignProject, createDesignProject, openDesignFolder, linkDesignProject,
    removeDesignProject,
  } = useWorkbenchSessions({ url, port: state?.port ?? null, sendOpenSession, setShellNotice })

  const memoryProjects = [
    ...(devRoot ? [{ root: devRoot, name: devRoot.split(/[\\/]/).filter(Boolean).pop() ?? devRoot, workbench: 'dev' }] : []),
    ...designProjects.map(item => ({ root: item.root, name: item.name, workbench: 'design' })),
    ...videoProjects.map(item => ({ root: item.root, name: item.name, workbench: 'video' })),
  ]
  const memorySources = [
    ...(devSessionId && devRoot ? [{ sessionId: devSessionId, label: `开发 · ${memoryProjects[0]?.name ?? '当前项目'}`, root: devRoot, workbench: 'dev' }] : []),
    ...(designSessionId && designRoot ? [{ sessionId: designSessionId, label: `设计 · ${designProjects.find(item => item.root === designRoot)?.name ?? '当前设计'}`, root: designRoot, workbench: 'design' }] : []),
    ...(videoSessionId && videoProjectRoot ? [{ sessionId: videoSessionId, label: `视频 · ${videoProjects.find(item => item.root === videoProjectRoot)?.name ?? '当前片子'}`, root: videoProjectRoot, workbench: 'video' }] : []),
  ]
  const defaultMemorySource = activeWorkbench === 'design'
    ? designSessionId ?? null
    : activeWorkbench === 'video'
      ? videoSessionId ?? null
      : devSessionId ?? designSessionId ?? videoSessionId ?? null

  // 开发页保持挂载，切回工作台时重新播放入场动画。
  useLayoutEffect(() => {
    setPaneEntering(true)
    const timer = window.setTimeout(() => setPaneEntering(false), 220)
    return () => window.clearTimeout(timer)
  }, [activeWorkbench])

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
    chatSyncedSessionRef.current = null
    setChatPage('ready')
    setUiProgress((value) => Math.max(value, 78))
    hideChatChrome()
    const sessionId = pendingSessionRef.current ?? lastSessionRef.current
    pendingSessionRef.current = null
    if (sessionId) {
      window.setTimeout(() => {
        // 等待期间用户可能又点了别的会话；只补发仍然最新的那一个。
        if (!chatReadyRef.current || lastSessionRef.current !== sessionId) return
        void sendOpenSession(sessionId)
      }, 500)
    }
  }, [hideChatChrome, sendOpenSession])

  const chatFail = useCallback((message: string): void => {
    chatReadyRef.current = false
    chatSyncedSessionRef.current = null
    // 页面重载后旧的 CSS 句柄已失效，别拿它去撤新页面的样式。
    chromeCssKeyRef.current = null
    setChatPage('failed')
    setChatError(message)
  }, [])

  // 主进程拒绝挂载时不会触发 did-fail-load，给用户保留重启入口。
  useEffect(() => {
    if (!url || chatPage !== 'loading') return
    const timeout = window.setTimeout(() => chatFail('DSH 页面加载超时，请重试'), 30_000)
    return () => window.clearTimeout(timeout)
  }, [url, chatPage, chatFail])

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
    chatSyncedSessionRef.current = null
    if (chatPage === 'failed') setChatAttempt(value => value + 1)
    else chatRef.current?.reload?.()
    setChatPage('loading')
    setChatError(null)
  }

  // 打开 DSH 原生设置。供应商/API Key/模型等配置都由 DSH 自己管理，壳只负责
  // 把用户送到原生入口，不另存一份配置；菜单是 DSH DOM，升级后结构变化时
  // 按钮可能失效，但不影响聊天。
  // 右侧 DSH 栏较窄，侧边栏以隐藏的模态渲染，其外层祖先带 inert。inert 会让
  // 账号菜单刚点开就关闭；点击瞬间临时解除，等设置面板打开后再还原。
  const openDshSettings = (): void => {
    const webview = chatRef.current
    if (!webview?.executeJavaScript) return
    const code = `(() => {
      const click = (el) => { if (el) el.click() };
      const accountButton = () => document.querySelector('[data-slot="sidebar.settings"] button[data-signed-out]') || document.querySelector('button[aria-label="账号菜单"], button[aria-label="Account menu"]');
      const settingsDialog = () => document.querySelector('[role="dialog"][data-shortcut-modal="settings"]') || [...document.querySelectorAll('[role="dialog"]')].find((el) => /(通用设置|General)/.test(el.innerText || ''));
      if (settingsDialog()) return 'focused';
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const liftedInert = [];
      const liftInert = () => {
        let node = accountButton();
        while (node) {
          if (node.inert) {
            liftedInert.push(node);
            node.inert = false;
          }
          node = node.parentElement;
        }
      };
      const dropInert = () => {
        liftedInert.forEach((el) => { el.inert = true });
      };
      liftInert();
      setTimeout(() => {
        click(accountButton());
        setTimeout(() => {
          const label = (el) => ((el.innerText || '').trim().split('\\n')[0] || '');
          const item = [...document.querySelectorAll('[role="menuitem"], button')].find((el) => /^(设置|Settings)$/.test(label(el)));
          click(item);
          // 等设置面板接管焦点后再还原；菜单若没打开，还原 inert 会把它关掉。
          setTimeout(dropInert, 300);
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
    const desired = lastSessionRef.current
    // 只有右侧已确认打开目标会话时才写入输入框，避免把交接内容插进别的聊天。
    if (chatReadyRef.current && webview?.executeJavaScript && desired && chatSyncedSessionRef.current === desired) {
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
            className={`workbench-tab${activeWorkbench === item.id && !resourcesOpen ? ' is-active' : ''}`}
            onClick={() => {
              setResourcesOpen(false)
              void switchWorkbench(item.id)
            }}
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
          role="tab"
          aria-selected={resourcesOpen}
          className={`workbench-tab${resourcesOpen ? ' is-active' : ''}`}
          onClick={() => {
            setResourcesMounted(true)
            setResourcesOpen(true)
          }}
          title="数据库连接与 SQL"
        >
          <span>资源</span>
        </button>
        <button
          type="button"
          className="workbench-session-trigger"
          onClick={() => {
            setResourcesOpen(false)
            setSessionCenterOpen(true)
          }}
          disabled={!url}
          title="新建或查找当前工作台的会话"
        >
          会话
        </button>
        <button
          type="button"
          className="workbench-session-trigger is-new"
          onClick={() => {
            setResourcesOpen(false)
            void createSessionFromBar()
          }}
          disabled={!url || creatingSession || resourcesOpen}
          title={resourcesOpen ? '资源工作台保持独立，不在这里新建会话' : '在当前工作台新建一个会话'}
        >
          {creatingSession ? '创建中…' : '新建会话'}
        </button>
      </nav>

      <main className="stage">
        {resourcesMounted ? (
          <div className="resources-keepalive" style={resourcesOpen ? undefined : { display: 'none' }}>
            <ResourcesPage />
          </div>
        ) : null}
        {url ? (
          <div
            className={`workspace ${dragging ? 'is-dragging' : ''}`}
            style={resourcesOpen ? { display: 'none' } : undefined}
          >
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
              <MemoryPane
                projectRoot={devRoot}
                projects={memoryProjects}
                sources={memorySources}
                defaultSourceSessionId={defaultMemorySource}
              />
            ) : null}
            {activeWorkbench === 'design' ? (
              <DesignPane
                root={designRoot}
                projectRoot={linkedDevRoot}
                active={activeWorkbench === 'design'}
                changeSeq={designChangeSeq}
                onHandoff={handoffToChat}
                projects={designProjects}
                linkedDevRoot={linkedDevRoot}
                devRoot={devRoot}
                onSelectProject={selectDesignProject}
                onCreateProject={(name, linked) => createDesignProject(name, linked)}
                onOpenFolder={() => openDesignFolder()}
                onLinkDev={(dev) => designRoot ? linkDesignProject(designRoot, dev) : Promise.resolve()}
                onRemoveProject={removeDesignProject}
              />
            ) : null}
            {activeWorkbench === 'video' ? (
              <VideoWorkbenchPane
                workspaces={videoWorkspaces}
                defaultWorkspaceRoot={videoDefaultWorkspace}
                initialProjectRoot={videoProjectRoot}
                active={activeWorkbench === 'video'}
                onHandoff={handoffToChat}
                onProjectChange={selectVideoProject}
                onProjectDeleted={forgetVideoProject}
                onAddWorkspace={addVideoWorkspace}
              />
            ) : null}
            <div className="divider" {...chatDivider} />
            <div ref={chatPaneRef} className={`pane-right${activeWorkbench === 'dev' ? '' : ' is-chat-only'}`} style={{ width: chatWidth }}>
              <div
                className="publish-slot"
                ref={setPublishHost}
                style={{ flexBasis: `${publishRatio * 100}%` }}
              />
              <div className="publish-splitter" {...publishDivider} />
              <dialog open className="chat-slot" aria-label="DSH 对话">
                <Pane
                  key={chatAttempt}
                  label="DSH"
                  url={url}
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

        {!resourcesOpen && !url && (starting || !state) ? (
          <div className="overlay">
            <div className="card">
              <div className="spinner" />
              <div className="card-title">正在启动 DSH</div>
            </div>
          </div>
        ) : null}

        {!resourcesOpen && !url && state?.status === 'error' ? (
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
          onPointerMove={chatDivider.onPointerMove}
          onPointerUp={chatDivider.onPointerUp}
          onPointerCancel={chatDivider.onPointerCancel}
        />
      ) : null}
      {vDragging ? (
        <div
          className="drag-shield vertical"
          onPointerMove={publishDivider.onPointerMove}
          onPointerUp={publishDivider.onPointerUp}
          onPointerCancel={publishDivider.onPointerCancel}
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
          designRoot={designRoot}
          videoProjectRoot={videoProjectRoot}
          designProjects={designProjects}
          videoProjects={videoProjects}
          videoWorkspaces={videoWorkspaces}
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
