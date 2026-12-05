import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { TerminalSessionState } from '../hooks/useLocalTerminals'

interface XtermSessionProps {
  session: TerminalSessionState
  active: boolean
  visible: boolean
  subscribe: (id: string, listener: (chunk: string) => void) => () => void
  subscribeExit: (id: string, listener: (exitCode: number) => void) => () => void
}

function XtermSession({ session, active, visible, subscribe, subscribeExit }: XtermSessionProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'Cascadia Mono, Consolas, "Microsoft YaHei UI", monospace',
      fontSize: 12,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: {
        background: '#f8faf8',
        foreground: '#2a332e',
        cursor: '#2f5d50',
        selectionBackground: '#d9e8df',
        black: '#2a332e',
        red: '#b4493f',
        green: '#2f6b4f',
        yellow: '#a06a28',
        blue: '#38618c',
        magenta: '#7a4c74',
        cyan: '#2f6f73',
        white: '#e3e7e4',
        brightBlack: '#6e7872',
        brightRed: '#c8645b',
        brightGreen: '#3f8564',
        brightYellow: '#bd843d',
        brightBlue: '#4d7cab',
        brightMagenta: '#96618f',
        brightCyan: '#3f8b90',
        brightWhite: '#ffffff',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term
    fitRef.current = fit
    requestAnimationFrame(() => {
      try {
        fit.fit()
      } catch {
        // 容器还没量出尺寸时 fit 会抛；ResizeObserver 会再试一次。
      }
    })
    const offData = subscribe(session.id, (chunk) => term.write(chunk))
    const offInput = term.onData((data) => window.personWorkbench.localTerminal.write(session.id, data))
    const offExit = subscribeExit(session.id, (exitCode) => {
      term.write(`\r\n\x1b[90m[进程已退出，code ${exitCode}]\x1b[0m\r\n`)
    })
    const observer = new ResizeObserver(() => {
      if (!visible) return
      try {
        fit.fit()
        window.personWorkbench.localTerminal.resize(session.id, term.cols, term.rows)
      } catch {
        // 隐藏中的容器尺寸为 0，等切回来再 fit。
      }
    })
    observer.observe(host)
    return () => {
      observer.disconnect()
      offData()
      offInput.dispose()
      offExit()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // 会话 id 是终端的生命周期；visible 变化只做 fit，不能重建终端。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, subscribe, subscribeExit])

  useEffect(() => {
    if (!visible || !active) return
    const frame = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
        if (termRef.current) {
          window.personWorkbench.localTerminal.resize(
            session.id,
            termRef.current.cols,
            termRef.current.rows,
          )
          termRef.current.focus()
        }
      } catch {
        // 容器尚未布局完成，下一次 ResizeObserver 会补。
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [active, visible, session.id])

  return (
    <div
      ref={hostRef}
      className={`dev-term-xterm${visible && active ? '' : ' is-hidden'}`}
      aria-hidden={!visible || !active}
    />
  )
}

interface LocalTerminalPanelProps {
  path: string | null
  sessions: TerminalSessionState[]
  activeId: string | null
  onSelect: (id: string) => void
  onCreate: (path: string) => void
  onClose: (id: string) => void
  subscribe: (id: string, listener: (chunk: string) => void) => () => void
  subscribeExit: (id: string, listener: (exitCode: number) => void) => () => void
}

export function LocalTerminalPanel({
  path,
  sessions,
  activeId,
  onSelect,
  onCreate,
  onClose,
  subscribe,
  subscribeExit,
}: LocalTerminalPanelProps) {
  const current = path ? sessions.filter((item) => item.path === path) : []
  const active = current.find((item) => item.id === activeId) ?? current[0] ?? null

  const close = (session: TerminalSessionState): void => {
    if (session.running && !window.confirm('终端仍在执行，确定关闭？')) return
    onClose(session.id)
  }

  return (
    <div className="dev-term">
      <div className="dev-term-bar">
        <span className="dev-term-path" title={path ?? ''}>
          PowerShell · {path ?? '未选择项目'}
        </span>
        <div className="dev-term-tabs" role="tablist" aria-label="终端">
          {current.map((session) => (
            <div className={`dev-term-tab${session.id === active?.id ? ' is-active' : ''}`} key={session.id}>
              <button
                type="button"
                role="tab"
                aria-selected={session.id === active?.id}
                className="dev-term-tab-main"
                onClick={() => onSelect(session.id)}
                title={session.running ? '运行中' : '已退出'}
              >
                <span className={`dev-term-dot${session.running ? ' is-running' : ''}`} />
                终端 {session.ordinal}
              </button>
              <button
                type="button"
                className="dev-term-tab-close"
                onClick={() => close(session)}
                title="关闭终端"
                aria-label={`关闭终端 ${session.ordinal}`}
              >
                ×
              </button>
            </div>
          ))}
          {path ? (
            <button
              type="button"
              className="dev-term-add"
              onClick={() => onCreate(path)}
              title="新建终端"
              aria-label="新建终端"
            >
              +
            </button>
          ) : null}
        </div>
      </div>
      <div className="dev-term-body">
        {!path || !current.length ? (
          <div className="dev-term-empty">从项目卡片的终端按钮打开一个终端。</div>
        ) : (
          sessions.map((session) => (
            <XtermSession
              key={session.id}
              session={session}
              active={session.id === active?.id}
              visible={session.path === path}
              subscribe={subscribe}
              subscribeExit={subscribeExit}
            />
          ))
        )}
      </div>
    </div>
  )
}