import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { SystemDisk, SystemSnapshot } from '../../shared/system'

const POLL_MS = 3_000

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 GB'
  const gb = bytes / 1024 ** 3
  if (gb >= 100) return `${gb.toFixed(0)} GB`
  return `${gb.toFixed(1)} GB`
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  return `${minutes} 分`
}

function level(value: number, warn: number, bad: number): 'ok' | 'warn' | 'bad' {
  if (value >= bad) return 'bad'
  if (value >= warn) return 'warn'
  return 'ok'
}

function platformLabel(platform: string): string {
  if (platform === 'win32') return 'Windows'
  if (platform === 'darwin') return 'macOS'
  if (platform === 'linux') return 'Linux'
  return platform
}

function busiestDisk(disks: SystemDisk[]): SystemDisk | null {
  return disks.reduce<SystemDisk | null>((picked, disk) => {
    if (!picked) return disk
    return disk.usage > picked.usage ? disk : picked
  }, null)
}

export function SystemBadge(): ReactElement {
  const [snapshot, setSnapshot] = useState<SystemSnapshot | null>(null)
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const inFlightRef = useRef(false)

  const load = useCallback(async (): Promise<void> => {
    if (inFlightRef.current || document.visibilityState === 'hidden') return
    inFlightRef.current = true
    try {
      const next = await window.personWorkbench.system.snapshot()
      setSnapshot(next)
    } catch {
      // 系统采样失败不应该影响工作台；保留上一次快照。
    } finally {
      inFlightRef.current = false
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    const onVisibility = (): void => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [load])

  useEffect(() => {
    if (!open) return
    void load()
    const onPointerDown = (event: PointerEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, load])

  const cpu = snapshot?.cpu.usage ?? 0
  const memory = snapshot?.memory.usage ?? 0
  const disk = snapshot ? busiestDisk(snapshot.disks) : null
  const state = snapshot
    ? level(Math.max(cpu, memory, disk?.usage ?? 0), 75, 90)
    : 'ok'

  return (
    <div className="system-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`system-badge is-${state}`}
        onClick={() => setOpen((value) => !value)}
        aria-label="系统状态"
        aria-expanded={open}
      >
        {snapshot ? (
          <>
            <span className="system-metric">
              <span className="system-metric-label">CPU</span>
              <b>{cpu}%</b>
            </span>
            <span className="system-metric">
              <span className="system-metric-label">内存</span>
              <b>{memory}%</b>
            </span>
            {disk ? (
              <span className="system-metric system-metric-disk">
                <span className="system-metric-label">{disk.mount}</span>
                <b>{disk.usage}%</b>
              </span>
            ) : null}
          </>
        ) : (
          <span className="system-metric-label">系统 —</span>
        )}
      </button>

      {open && snapshot ? (
        <div className="system-popover" role="dialog" aria-label="系统状态详情">
          <div className="system-popover-head">
            <span>系统</span>
            <span className="system-updated">
              {new Date(snapshot.at).toLocaleTimeString('zh-CN', { hour12: false })}
            </span>
          </div>

          <section className="system-section">
            <div className="system-line">
              <span>CPU</span>
              <b>{cpu}%</b>
            </div>
            <div className="system-sub">
              {snapshot.cpu.model} · {snapshot.cpu.count} 核
            </div>
            <div className="system-cores" aria-label="每核心占用">
              {snapshot.cpu.cores.map((value, index) => (
                <span key={index} className="system-core" title={`核心 ${index + 1}: ${value}%`}>
                  <i style={{ height: `${Math.max(6, value)}%` }} />
                </span>
              ))}
            </div>
          </section>

          <section className="system-section">
            <div className="system-line">
              <span>内存</span>
              <b>
                {formatBytes(snapshot.memory.used)} / {formatBytes(snapshot.memory.total)}
              </b>
            </div>
            <div className="system-bar">
              <i style={{ width: `${memory}%` }} />
            </div>
            <div className="system-sub">可用 {formatBytes(snapshot.memory.free)}</div>
          </section>

          <section className="system-section">
            <div className="system-section-title">磁盘</div>
            {snapshot.disks.map((item) => (
              <div className="system-disk" key={item.mount}>
                <div className="system-disk-head">
                  {/* 卷标来自 Windows 控制台，编码随系统代码页变化；这里只显示盘符，避免乱码。 */}
                  <span>{item.mount}</span>
                  <span>
                    {formatBytes(item.free)} 可用 / {formatBytes(item.total)}
                  </span>
                </div>
                <div className="system-bar">
                  <i style={{ width: `${item.usage}%` }} />
                </div>
              </div>
            ))}
            {snapshot.disks.length === 0 ? <div className="system-sub">未读取到磁盘</div> : null}
          </section>

          <div className="system-foot">
            开机 {formatUptime(snapshot.uptime)} · {platformLabel(snapshot.platform)} {snapshot.arch}
          </div>
        </div>
      ) : null}
    </div>
  )
}