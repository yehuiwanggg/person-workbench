import { useEffect, useRef, useState } from 'react'
import type { ReactElement, RefObject } from 'react'
import type { DshState } from '../../shared/types'

const isDev = import.meta.env.DEV

type WebviewElement = HTMLElement & {
  reload?: () => void
  openDevTools?: () => void
}

interface WebviewFailEvent extends Event {
  errorCode?: number
  errorDescription?: string
}

export function App(): ReactElement {
  const [state, setState] = useState<DshState | null>(null)
  const [page, setPage] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [pageError, setPageError] = useState<string | null>(null)
  const webviewRef = useRef<WebviewElement | null>(null)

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
    const element = webviewRef.current
    if (!element || !url) return

    setPage('loading')
    setPageError(null)

    const onStart = (): void => setPage('loading')
    const onStop = (): void => setPage('ready')
    const onFail = (event: Event): void => {
      const detail = event as WebviewFailEvent
      setPage('failed')
      setPageError(`${detail.errorDescription ?? '加载失败'}（${detail.errorCode ?? '未知错误'}）`)
    }

    element.addEventListener('did-start-loading', onStart)
    element.addEventListener('did-stop-loading', onStop)
    element.addEventListener('did-fail-load', onFail)

    return () => {
      element.removeEventListener('did-start-loading', onStart)
      element.removeEventListener('did-stop-loading', onStop)
      element.removeEventListener('did-fail-load', onFail)
    }
  }, [url])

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
    webviewRef.current?.reload?.()
  }

  const openDevTools = (): void => {
    webviewRef.current?.openDevTools?.()
  }

  const restart = (): void => {
    setPage('loading')
    setPageError(null)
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
          <webview
            ref={webviewRef as unknown as RefObject<HTMLElement>}
            className="dsh-frame"
            src={url}
            partition="persist:person-workbench-dsh"
            allowpopups=""
            webpreferences="contextIsolation=yes,sandbox=yes"
          />
        ) : null}

        {!url && (starting || !state) ? (
          <div className="overlay">
            <div className="card">
              <div className="spinner" />
              <div className="card-title">正在启动 DSH</div>
              <div className="muted">首次启动需要几秒。</div>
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

        {url && page === 'failed' ? (
          <div className="overlay">
            <div className="card">
              <div className="card-title">DSH 页面加载失败</div>
              <div className="error">{pageError}</div>
              <button type="button" className="primary" onClick={reload}>
                重载页面
              </button>
            </div>
          </div>
        ) : null}
      </main>
    </div>
  )
}