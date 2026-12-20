import { isAbsolute, relative, sep } from 'node:path'
import { normalizeProjectRoot } from '../project-memory'
import { scopeId } from './feedback'

type Job = { timer?: NodeJS.Timeout; running: boolean; pending: boolean; last: number; retries: number }

/** 每个会话合并冷却期内的多次结束事件。保留尾轮，失败时有限重试。 */
export class MemoryScheduler {
  private readonly jobs = new Map<string, Job>()
  private readonly roots = new Set<string>()
  private stopped = false

  constructor(private readonly run: (root: string | null, id: string) => Promise<boolean>,
    private readonly cooldown = 120_000) {}

  register(root: string | null): void {
    if (root) this.roots.add(root)
  }

  resolve(cwd: unknown, active: string | null): string | null | undefined {
    if (!cwd) return active
    const path = normalizeProjectRoot(cwd)
    if (!path) return undefined
    // 未打开过的目录不借用当前项目的设置；嵌套根选最具体的一层。
    return [...this.roots].sort((a, b) => b.length - a.length).find(root => {
      const suffix = relative(root, path)
      return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)
    }) ?? (active ? undefined : null)
  }

  async enqueue(root: string | null, id: string): Promise<void> {
    if (this.stopped || !id) return
    const key = `${scopeId(root)}/${id.replace(/^session-/, '')}`
    const job: Job = this.jobs.get(key) ?? { running: false, pending: false, last: 0, retries: 0 }
    this.jobs.set(key, job)
    if (job.running) { job.pending = true; return }
    if (job.timer) return
    const schedule = (delay: number): void => {
      job.timer = setTimeout(() => {
        job.timer = undefined
        void this.enqueue(root, id)
      }, delay)
      job.timer.unref()
    }
    const remaining = job.last + this.cooldown - Date.now()
    if (remaining > 0) { schedule(remaining); return }
    job.running = true
    job.pending = false
    try {
      const more = await this.run(root, id)
      job.pending ||= more
      job.retries = 0
    } catch {
      job.pending ||= ++job.retries <= 2
    } finally {
      job.running = false
      job.last = Date.now()
      if (job.pending && !this.stopped) schedule(this.cooldown)
      for (const [name, old] of this.jobs) {
        if (!old.running && !old.timer && Date.now() - old.last > this.cooldown) this.jobs.delete(name)
      }
    }
  }

  dispose(): void {
    this.stopped = true
    for (const job of this.jobs.values()) clearTimeout(job.timer)
    this.jobs.clear()
  }
}
