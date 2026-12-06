import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import os from 'node:os'
import { promisify } from 'node:util'
import { cpuUsagePercent, usagePercent } from '../../shared/system'
import type { SystemCpuTimes, SystemDisk, SystemSnapshot } from '../../shared/system'

const execFileAsync = promisify(execFile)
const SNAPSHOT_CACHE_MS = 700
const DISK_CACHE_MS = 30_000

interface RawDisk {
  mount?: unknown
  label?: unknown
  total?: unknown
  free?: unknown
}

function cpuTimes(cpu: os.CpuInfo): SystemCpuTimes {
  const total = cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq
  return { idle: cpu.times.idle, total }
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number(value) || 0
}

/**
 * 系统状态采样器。
 *
 * CPU 必须保留上一次采样做差值；磁盘枚举在 Windows 上走 PowerShell，
 * 但只读取固定字段、30 秒缓存，避免每 3 秒拉一次进程。没有磁盘数据时
 * 退化为当前盘，不会让顶部状态整块消失。
 */
export class SystemService {
  private lastCpu = os.cpus().map(cpuTimes)
  private diskCache: { at: number; disks: SystemDisk[] } | null = null
  private diskPromise: Promise<SystemDisk[]> | null = null
  private snapshotCache: { at: number; value: SystemSnapshot } | null = null

  private readCpu(): SystemSnapshot['cpu'] {
    const cpus = os.cpus()
    const current = cpus.map(cpuTimes)
    const cores = current.map((sample, index) =>
      Math.round(cpuUsagePercent(this.lastCpu[index] ?? sample, sample)),
    )
    this.lastCpu = current
    const usage = cores.length > 0 ? cores.reduce((sum, value) => sum + value, 0) / cores.length : 0
    return {
      usage: Math.round(usage),
      cores,
      model: cpus[0]?.model?.trim() || 'CPU',
      count: cpus.length,
    }
  }

  private async readDisks(now: number): Promise<SystemDisk[]> {
    if (this.diskCache && now - this.diskCache.at < DISK_CACHE_MS) return this.diskCache.disks
    if (this.diskPromise) return this.diskPromise
    this.diskPromise = this.loadDisks()
      .then((disks) => {
        this.diskCache = { at: Date.now(), disks }
        return disks
      })
      .finally(() => {
        this.diskPromise = null
      })
    return this.diskPromise
  }

  private async loadDisks(): Promise<SystemDisk[]> {
    if (process.platform === 'win32') {
      try {
        const script = [
          'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3"',
          '| ForEach-Object { [pscustomobject]@{ mount = $_.DeviceID; label = [string]$_.VolumeName; total = [double]$_.Size; free = [double]$_.FreeSpace } }',
          '| ConvertTo-Json -Compress',
        ].join(' ')
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
          { timeout: 8000, windowsHide: true, maxBuffer: 1024 * 1024 },
        )
        const parsed: unknown = JSON.parse(stdout.trim() || '[]')
        const rows = (Array.isArray(parsed) ? parsed : [parsed]) as RawDisk[]
        const disks = rows
          .map((row) => this.makeDisk(String(row.mount ?? ''), String(row.label ?? ''), number(row.total), number(row.free)))
          .filter((disk): disk is SystemDisk => disk !== null)
        if (disks.length > 0) return disks.sort((a, b) => a.mount.localeCompare(b.mount))
      } catch {
        // PowerShell 不可用时退化为当前盘；顶部状态仍然有数据。
      }
    }
    try {
      const cwd = process.cwd()
      const mount = process.platform === 'win32' ? cwd.slice(0, 2).toUpperCase() : '/'
      const stats = await statfs(process.platform === 'win32' ? `${mount}\\` : mount)
      const total = stats.blocks * stats.bsize
      const free = stats.bavail * stats.bsize
      const disk = this.makeDisk(mount, '', total, free)
      return disk ? [disk] : []
    } catch {
      return []
    }
  }

  private makeDisk(mount: string, label: string, total: number, free: number): SystemDisk | null {
    if (!mount || total <= 0) return null
    const used = Math.max(0, total - free)
    return {
      mount,
      label,
      total,
      free,
      used,
      usage: Math.round(usagePercent(used, total)),
    }
  }

  async snapshot(): Promise<SystemSnapshot> {
    const now = Date.now()
    if (this.snapshotCache && now - this.snapshotCache.at < SNAPSHOT_CACHE_MS) {
      return this.snapshotCache.value
    }
    const total = os.totalmem()
    const free = os.freemem()
    const used = Math.max(0, total - free)
    const value: SystemSnapshot = {
      at: now,
      cpu: this.readCpu(),
      memory: { total, free, used, usage: Math.round(usagePercent(used, total)) },
      disks: await this.readDisks(now),
      uptime: Math.round(os.uptime()),
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
    }
    this.snapshotCache = { at: now, value }
    return value
  }
}