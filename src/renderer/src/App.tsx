import { useCallback, useEffect, useRef, useState } from 'react'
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
import type { DshState } from '../../shared/types'
import { DevWorkbenchPane } from './DevWorkbenchPane'
import { LaunchScreen } from './LaunchScreen'
import { SystemBadge } from './SystemBadge'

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

type WebviewElement = HTMLElement & {
  src: string
  reload?: () => void
  openDevTools?: () => void
  executeJavaScript?: (code: string) => Promise<unknown>
  insertCSS?: (css: string) => Promise<string>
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
  // 点击左栏 Git 按钮时，聊天页可能还在加载。提示词先存这里，等 chatReady 后再灌进输入框。
  const pendingPromptRef = useRef<string | null>(null)
  const chatReadyRef = useRef(false)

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
    lastSessionRef.current = sessionId
    const encoded = JSON.stringify(sessionId)
    const code = `window.__personWorkbenchLastSession=${encoded};window.dispatchEvent(new CustomEvent('person-workbench:open-session',{detail:{sessionId:${encoded}}}));`
    const webview = chatRef.current
    if (!webview?.executeJavaScript) {
      pendingSessionRef.current = sessionId
      return
    }
    let attempts = 0
    const send = (): void => {
      attempts += 1
      void webview.executeJavaScript?.(code).catch(() => {
        // webview 正在切换页面时 executeJavaScript 会失败；稍后再试。
      })
      if (attempts < 3) window.setTimeout(send, 500)
    }
    send()
  }, [])

  const registerChat = useCallback((element: WebviewElement | null): void => {
    chatRef.current = element
  }, [])

  // 只把提示词放进 DSH 输入框，不点发送：是否执行仍由用户决定。
  // DSH 的 composer 是 Lexical，直接改 textContent 不会同步；execCommand
  // 走浏览器原生编辑命令，能触发它的 input 处理并写入草稿。
  const prefillChat = useCallback((prompt: string): void => {
    const webview = chatRef.current
    if (!webview?.executeJavaScript || !chatReadyRef.current) {
      pendingPromptRef.current = prompt
      return
    }
    const encoded = JSON.stringify(prompt)
    const code = `(() => {
      const nodes = [...document.querySelectorAll('[data-composer-input="true"], [contenteditable="true"][role="textbox"]')];
      const el = nodes.find((node) => node.offsetParent !== null) || nodes[0];
      if (!el) return 'missing';
      el.focus();
      const selection = window.getSelection();
      if (!selection) return 'failed';
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      const current = (el.innerText || '').trim();
      // Lexical 的 execCommand 通道会把换行折叠掉，所以用可见分号隔开；
      // 强行插 <br> 会破坏它的编辑器状态，提示词保持一段更稳。
      const prefix = current ? '；' : '';
      const ok = document.execCommand('insertText', false, prefix + ${encoded});
      return ok ? 'ok' : 'failed';
    })()`
    let attempts = 0
    const deliver = (): void => {
      attempts += 1
      void webview
        .executeJavaScript?.(code)
        .then((result) => {
          if (result === 'ok') return
          if (attempts < 8) window.setTimeout(deliver, 300)
          else pendingPromptRef.current = prompt
        })
        .catch(() => {
          if (attempts < 8) window.setTimeout(deliver, 300)
          else pendingPromptRef.current = prompt
        })
    }
    deliver()
  }, [])

  // 右栏只保留对话：隐藏 DSH 顶部 view tab 条、会话标题栏和左侧栏。
  // 工作台入口已经在左侧原生栏，这些 DSH 导航在右栏是重复的；只通过
  // insertCSS 隐藏 DOM，不改官方 UI 代码。选择器优先用 data 属性和结构，
  // DSH 升级后失效时最多恢复显示，不影响聊天本身。
  const hideChatChrome = useCallback((): void => {
    const webview = chatRef.current
    if (!webview?.insertCSS) return
    const css = `
      [data-conversation-tabs] { display: none !important; }
      div:has(> [data-conversation-tabs]) { display: none !important; }
      [data-slot="sidebar"] { display: none !important; }
      div:has(> [data-slot="sidebar"]) { display: none !important; }
      [data-side="sidebar"], [data-width-handle="left"] { display: none !important; }
      [data-sidebar-opener="true"] { display: none !important; }
      header[data-window-drag="true"] { display: none !important; }
      [data-rightbar-collapsed] { grid-template-columns: 0 minmax(0, 1fr) 0 !important; }
    `
    const insert = (): void => {
      void webview.insertCSS?.(css).catch(() => {
        // 页面正在重载时 insertCSS 会失败，下次 dom-ready 会再插。
      })
    }
    insert()
    window.setTimeout(insert, 300)
  }, [])

  const chatReady = useCallback((): void => {
    chatReadyRef.current = true
    setChatPage('ready')
    setUiProgress((value) => Math.max(value, 78))
    hideChatChrome()
    const sessionId = pendingSessionRef.current ?? lastSessionRef.current
    pendingSessionRef.current = null
    if (sessionId) window.setTimeout(() => sendOpenSession(sessionId), 500)
    // 会话切换会重建 composer；等它落定后再灌提示词，避免写进上一个会话。
    const prompt = pendingPromptRef.current
    pendingPromptRef.current = null
    if (prompt) window.setTimeout(() => prefillChat(prompt), 1_200)
  }, [hideChatChrome, prefillChat, sendOpenSession])

  const chatFail = useCallback((message: string): void => {
    chatReadyRef.current = false
    setChatPage('failed')
    setChatError(message)
  }, [])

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

  const openDevTools = (): void => {
    chatRef.current?.openDevTools?.()
  }

  // 打开 DSH 原生设置。供应商/API Key/模型等配置都由 DSH 自己管理，壳只
  // 负责把用户送到原生入口，不另存一份配置；菜单是 DSH DOM，升级后若
  // 结构变化，按钮可能失效，但不影响聊天。
  const openDshSettings = (): void => {
    const webview = chatRef.current
    if (!webview?.executeJavaScript) return
    const code = `(() => {
      const click = (el) => { if (el) el.click() };
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find((el) => (el.innerText || '').includes('通用设置'));
      if (dialog) return 'focused';
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const account = () => document.querySelector('button[aria-label="账号菜单"]');
      const openDrawer = () => {
        const button = account();
        if (button && button.getBoundingClientRect().width > 0) return;
        click(document.querySelector('button[aria-label="打开侧边栏"]'));
      };
      setTimeout(() => {
        openDrawer();
        setTimeout(() => {
          click(account());
          setTimeout(() => {
            const item = [...document.querySelectorAll('button, [role="menuitem"]')].find((el) => (el.innerText || '').trim().startsWith('设置'));
            click(item);
          }, 600);
        }, 600);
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

  const retrySplash = (): void => {
    if (state?.status === 'error') {
      restart()
      return
    }
    reload()
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Person Workbench</div>
        <div className={`status ${state?.status ?? 'stopped'}`}>
          <span className="dot" />
          <span>{statusText}</span>
          {state?.reused ? <span className="tag">复用</span> : null}
          {isDev ? <span className="tag">DEV</span> : null}
        </div>
        <SystemBadge />
        <div className="spacer" />
        <button type="button" onClick={reload} disabled={!running} title="重新加载右侧 DSH 页面，不重启引擎">
          重载
        </button>
        <button type="button" onClick={openDshSettings} disabled={!running} title="打开 DSH 原生设置：账号、模型、插件">
          DSH设置
        </button>
        <button type="button" onClick={openDevTools} disabled={!running} title="打开右侧 DSH 页面的开发者工具">
          DevTools
        </button>
        <button type="button" onClick={restart} disabled={starting} title="重启本地 DSH 引擎；登录状态和会话文件保留">
          重启 DSH
        </button>
      </header>

      <main className="stage">
        {url ? (
          <div className={`workspace ${dragging ? 'is-dragging' : ''}`}>
            <section className="pane pane-dev">
              <DevWorkbenchPane
                port={state?.port ?? null}
                publishHost={publishHost}
                onOpenSession={sendOpenSession}
                onAskDsh={prefillChat}
                devSideWidth={devSideWidth}
                maxDevSideWidth={maxSide}
                onDevSideWidthChange={setDevSideWidth}
              />
            </section>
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
            <div ref={chatPaneRef} className="pane-right" style={{ width: chatWidth }}>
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
              <div className="chat-slot">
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
              </div>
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
    </div>
  )
}