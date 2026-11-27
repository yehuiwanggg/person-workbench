export type BootPhase =
  | 'idle'
  | 'engine-spawn'
  | 'engine-url'
  | 'engine-ready'
  | 'ui-ready'
  | 'plugin-ready'
  | 'ready'
  | 'error'

/**
 * 启动进度是“真实阶段 + 阶段内缓动”，不是 DSH 内部的精确百分比。
 * 每个 progress 都由主进程或渲染进程在真实事件发生时写入，启动层只负责展示。
 */
export interface BootProgress {
  phase: BootPhase
  /** 0-100；只允许单调递增，失败时保留当前值。 */
  progress: number
  label: string
  detail: string
  at: number
  error?: string
}

/** 主进程/引擎只上报阶段事件，最终进度由 BootTracker 收敛成单调值。 */
export interface BootEvent {
  phase: BootPhase
  progress: number
  label: string
  detail: string
  error?: string
}

export interface BootApi {
  getState: () => Promise<BootProgress>
  onProgress: (callback: (progress: BootProgress) => void) => () => void
}