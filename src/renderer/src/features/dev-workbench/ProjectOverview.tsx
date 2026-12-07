import { useEffect, useMemo, useRef, useState } from 'react'
import type { DevRunnable, DevServer, MavenGoal } from '../../../../shared/dev-workbench'
import { isMavenTarget, isPathUnder, relativeLabel, serverLabel, tabClosable } from './dev-workbench-ui'
import { runtimeVersionLabel } from './project-runtime'

interface ProjectOverviewProps {
  root: string | null
  items: DevRunnable[]
  activePath: string | null
  busy: string | null
  hotPath: string | null
  hotEnabled: boolean
  serverForPath: (path: string) => DevServer | null
  onOpen: (path: string) => void
  onRecord: (path: string) => void
  onStart: (path: string) => void
  onStop: (path: string) => void
  onBuild: (path: string) => void
  onMaven: (path: string, goal: MavenGoal) => void
  onPreview: (path: string) => void
  onGit: (path: string) => void
  onHot: (path: string) => void
  onTerminal: (path: string) => void
  onPickFolder: () => void
  onPickProject: () => void
  onConfig: (item: DevRunnable) => void
  onRefresh: () => void
}

function targetLabel(item: DevRunnable): string {
  if (item.framework) return item.framework
  if (item.kind) return item.kind
  return item.miniprogram ? '小程序' : '项目'
}

function isCardItem(item: DevRunnable): boolean {
  return Boolean(item.devCommand || item.buildCommand || item.testCommand || item.miniprogram || item.hbuilderx)
}

function relativeTime(value?: number | null): string {
  if (!value) return ''
  const diff = Math.max(0, Date.now() - value)
  const minute = 60_000
  if (diff < minute) return '刚刚'
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`
  return `${Math.floor(diff / (24 * 60 * minute))} 天前`
}

function lastLine(server: DevServer | null): string {
  if (!server) return '尚未启动'
  // 最近一行输出比“启动于 X / 退出码 N”更能说明当前卡在哪一步；
  // 没有输出时仍用状态文案兜底。
  const output = server.outputLast?.trim()
  if (output) return output
  if (server.status === 'starting' || server.status === 'installing') return '正在启动'
  if (server.exit != null && (server.status === 'exited' || server.status === 'error')) {
    return `退出码 ${server.exit}`
  }
  const at = relativeTime(server.startedAt)
  if (at) return `${at}启动`
  return server.status === 'running' ? '运行中' : '尚未启动'
}

function PlayIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5l11 7-11 7z" fill="currentColor" />
    </svg>
  )
}

function StopIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
    </svg>
  )
}

function PreviewIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  )
}

function GitIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="5" r="2" />
      <circle cx="18" cy="7" r="2" />
      <circle cx="6" cy="19" r="2" />
      <path d="M6 7v10M8 5h6a4 4 0 0 1 4 4" />
    </svg>
  )
}

function BoltIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
    </svg>
  )
}

function CubeIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m21 8-9-5-9 5 9 5 9-5z" />
      <path d="M3 8v8l9 5 9-5V8M12 13v8" />
    </svg>
  )
}

function TerminalIcon(): JSX.Element {
  return (
    <svg className="dev-tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m7 10 3 2-3 2M13 14h4" />
    </svg>
  )
}

export function ProjectOverview({
  root,
  items,
  activePath,
  busy,
  hotPath,
  hotEnabled,
  serverForPath,
  onOpen,
  onRecord,
  onStart,
  onStop,
  onBuild,
  onMaven,
  onPreview,
  onGit,
  onHot,
  onTerminal,
  onPickFolder,
  onPickProject,
  onConfig,
  onRefresh,
}: ProjectOverviewProps) {
  const [mavenOpen, setMavenOpen] = useState<string | null>(null)
  const [icons, setIcons] = useState<Record<string, string | null>>({})
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({})
  const requestedIcons = useRef(new Set<string>())
  const [iconTick, setIconTick] = useState(0)
  const mounted = useRef(true)
  useEffect(() => {
    // StrictMode 会先执行一次 setup/cleanup 再重新 setup；这里必须在 setup 里复位，
    // 否则第一次 cleanup 把 mounted 永久置 false，所有图标请求结果都会被丢掉。
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const workspaceItems = useMemo(
    () => items.filter((item) =>
      (!root || isPathUnder(item.path, root)) &&
      (isCardItem(item) || !tabClosable(serverForPath(item.path)?.status)),
    ),
    [items, root, serverForPath],
  )

  useEffect(() => {
    if (!mavenOpen) return
    const close = (): void => setMavenOpen(null)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [mavenOpen])

  // 图标文件替换不会改变 scan 结果，单靠 items 更新感知不到。
  // 每 15 秒重新请求一次；主进程图标缓存同样是 15 秒，跳过缓存拿到新内容。
  useEffect(() => {
    const timer = setInterval(() => {
      requestedIcons.current.clear()
      setFailedIcons({})
      setIconTick((tick) => tick + 1)
    }, 15_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    // 图标请求可能比 items 的下一次更新慢；不能把 alive 挂在本次 effect 上，
    // 否则扫描状态一刷新就会丢掉已经返回的图标，而 requestedIcons 又阻止重试。
    for (const item of workspaceItems) {
      if (requestedIcons.current.has(item.path)) continue
      requestedIcons.current.add(item.path)
      void window.personWorkbench.devWorkbench
        .projectIcon(item.path)
        .then((data) => {
          if (mounted.current) setIcons((current) => ({ ...current, [item.path]: data }))
        })
        .catch(() => {
          if (mounted.current) setIcons((current) => ({ ...current, [item.path]: null }))
        })
    }
  }, [workspaceItems, iconTick])

  const cards = useMemo(
    () =>
      workspaceItems.map((item) => {
        const server = serverForPath(item.path)
        const status = server?.status ?? 'stopped'
        const maven = isMavenTarget(item)
        const started = !tabClosable(status)
        return { item, server, status, maven, started }
      }),
    [workspaceItems, serverForPath],
  )

  return (
    <section className="dev-overview" aria-label="项目总览">
      <div className="dev-overview-head">
        <div className="dev-overview-title">
          <b>项目</b>
          <span>
            {workspaceItems.length} 个项目
            {root ? ` · ${relativeLabel(root, root)}` : ''}
          </span>
        </div>
        <div className="dev-overview-actions">
          <button type="button" onClick={onPickFolder} title="选择其他工作区">
            打开目录
          </button>
          <button type="button" onClick={onPickProject} disabled={!root} title="选择目录并配置项目命令">
            配置项目
          </button>
          <button type="button" onClick={onRefresh} title="重新扫描可运行项目">
            重新扫描
          </button>
        </div>
      </div>

      {!cards.length ? (
        <div className="dev-overview-empty">
          <strong>还没有项目</strong>
          <span>打开目录、配置项目或重新扫描。</span>
        </div>
      ) : (
        <div className="dev-project-grid">
          {cards.map(({ item, server, status, maven, started }) => {
            const active = item.path === activePath
            const url = server?.url ?? (server?.port ? `http://127.0.0.1:${server.port}` : '')
            const hot = hotPath === item.path && hotEnabled
            const canStart = Boolean(item.devCommand) && !item.miniprogram
            const command = item.devCommand || item.buildCommand || (item.miniprogram ? '没有构建命令' : '没有启动命令')
            const nodeVersion = runtimeVersionLabel(item.nodeVersion)
            const javaVersion = runtimeVersionLabel(item.javaVersion)
            return (
              <article
                key={item.path}
                className={`dev-project-card${active ? ' is-active' : ''}`}
                data-status={status}
                onClick={() => onOpen(item.path)}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault()
                    onOpen(item.path)
                  }
                }}
              >
                <div className="dev-project-card-top">
                  <span className={`dev-project-dot is-${status}`} aria-hidden="true" />
                  <span className="dev-project-name" title={item.path}>
                    {item.name || relativeLabel(item.path, root)}
                  </span>
                  <span className={`dev-project-status is-${status}`}>{serverLabel(status)}</span>
                </div>

                <div className="dev-project-path" title={item.path}>
                  {relativeLabel(item.path, root)}
                </div>

                <div className="dev-project-meta">
                  {icons[item.path] && !failedIcons[item.path] ? (
                    <img
                      className="dev-project-icon"
                      src={icons[item.path] ?? undefined}
                      alt=""
                      onError={() => setFailedIcons((current) => ({ ...current, [item.path]: true }))}
                    />
                  ) : (
                    <span className="dev-project-icon-fallback" aria-hidden="true">
                      {targetLabel(item).slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="dev-project-stack">{targetLabel(item)}</span>
                  {item.port ? <span className="dev-project-port">:{item.port}</span> : null}
                </div>

                {nodeVersion || javaVersion ? (
                  <div className="dev-project-runtimes">
                    {nodeVersion ? (
                      <span className="dev-project-runtime" title={`Node 声明：${item.nodeVersion}`}>
                        Node {nodeVersion}
                      </span>
                    ) : null}
                    {javaVersion ? (
                      <span className="dev-project-runtime" title={`Java 声明：${item.javaVersion}`}>
                        Java {javaVersion}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <div className="dev-project-cmd" title={command}>
                  {command}
                </div>

                <div className="dev-project-last" title={lastLine(server)}>
                  <span>{lastLine(server)}</span>
                  <button
                    type="button"
                    className="dev-project-record"
                    onClick={(event) => {
                      event.stopPropagation()
                      onRecord(item.path)
                    }}
                    title="查看该项目的开发记录"
                  >
                    开发记录
                  </button>
                </div>

                <div className="dev-project-actions" onClick={(event) => event.stopPropagation()}>
                  {started || canStart ? (
                    <button
                      type="button"
                      className={`dev-run-btn ${started ? 'is-stop' : 'is-start'}${status === 'error' || status === 'exited' ? ' is-retry' : ''}`}
                      data-tool="start"
                      onClick={() => {
                        if (started) onStop(item.path)
                        else onStart(item.path)
                      }}
                      disabled={Boolean(busy)}
                    >
                      {started ? <StopIcon /> : <PlayIcon />}
                      {status === 'starting' || status === 'installing'
                        ? '启动中'
                        : status === 'running'
                          ? '停止'
                          : status === 'error' || status === 'exited'
                            ? '重试'
                            : '启动'}
                    </button>
                  ) : null}

                  <div className="dev-project-tools">
                    <button
                      type="button"
                      className="dev-icon-action dev-action-build"
                      data-tool="build"
                      onClick={() => onBuild(item.path)}
                      disabled={Boolean(busy) || !item.buildCommand}
                      title={item.buildCommand || '没有构建命令'}
                    >
                      构建
                    </button>
                    <button
                      type="button"
                      className="dev-icon-action"
                      onClick={() => onConfig(item)}
                      title={item.miniprogram ? '配置构建命令' : '配置启动命令'}
                      aria-label={item.miniprogram ? '配置构建命令' : '配置启动命令'}
                    >
                      <svg className="dev-tool-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m3 10 7.8-7.8a1 1 0 0 1 1.4 0l1.6 1.6a1 1 0 0 1 0 1.4L6 13l-3.5.5L3 10ZM9.5 3.5l3 3" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="dev-icon-action"
                      data-tool="preview"
                      onClick={() => onPreview(item.path)}
                      disabled={!url || status !== 'running'}
                      title={url ? '在工作台预览中打开' : '先启动项目'}
                      aria-label="预览"
                    >
                      <PreviewIcon />
                    </button>
                    <button
                      type="button"
                      className="dev-icon-action"
                      data-tool="git"
                      onClick={() => onGit(item.path)}
                      title="Git"
                      aria-label="Git"
                    >
                      <GitIcon />
                    </button>
                    {maven ? (
                      <button
                        type="button"
                        className={`dev-icon-action${hot ? ' is-on' : ''}`}
                        data-tool="hot"
                        onClick={() => onHot(item.path)}
                        title={hot ? '关闭热更新' : '开启热更新（需运行中）'}
                        aria-label="热更新"
                      >
                        <BoltIcon />
                      </button>
                    ) : null}
                    {maven ? (
                      <div className="dev-project-maven">
                        <button
                          type="button"
                          className="dev-icon-action"
                          data-tool="maven"
                          onClick={(event) => {
                            event.stopPropagation()
                            setMavenOpen((current) => (current === item.path ? null : item.path))
                          }}
                          title="Maven 任务"
                          aria-label="Maven 任务"
                          disabled={Boolean(busy)}
                        >
                          <CubeIcon />
                        </button>
                        {mavenOpen === item.path ? (
                          <div className="dev-project-maven-menu" onMouseDown={(event) => event.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => {
                                setMavenOpen(null)
                                onMaven(item.path, 'clean')
                              }}
                            >
                              Maven Clean
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMavenOpen(null)
                                onMaven(item.path, 'install')
                              }}
                            >
                              Maven Install
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="dev-icon-action"
                      data-tool="terminal"
                      onClick={() => onTerminal(item.path)}
                      title="在项目目录打开终端"
                      aria-label="终端"
                    >
                      <TerminalIcon />
                    </button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
