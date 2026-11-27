import type { BootEvent, BootProgress } from '../shared/boot'

const INITIAL: BootProgress = {
  phase: 'idle',
  progress: 4,
  label: '准备工作台',
  detail: '正在创建窗口',
  at: Date.now(),
}

/**
 * 启动进度只在真实事件发生时前进。
 *
 * 这些百分比是主进程的里程碑（窗口/引擎/UI/插件），不是 DSH 内部的精确进度；
 * 因此除错误外一律取 Math.max，避免异步事件晚到把进度条往回拉。
 */
export class BootTracker {
  private current: BootProgress = { ...INITIAL }

  constructor(private readonly emit: (progress: BootProgress) => void) {}

  get(): BootProgress {
    return this.current
  }

  update(event: BootEvent): void {
    const progress = event.error
      ? this.current.progress
      : Math.max(this.current.progress, Math.max(0, Math.min(100, event.progress)))
    this.current = { ...this.current, ...event, progress, at: Date.now() }
    this.emit(this.current)
  }

  reset(): void {
    this.current = { ...INITIAL, at: Date.now() }
    this.emit(this.current)
  }
}