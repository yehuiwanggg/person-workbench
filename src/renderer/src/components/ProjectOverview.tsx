import { useEffect, useMemo, useRef, useState } from 'react'
import type { DevRunnable, DevServer, MavenGoal } from '../../../shared/dev-workbench'
import { isMavenTarget, isPathUnder, relativeLabel, serverLabel } from '../lib/dev-workbench-ui'

interface ProjectOverviewProps {
  root: string | null
  items: DevRunnable[]
  activePath: string | null
  busy: string | null
  hotPath: string | null
  hotEnabled: boolean
  serverForPath: (path: string) => DevServer | null
  onOpen: (path: string) => void
  onStart: (path: string) => void
  onStop: (path: string) => void
  onBuild: (path: string) => void
  onMaven: (path: string, goal: MavenGoal) => void
  onBrowser: (path: string) => void
  onGit: (path: string) => void
  onHot: (path: string) => void
  onTerminal: (path: string) => void
  onPickFolder: () => void
  onRefresh: () => void
}

function targetLabel(item: DevRunnable): string {
  if (item.framework) return item.framework
  if (item.kind) return item.kind
  return item.miniprogram ? '小程序' : '项目'
}

function isLive(status?: string): boolean {
  return status === 'running' || status === 'starting' || status === 'installing'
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
  onStart,
  onStop,
  onBuild,
  onMaven,
  onBrowser,
  onGit,
  onHot,
  onTerminal,
  onPickFolder,
  onRefresh,
}: ProjectOverviewProps) {
  const [mavenOpen, setMavenOpen] = useState<string | null>(null)
  const [icons, setIcons] = useState<Record<string, string | null>>({})
  const requestedIcons = useRef(new Set<string>())
  const workspaceItems = useMemo(
    () => (root ? items.filter((item) => isPathUnder(item.path, root)) : items),
    [items, root],
  )

  useEffect(() => {
    if (!mavenOpen) return
    const close = (): void => setMavenOpen(null)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [mavenOpen])

  useEffect(() => {
    let alive = true
    const visible = root ? items.filter((item) => isPathUnder(item.path, root)) : items
    for (const item of visible) {
      if (requestedIcons.current.has(item.path)) continue
      requestedIcons.current.add(item.path)
      void window.personWorkbench.devWorkbench
        .projectIcon(item.path)
        .then((data) => {
          if (alive) setIcons((current) => ({ ...current, [item.path]: data }))
        })
        .catch(() => {
          if (alive) setIcons((current) => ({ ...current, [item.path]: null }))
        })
    }
    return () => {
      alive = false
    }
  }, [items, root])

  const cards = useMemo(
    () =>
      workspaceItems.map((item) => {
        const server = serverForPath(item.path)
        const status = server?.status ?? 'stopped'
        const live = isLive(status)
        const maven = isMavenTarget(item)
        const started = status === 'running' || status === 'starting' || status === 'installing'
        return { item, server, status, live, maven, started }
      }),
    [workspaceItems, serverForPath],
  )

  return (
    <section className="dev-overview" aria-label="项目总览">
      <div className="dev-overview-head">
        <div className="dev-overview-title">
          <b>项目</b>
          <span>
            {workspaceItems.length} 个可运行目标
            {root ? ` · ${relativeLabel(root, root)}` : ''}
          </span>
        </div>
        <div className="dev-overview-actions">
          <button type="button" onClick={onPickFolder} title="选择其他工作区">
            打开目录
          </button>
          <button type="button" onClick={onRefresh} title="重新扫描可运行项目">
            重新扫描
          </button>
        </div>
      </div>

      {!cards.length ? (
        <div className="dev-overview-empty">
          <strong>还没有可运行项目</strong>
          <span>打开一个目录，或点“重新扫描”。</span>
        </div>
      ) : (
        <div className="dev-project-grid">
          {cards.map(({ item, server, status, maven, started }) => {
            const active = item.path === activePath
            const url = server?.url ?? (server?.port ? `http://127.0.0.1:${server.port}` : '')
            const hot = hotPath === item.path && hotEnabled
            return (
              <article
                key={item.path}
                className={`dev-project-card${active ? ' is-active' : ''}`}
                data-status={status}
                onClick={() => onOpen(item.path)}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onOpen(item.path)
                  }
                }}
              >
                <div className="dev-project-card-head">
                  <span className={`dev-project-mark is-${status}`} aria-hidden="true">
                    {icons[item.path] ? (
                      <img className="dev-project-icon" src={icons[item.path] ?? undefined} alt="" />
                    ) : (
                      (item.name || relativeLabel(item.path, root)).slice(0, 1).toUpperCase()
                    )}
                  </span>
                  <div className="dev-project-title">
                    <b title={item.path}>{item.name || relativeLabel(item.path, root)}</b>
                    <span className="dev-project-path" title={item.path}>
                      {relativeLabel(item.path, root)}
                    </span>
                  </div>
                  <span className={`dev-project-status is-${status}`}>{serverLabel(status)}</span>
                </div>

                <div className="dev-project-meta">
                  <span>{targetLabel(item)}</span>
                  {item.port ? <span>:{item.port}</span> : null}
                  {item.devCommand ? (
                    <code title={item.devCommand}>{item.devCommand}</code>
                  ) : (
                    <code>{item.buildCommand || '没有启动命令'}</code>
                  )}
                </div>

                <div className="dev-project-actions" onClick={(event) => event.stopPropagation()}>
                  <button
                    type="button"
                    className="primary"
                    data-tool="start"
                    onClick={() => {
                      if (started || status === 'starting' || status === 'installing') onStop(item.path)
                      else onStart(item.path)
                    }}
                    disabled={Boolean(busy)}
                  >
                    {status === 'starting' || status === 'installing' || status === 'running'
                      ? '停止'
                      : '启动'}
                  </button>
                  <button
                    type="button"
                    data-tool="build"
                    onClick={() => onBuild(item.path)}
                    disabled={Boolean(busy) || !item.buildCommand}
                    title={item.buildCommand || '没有构建命令'}
                  >
                    构建
                  </button>
                  <button
                    type="button"
                    data-tool="browser"
                    onClick={() => onBrowser(item.path)}
                    disabled={!url || status !== 'running'}
                    title={url ? `在浏览器打开 ${url}` : '先启动项目'}
                  >
                    浏览器
                  </button>
                  <button type="button" data-tool="git" onClick={() => onGit(item.path)} title="打开源代码管理">
                    Git
                  </button>
                  {maven ? (
                    <div className="dev-project-maven">
                      <button
                        type="button"
                        data-tool="maven"
                        onClick={(event) => {
                          event.stopPropagation()
                          setMavenOpen((current) => (current === item.path ? null : item.path))
                        }}
                        title="Maven Clean / Install"
                        disabled={Boolean(busy)}
                      >
                        Maven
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
                            Clean
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMavenOpen(null)
                              onMaven(item.path, 'install')
                            }}
                          >
                            Install
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {maven ? (
                    <button
                      type="button"
                      className={hot ? 'is-on' : ''}
                      data-tool="hot"
                      onClick={() => onHot(item.path)}
                      title={hot ? '关闭热更新' : '开启热更新（需运行中）'}
                    >
                      热更新
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-tool="terminal"
                    onClick={() => onTerminal(item.path)}
                    title="在项目目录打开终端"
                  >
                    终端
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}