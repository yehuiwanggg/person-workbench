import { useEffect, useMemo, useState } from 'react'
import type { DevServer } from '../../../../shared/dev-workbench'

interface Props {
  name: string
  server: DevServer | null
  framework?: string | null
  // 服务没启动时 server.command 为空，用探测到的启动命令兜底显示。
  command?: string | null
}

const STATUS_LABEL: Record<string, string> = {
  running: '运行中',
  starting: '启动中',
  installing: '安装依赖中',
  stopping: '停止中',
  stopped: '已停止',
  exited: '已退出',
}

// 纯后端/接口服务没有网页可预览，用状态卡代替空白 iframe。
// 只呈现运行状态与关键指标，不列接口清单（用户明确说接口列表不需要）。
export function ServiceStatusPanel({ name, server, framework, command }: Props) {
  const status = server?.status ?? 'stopped'
  const commandText = server?.command || command || ''
  const startedAt = server?.startedAt ?? null
  const running = status === 'running' || status === 'starting' || status === 'installing'
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!running) return
    // 运行时长每秒刷新一次；停止后不再盯着计时器。
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])

  const elapsed = useMemo(() => {
    if (!startedAt) return '—'
    const diff = Math.max(0, Math.floor((now - startedAt) / 1000))
    const hours = Math.floor(diff / 3600)
    const minutes = Math.floor((diff % 3600) / 60)
    const seconds = diff % 60
    if (hours > 0) return `${hours}h ${minutes}m`
    if (minutes > 0) return `${minutes}m ${seconds}s`
    return `${seconds}s`
  }, [startedAt, now])

  const restarted = startedAt
    ? new Date(startedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '—'
  const port = server?.port ? String(server.port) : '—'
  const pid = server?.pid && server.pid > 0 ? String(server.pid) : '—'
  const url = server?.url || (server?.port ? `http://127.0.0.1:${server.port}/` : '')
  const host = url ? url.replace(/^https?:\/\//, '').replace(/\/$/, '') : '—'

  return (
    <div className="dev-service">
      <div className="dev-service-head">
        <span className="dev-service-title">服务</span>
      </div>
      <div className="dev-service-card">
        <div className="dev-service-top">
          <span className={`dev-dot ${status}`} />
          <b className="dev-service-name">{name || '服务'}</b>
          <span className={`dev-service-tag ${status}`}>{STATUS_LABEL[status] ?? status}</span>
          {server?.external ? (
            <span className="dev-service-tag external" title="端口在本次启动前就已被其他进程占用，服务已在运行">
              外部进程
            </span>
          ) : null}
          <span className="dev-service-spacer" />
          <span className="dev-service-meta">
            最近重启 <b>{restarted}</b>
          </span>
          {framework ? (
            <span className="dev-service-meta">
              框架 <b>{framework}</b>
            </span>
          ) : null}
        </div>
        <div className="dev-service-cmd" title={commandText}>
          {commandText || '未探测到启动命令'}
        </div>
        <div className="dev-service-stats">
          <div>
            <b>{elapsed}</b>
            <span>已运行</span>
          </div>
          <div>
            <b>{port}</b>
            <span>监听端口</span>
          </div>
          <div>
            <b>{pid}</b>
            <span>进程 PID</span>
          </div>
          <div>
            <b className="dev-service-link" title={url}>
              {host}
            </b>
            <span>访问地址</span>
          </div>
        </div>
      </div>
    </div>
  )
}
