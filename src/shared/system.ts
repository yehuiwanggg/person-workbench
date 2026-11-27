/**
 * 系统状态快照的共享类型。
 *
 * 只传递“当前机器”的聚合值，不包含路径、进程命令行或用户信息；
 * CPU 百分比来自两次采样差值，不是某一瞬间的绝对值。
 */
export interface SystemCpuTimes {
  idle: number
  total: number
}

export interface SystemCpu {
  usage: number
  cores: number[]
  model: string
  count: number
}

export interface SystemMemory {
  total: number
  free: number
  used: number
  usage: number
}

export interface SystemDisk {
  mount: string
  label: string
  total: number
  free: number
  used: number
  usage: number
}

export interface SystemSnapshot {
  at: number
  cpu: SystemCpu
  memory: SystemMemory
  disks: SystemDisk[]
  uptime: number
  platform: string
  arch: string
  release: string
}

export interface SystemApi {
  snapshot(): Promise<SystemSnapshot>
}

/** 两次 CPU 采样之间的占用率；没有经过时间时返回 0，避免首帧显示抖动。 */
export function cpuUsagePercent(previous: SystemCpuTimes, current: SystemCpuTimes): number {
  const total = current.total - previous.total
  const idle = current.idle - previous.idle
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, (1 - idle / total) * 100))
}

export function usagePercent(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0
  return Math.max(0, Math.min(100, (used / total) * 100))
}