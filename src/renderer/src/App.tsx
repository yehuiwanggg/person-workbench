import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement, RefObject } from 'react'
import type { DshState } from '../../shared/types'

const isDev = import.meta.env.DEV
const MIN_CHAT_WIDTH = 340

function clampChatWidth(width: number): number {
  const max = Math.max(MIN_CHAT_WIDTH, Math.min(window.innerWidth * 0.6, window.innerWidth - MIN_CHAT_WIDTH))
  return Math.max(MIN_CHAT_WIDTH, Math.min(max, width))
}

type WebviewElement = HTMLElement & {
  src: string
  reload?: () => void
  openDevTools?: () => void
  executeJavaScript?: (code: string) => Promise<unknown>
}

interface WebviewFailEvent extends Event {
  errorCode?: number
  errorDescription?: string
}

/**
 * 左侧工作台只借用官方 DSH 页面里的「开发工作台」面板：
 * - 隐藏 DSH 自带的侧栏，让插件面板占满整个 webview；
 * - 点一次侧栏里的「开发工作台」入口，切到插件面板；
 * - 首次登录提示会挡住面板，这里只在这个 webview 里关掉，不影响右侧聊天登录。
 * 全部靠官方 DOM，DSH 升级后选择器可能要跟着改。
 */
const PREPARE_DEV_PANE = `(() => {
  if (window.__pwDevPrepared) return 'already';
  window.__pwDevPrepared = true;
  const style = document.createElement('style');
  style.textContent =
    '.pw-dev-host{grid-template-columns:0 1fr 0 !important}' +
    '.pw-dev-host>[class*="sidebarCol"]{display:none !important}' +
    '.pw-dev-host>[data-side="sidebar"]{display:none !important}';
  document.head.appendChild(style);
  const apply = () => {
    const side = document.querySelector('[class*="sidebarCol"]');
    const handle = document.querySelector('[data-side="sidebar"]');
    const frame = (side && side.parentElement) || (handle && handle.parentElement);
    if (frame) frame.classList.add('pw-dev-host');
    const modal = [...document.querySelectorAll('div')].find((el) => {
      const s = getComputedStyle(el);
      return s.position === 'fixed' && Number(s.zIndex) >= 900 && (el.innerText || '').trim().startsWith('开始使用');
    });
    if (modal) modal.style.display = 'none';
    const button = document.querySelector('[aria-label="开发工作台"]');
    if (button && !window.__pwWorkbenchOpened) {
      window.__pwWorkbenchOpened = true;
      button.click();
    }
  };
  apply();
  const timer = setInterval(apply, 300);
  setTimeout(() => clearInterval(timer), 20000);
  return 'ok';
})()`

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
  const [devError, setDevError] = useState<string | null>(null)
  const [chatWidth, setChatWidth] = useState(420)
  const [dragging, setDragging] = useState(false)
  const devRef = useRef<WebviewElement | null>(null)
  const chatRef = useRef<WebviewElement | null>(null)
  const dividerRef = useRef<HTMLDivElement | null>(null)
  const chatPaneRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    latest: number
  } | null>(null)
  const rafRef = useRef<number | null>(null)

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

  const url = state?.url ?? null

  useEffect(() => {
    if (!url) return
    setChatPage('loading')
    setChatError(null)
    setDevError(null)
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
    drag.latest = clampChatWidth(drag.startWidth + drag.startX - event.clientX)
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

  useEffect(() => {
    const end = (): void => finishDrag()
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
    }
  }, [finishDrag])

  useEffect(() => {
    const onResize = (): void => setChatWidth((width) => clampChatWidth(width))
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      document.body.classList.remove('dragging')
    }
  }, [])

  const registerDev = useCallback((element: WebviewElement | null): void => {
    devRef.current = element
  }, [])

  const registerChat = useCallback((element: WebviewElement | null): void => {
    chatRef.current = element
  }, [])

  const prepareDev = useCallback((): void => {
    const element = devRef.current
    if (!element?.executeJavaScript) return
    void element.executeJavaScript(PREPARE_DEV_PANE).catch(() => {
      // 插件没装或 DOM 变了：左侧就保留官方 DSH 页面，不阻塞右侧聊天。
    })
  }, [])

  const chatReady = useCallback((): void => {
    setChatPage('ready')
  }, [])

  const chatFail = useCallback((message: string): void => {
    setChatPage('failed')
    setChatError(message)
  }, [])

  const devFail = useCallback((message: string): void => {
    setDevError(message)
  }, [])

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
    devRef.current?.reload?.()
    chatRef.current?.reload?.()
    setChatPage('loading')
    setChatError(null)
    setDevError(null)
  }

  const openDevTools = (): void => {
    chatRef.current?.openDevTools?.()
  }

  const restart = (): void => {
    setChatPage('loading')
    setChatError(null)
    setDevError(null)
    void window.personWorkbench.restartDsh().then((next) => setState(next))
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
        <div className="spacer" />
        <button type="button" onClick={reload} disabled={!running}>
          重载
        </button>
        <button type="button" onClick={openDevTools} disabled={!running}>
          DevTools
        </button>
        <button type="button" onClick={restart} disabled={starting}>
          重启 DSH
        </button>
      </header>

      <main className="stage">
        {url ? (
          <div className={`workspace ${dragging ? 'is-dragging' : ''}`}>
            <Pane
              label="开发工作台"
              url={url}
              partition="persist:person-workbench-dev"
              className="pane-dev"
              onReady={prepareDev}
              onFail={devFail}
              register={registerDev}
              error={devError}
            />
            <div
              ref={dividerRef}
              className="divider"
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={finishDrag}
              onDoubleClick={() => setChatWidth(clampChatWidth(420))}
            />
            <div ref={chatPaneRef} className="pane-chat" style={{ width: chatWidth }}>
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
    </div>
  )
}