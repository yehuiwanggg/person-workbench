import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  DevInfraState,
  DevLogsResponse,
  DevRunnable,
  DevServer,
  DevService,
  DevServiceState,
  MavenGoal,
} from '../../../../shared/dev-workbench'
import { isMavenTarget, isPathUnder, relativeLabel, samePath, serverLabel, tabClosable } from './dev-workbench-ui'
import { runtimeVersionLabel } from './project-runtime'
import { logLineTone } from '../../../../shared/log-line'
import type { ResolveProjectEnvironment } from './useWorkbenchActionRunner'
import { useProjectReorder } from './useProjectReorder'

interface ProjectOverviewProps {
  root: string | null
  items: DevRunnable[]
  activePath: string | null
  busy: string | null
  envFor: ResolveProjectEnvironment
  runningBuildPaths: string[]
  hotPath: string | null
  hotEnabled: boolean
  serverForPath: (path: string) => DevServer | null
  onOpen: (path: string) => void
  onRecord: (path: string) => void
  onStart: (path: string, keepView?: boolean) => void
  onStop: (path: string) => void
  onBuild: (path: string) => void
  onMaven: (path: string, goal: MavenGoal) => void
  onPreview: (path: string) => void
  onPreviewService?: (path: string, url: string) => void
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

// 多服务工程（Spring Cloud）在卡片上只展示摘要，完整清单在展开的服务面板里。
function servicesOf(item: DevRunnable): DevService[] {
  return Array.isArray(item.services) ? item.services : []
}

function isMulti(item: DevRunnable): boolean {
  return servicesOf(item).length > 1
}

function logText(line: string | { text: string }): string {
  return typeof line === 'string' ? line : line.text
}

function serviceStateOf(server: DevServer | null, key: string): DevServiceState | null {
  return server?.services?.find((item) => item.key === key) ?? null
}

interface InfraLine {
  key: string
  name: string
  // known=false 表示还没探测过（服务没启动过），只展示名字，不说“没运行”。
  known: boolean
  running: boolean
}

// compose 里的容器名通常带项目前缀（ruoyi-mysql），卡片上按中间件类型显示更干净。
const INFRA_LABELS: Record<string, string> = {
  nacos: 'Nacos',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  redis: 'Redis',
  nginx: 'Nginx',
  postgres: 'PostgreSQL',
  rabbitmq: 'RabbitMQ',
  minio: 'MinIO',
  elasticsearch: 'Elasticsearch',
  kafka: 'Kafka',
  zookeeper: 'ZooKeeper',
  sentinel: 'Sentinel',
  consul: 'Consul',
}

function infraLabel(entry: { kind?: string | null; name?: string | null }): string {
  const kind = typeof entry.kind === 'string' ? entry.kind : ''
  return INFRA_LABELS[kind] || entry.name || kind
}

function infraLines(item: DevRunnable, server: DevServer | null): InfraLine[] {
  const probed: DevInfraState[] = server?.infra ?? []
  if (probed.length) {
    return probed.map((entry) => ({ key: entry.key, name: infraLabel(entry), known: true, running: entry.running }))
  }
  return (item.infra ?? []).map((entry) => ({ key: entry.key, name: infraLabel(entry), known: false, running: false }))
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
  envFor,
  runningBuildPaths,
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
  onPreviewService,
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
  // 多服务面板：同一个总览区里切换“卡片网格 ↔ 全宽服务面板”，不新开页签。
  const [expanded, setExpanded] = useState<string | null>(null)
  const [selectedService, setSelectedService] = useState<string | null>(null)
  const [serviceLogs, setServiceLogs] = useState<Array<string | { text: string }>>([])
  const [serviceBusy, setServiceBusy] = useState<string | null>(null)
  const [serviceError, setServiceError] = useState<string | null>(null)
  const infraRequested = useRef(new Set<string>())
  const mounted = useRef(true)
  useEffect(() => {
    // StrictMode 会先执行一次 setup/cleanup 再重新 setup；这里必须在 setup 里复位，
    // 否则第一次 cleanup 把 mounted 永久置 false，所有图标请求结果都会被丢掉。
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const rawWorkspaceItems = useMemo(
    () => items.filter((item) =>
      (!root || isPathUnder(item.path, root)) &&
      (isCardItem(item) || !tabClosable(serverForPath(item.path)?.status)),
    ),
    [items, root, serverForPath],
  )
  const knownProjectPaths = useMemo(() => items.map((item) => item.path), [items])
  const {
    orderedItems: workspaceItems,
    draggingPath,
    gridRef,
    onCardPointerDown,
    onCardClickCapture,
    onCardContextMenu,
    moveProjectByKeyboard,
  } = useProjectReorder(
    root,
    rawWorkspaceItems,
    knownProjectPaths,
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

  const expandedCard = expanded
    ? cards.find((entry) => entry.item.path === expanded && isMulti(entry.item)) ?? null
    : null
  const expandedPath = expandedCard?.item.path ?? ''
  const expandedServerId = expandedCard?.server?.id ?? ''
  const expandedStatus = expandedCard?.server?.status ?? 'stopped'

  // 打开服务面板时探测一次基础设施；结果会经由 /state 广播回来，不在渲染期反复请求。
  useEffect(() => {
    if (!expandedPath || !expandedCard || expandedCard.server?.infra?.length) return
    if (infraRequested.current.has(expandedPath)) return
    infraRequested.current.add(expandedPath)
    void window.personWorkbench.devWorkbench
      .request('/service', 'POST', { path: expandedPath, action: 'infra' })
      .catch(() => undefined)
  }, [expandedPath, expandedCard])

  // 面板日志只拉当前选中的那一个服务，避免 7 个服务同时轮询把 IPC 打满。
  useEffect(() => {
    if (!expandedPath || !selectedService) {
      setServiceLogs([])
      return
    }
    const runId = expandedServerId ? `${expandedServerId}::${selectedService}` : ''
    if (!runId) return
    let alive = true
    const pull = async (): Promise<void> => {
      try {
        const data = await window.personWorkbench.devWorkbench.request<DevLogsResponse>(
          `/logs?id=${encodeURIComponent(runId)}`,
        )
        if (alive) setServiceLogs(Array.isArray(data.lines) ? data.lines : [])
      } catch {
        if (alive) setServiceLogs([])
      }
    }
    void pull()
    const timer = window.setInterval(() => void pull(), 2000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [expandedPath, expandedServerId, expandedStatus, selectedService])

  const actService = (item: DevRunnable, key: string, action: 'start' | 'stop'): void => {
    const token = `${item.path}::${key}`
    setServiceBusy(token)
    setServiceError(null)
    void (async () => {
      try {
        // 单服务启动同样要带项目环境（JDK / Maven / 本地仓库），否则会绕过环境设置。
        const env = action === 'start' ? await envFor(item.path) : undefined
        await window.personWorkbench.devWorkbench.request('/service', 'POST', {
          path: item.path,
          service: key,
          action,
          ...(env ? { env } : {}),
        })
      } catch (error) {
        const message =
          error && typeof error === 'object' && 'message' in error
            ? String((error as { message?: unknown }).message)
            : ''
        setServiceError(message || '服务操作失败')
      } finally {
        setServiceBusy(null)
      }
    })()
  }

  // 展开面板的派生数据：服务清单、聚合状态、当前选中服务的名字。
  const expandedServices = expandedCard ? servicesOf(expandedCard.item) : []
  const expandedRunning = (expandedCard?.server?.services ?? []).filter(
    (entry) => !tabClosable(entry.status),
  ).length
  const expandedAnyStarting = (expandedCard?.server?.services ?? []).some(
    (entry) => entry.status === 'starting' || entry.status === 'installing',
  )
  const expandedBuildRunning = expandedCard ? runningBuildPaths.includes(expandedCard.item.path) : false
  const expandedMavenBlocked = Boolean(busy) || expandedBuildRunning || expandedRunning > 0
  const expandedSelected = expandedServices.find((entry) => entry.key === selectedService) ?? null
  // 面板只展示最后 80 行，逐行渲染才能按行着色（日志本来就是一行一个元素）。
  const serviceLines = useMemo(() => serviceLogs.map(logText).slice(-80), [serviceLogs])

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
      ) : expandedCard ? (
        <section className="dev-service-panel" aria-label="服务面板">
          <div className="dev-service-panel-head">
            <button type="button" className="dev-service-back" onClick={() => setExpanded(null)}>
              返回项目
            </button>
            <div className="dev-service-title">
              <b>{expandedCard.item.name || relativeLabel(expandedCard.item.path, root)}</b>
              <span>{relativeLabel(expandedCard.item.path, root)}</span>
            </div>
            <span className={`dev-project-status is-${expandedStatus}`}>
              {expandedAnyStarting ? '启动中' : expandedRunning ? '运行中' : serverLabel(expandedStatus)}
            </span>
            <div className="dev-service-actions">
              <button
                type="button"
                className={`dev-run-btn ${expandedRunning ? 'is-stop' : 'is-start'}`}
                onClick={() => {
                  if (expandedRunning) onStop(expandedCard.item.path)
                  else onStart(expandedCard.item.path, true)
                }}
                disabled={expandedRunning ? Boolean(busy) : Boolean(busy) || expandedBuildRunning}
              >
                {expandedRunning ? '停止全部' : '全部启动'}
              </button>
              <button
                type="button"
                className="dev-service-action"
                onClick={() => onBuild(expandedCard.item.path)}
                disabled={expandedMavenBlocked || !expandedCard.item.buildCommand}
              >
                构建
              </button>
              <button
                type="button"
                className="dev-service-action"
                onClick={() => onPreview(expandedCard.item.path)}
                disabled={!expandedCard.server?.url || !expandedRunning}
              >
                预览
              </button>
              <button type="button" className="dev-service-action" onClick={() => onGit(expandedCard.item.path)}>
                Git
              </button>
              <button
                type="button"
                className="dev-service-action"
                onClick={() => onMaven(expandedCard.item.path, 'clean')}
                disabled={expandedMavenBlocked}
                title={expandedRunning > 0 ? '请先停止全部服务再执行 Maven Clean' : undefined}
              >
                Clean
              </button>
              <button
                type="button"
                className="dev-service-action"
                onClick={() => onMaven(expandedCard.item.path, 'install')}
                disabled={expandedMavenBlocked}
                title={expandedRunning > 0 ? '请先停止全部服务再执行 Maven Install' : undefined}
              >
                Install
              </button>
              <button type="button" className="dev-service-action" onClick={() => onConfig(expandedCard.item)}>
                配置
              </button>
            </div>
          </div>

          {serviceError ? <div className="dev-service-error">{serviceError}</div> : null}

          <div className="dev-service-panel-body">
            <div className="dev-service-list">
              {expandedServices.map((service) => {
                const state = serviceStateOf(expandedCard.server, service.key)
                const stateStatus = state?.status ?? 'stopped'
                const alive = !tabClosable(stateStatus)
                const token = `${expandedCard.item.path}::${service.key}`
                return (
                  <div
                    className={`dev-service-row${selectedService === service.key ? ' is-selected' : ''}`}
                    key={service.key}
                  >
                    <span className={`dev-project-service-dot is-${stateStatus}`} aria-hidden="true" />
                    <span className="dev-service-name" title={service.name}>
                      {service.name}
                    </span>
                    <span className="dev-service-group">{service.group}</span>
                    <span className="dev-service-port">{service.port ? `:${service.port}` : '—'}</span>
                    <span className={`dev-project-status is-${stateStatus}`}>{serverLabel(stateStatus)}</span>
                    <span className="dev-service-row-actions">
                      {stateStatus === 'running' && state?.url && onPreviewService ? (
                        <button
                          type="button"
                          className="dev-service-btn"
                          onClick={() => onPreviewService(expandedCard.item.path, state.url ?? '')}
                        >
                          预览
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="dev-service-btn"
                        onClick={() => actService(expandedCard.item, service.key, alive ? 'stop' : 'start')}
                        disabled={
                          serviceBusy === token
                          || (!alive && (expandedBuildRunning || expandedAnyStarting))
                        }
                      >
                        {alive ? '停止' : '启动'}
                      </button>
                      <button
                        type="button"
                        className={`dev-service-log-btn${selectedService === service.key ? ' is-active' : ''}`}
                        onClick={() => setSelectedService(service.key)}
                      >
                        日志
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>

            <div className="dev-service-logs">
              <div className="dev-service-logs-head">
                <b>日志</b>
                <span>{expandedSelected ? expandedSelected.name : ''}</span>
              </div>
              <pre>
                {serviceLines.map((line, index) => {
                  // 和底部运行日志共用同一套按行着色：多服务面板以前是整段纯文本，
                  // 构建失败时的 [ERROR] 堆栈在这里看不出颜色。
                  const tone = logLineTone(line)
                  return (
                    <span key={index} className={tone ? `log-line log-${tone}` : 'log-line'}>
                      {line}
                      {index < serviceLines.length - 1 ? '\n' : ''}
                    </span>
                  )
                })}
              </pre>
            </div>
          </div>
        </section>
      ) : (
        <div className={`dev-project-grid${draggingPath ? ' is-sorting' : ''}`} ref={gridRef}>
          {cards.map(({ item, server, status, maven, started }) => {
            const active = item.path === activePath
            const url = server?.url ?? (server?.port ? `http://127.0.0.1:${server.port}` : '')
            const hot = hotPath === item.path && hotEnabled
            const canStart = Boolean(item.devCommand) && !item.miniprogram
            const command = item.devCommand || item.buildCommand || (item.miniprogram ? '没有构建命令' : '没有启动命令')
            const nodeVersion = runtimeVersionLabel(item.nodeVersion)
            const javaVersion = runtimeVersionLabel(item.javaVersion)
            const multi = isMulti(item)
            const serviceList = servicesOf(item)
            const serviceStates = new Map<string, DevServiceState>(
              (server?.services ?? []).map((entry) => [entry.key, entry]),
            )
            // 聚合状态里 starting/running 都算“在跑”，卡片主按钮只在这两种之间切换。
            const runningCount = (server?.services ?? []).filter(
              (entry) => !tabClosable(entry.status),
            ).length
            const anyStarting = (server?.services ?? []).some(
              (entry) => entry.status === 'starting' || entry.status === 'installing',
            )
            const multiStarted = runningCount > 0
            const buildRunning = runningBuildPaths.includes(item.path)
            const cardActive = !tabClosable(status)
            const infra = infraLines(item, server)
            const infraReady = infra.filter((entry) => entry.running).length
            // 聚合工程的入口端口以网关为准：项目记录里的 port 可能是历史单模块值（如 9200）。
            const gatewayPort =
              serviceList.find((entry) => entry.group === '网关')?.port ||
              item.port ||
              serviceList.find((entry) => entry.port)?.port ||
              0
            // 卡片固定四格：超过 4 个服务时显示「前 3 个 + 剩余数」，
            // 多一个 +N 就换第三行，会把下面的基础设施和按钮挤出固定高度。
            const previewServices = serviceList.length > 4 ? serviceList.slice(0, 3) : serviceList
            return (
              <article
                key={item.path}
                className={`dev-project-card${active ? ' is-active' : ''}${multi ? ' is-multi' : ''}${draggingPath && samePath(draggingPath, item.path) ? ' is-dragging' : ''}`}
                data-status={status}
                data-project-path={item.path}
                onClick={() => onOpen(item.path)}
                onClickCapture={onCardClickCapture}
                onPointerDown={(event) => onCardPointerDown(event, item.path)}
                onContextMenu={onCardContextMenu}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (
                    event.altKey &&
                    (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown')
                  ) {
                    event.preventDefault()
                    moveProjectByKeyboard(item.path, event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)
                    return
                  }
                  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault()
                    onOpen(item.path)
                  }
                }}
              >
                {multi ? (
                  <>
                    <div className="dev-project-card-top">
                      <span className={`dev-project-dot is-${status}`} aria-hidden="true" />
                      <span className="dev-project-name" title={item.path}>
                        {item.name || relativeLabel(item.path, root)}
                      </span>
                      <span className={`dev-project-status is-${status}`}>
                        {anyStarting ? '启动中' : multiStarted ? '运行中' : serverLabel(status)}
                      </span>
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
                      <span className="dev-project-stack">
                        {javaVersion ? `Java ${javaVersion}` : targetLabel(item)} · {serviceList.length} 个服务
                      </span>
                      {gatewayPort ? <span className="dev-project-port">:{gatewayPort}</span> : null}
                    </div>

                    <div className="dev-project-counts">
                      <span>{runningCount} 个运行</span>
                      <span>{serviceList.length - runningCount} 个未运行</span>
                    </div>

                    <div className="dev-project-services">
                      {previewServices.map((service) => {
                        const state = serviceStates.get(service.key)?.status ?? 'stopped'
                        return (
                          <span
                            className="dev-project-service"
                            key={service.key}
                            title={`${service.name} · ${serverLabel(state)}`}
                          >
                            <span className={`dev-project-service-dot is-${state}`} aria-hidden="true" />
                            <span className="dev-project-service-name">{service.name}</span>
                          </span>
                        )
                      })}
                      {serviceList.length > 4 ? (
                        <span className="dev-project-service is-more">+{serviceList.length - 3}</span>
                      ) : null}
                    </div>

                    <div
                      className="dev-project-infra"
                      title={infra
                        .map((entry) => `${entry.name}${entry.known ? (entry.running ? ' 正常' : ' 未启动') : ''}`)
                        .join('、')}
                    >
                      <span className="dev-project-infra-label">基础设施</span>
                      <span className="dev-project-infra-names">
                        {infra.length
                          ? infra
                              .slice(0, 3)
                              .map((entry) => entry.name)
                              .join(' · ') + (infra.length > 3 ? ` +${infra.length - 3}` : '')
                          : '未探测'}
                      </span>
                      {infra.some((entry) => entry.known) ? (
                        <span
                          className={`dev-project-infra-state${infraReady === infra.length ? ' is-ready' : ''}`}
                        >
                          {infraReady}/{infra.length} 就绪
                        </span>
                      ) : null}
                    </div>

                    <div className="dev-project-actions" onClick={(event) => event.stopPropagation()}>
                      <button
                        type="button"
                        className={`dev-run-btn ${multiStarted ? 'is-stop' : 'is-start'}`}
                        data-tool="start"
                        onClick={() => {
                          if (multiStarted) onStop(item.path)
                          else onStart(item.path, true)
                        }}
                        disabled={Boolean(busy) || anyStarting}
                      >
                        {multiStarted ? <StopIcon /> : <PlayIcon />}
                        {anyStarting ? '启动中' : multiStarted ? '停止全部' : '全部启动'}
                      </button>
                      <button
                        type="button"
                        className="dev-project-expand"
                        onClick={() => {
                          setExpanded(item.path)
                          setSelectedService(serviceList[0]?.key ?? null)
                          setServiceError(null)
                        }}
                      >
                        服务
                      </button>
                      <div className="dev-project-tools">
                        <button
                          type="button"
                          className="dev-icon-action"
                          data-tool="preview"
                          onClick={() => onPreview(item.path)}
                          disabled={!server?.url || !runningCount}
                          title={server?.url ? '在工作台预览中打开' : '先启动服务'}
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
                  </>
                ) : (
                  <>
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
                      disabled={Boolean(busy) || buildRunning}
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
                      disabled={Boolean(busy) || buildRunning || (maven && cardActive) || !item.buildCommand}
                      title={
                        maven && cardActive
                          ? '请先停止服务再执行 Maven 构建'
                          : item.buildCommand || '没有构建命令'
                      }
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
                          disabled={Boolean(busy) || buildRunning || cardActive}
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
                  </>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
