import { readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** 视频任务临时目录的统一前缀；清扫只认这个前缀，避免误删系统临时目录里的其他东西。 */
export const TASK_TEMP_PREFIX = 'person-workbench-video-task-'
const STALE_AFTER_MS = 24 * 60 * 60 * 1000

export interface TaskTempSweepTarget {
  dir: string
  /** true：只清超过一天的（历史遗留位置可能有别的进程在用）；false：全部清（固定目录由本应用独占）。 */
  keepRecent: boolean
}

/**
 * 视频任务临时目录固定在 userData 下，不依赖进程的 TEMP/TMP 环境。
 *
 * 之前用 tmpdir()：从 DSH 引擎里拉起应用时 TEMP 被指到 engine-temp，换正常入口启动后
 * 清扫又只看系统临时目录，残留永远扫不到。
 */
export function taskTempRootOf(userData: string, override?: string | null): string {
  return override ?? join(userData, 'video', 'task-temp')
}

/**
 * 启动时要清扫的位置：
 * - 固定任务目录：单实例应用启动时没有任务在跑，里面的前缀目录全部清；
 * - 历史遗留位置（engine-temp、系统临时目录）：只清超过一天的，避免误删另一个开发实例正在用的目录。
 */
export function taskTempSweepTargets(userData: string, override?: string | null): TaskTempSweepTarget[] {
  const targets: TaskTempSweepTarget[] = [
    { dir: taskTempRootOf(userData, override), keepRecent: false },
    { dir: join(userData, 'engine-temp'), keepRecent: true },
    { dir: tmpdir(), keepRecent: true },
  ]
  const seen = new Set<string>()
  return targets.filter((target) => {
    const key = resolve(target.dir)
    const dedupe = process.platform === 'win32' ? key.toLowerCase() : key
    if (seen.has(dedupe)) return false
    seen.add(dedupe)
    return true
  })
}

/** 在固定根目录下建一个本次任务专用的空目录，调用方负责在 finally 里删除。 */
export async function createTaskTempDir(userData: string, override?: string | null): Promise<string> {
  const root = taskTempRootOf(userData, override)
  await mkdir(root, { recursive: true })
  return mkdtemp(join(root, TASK_TEMP_PREFIX))
}

/** 清扫残留目录，返回删掉的个数；删不掉（被占用等）就跳过，下次启动再试。 */
export async function sweepTaskTempDirs(
  targets: readonly TaskTempSweepTarget[],
  nowMs: number = Date.now(),
): Promise<number> {
  const cutoff = nowMs - STALE_AFTER_MS
  const seen = new Set<string>()
  let removed = 0
  for (const target of targets) {
    const key = resolve(target.dir)
    const dedupe = process.platform === 'win32' ? key.toLowerCase() : key
    if (seen.has(dedupe)) continue
    seen.add(dedupe)
    let names: string[]
    try {
      names = readdirSync(target.dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.startsWith(TASK_TEMP_PREFIX)) continue
      const full = join(target.dir, name)
      try {
        const info = statSync(full, { throwIfNoEntry: false })
        if (!info || !info.isDirectory()) continue
        if (target.keepRecent && info.mtimeMs > cutoff) continue
        await rm(full, { recursive: true, force: true })
        removed += 1
      } catch {
        // 删不掉就算了，下次启动再试。
      }
    }
  }
  return removed
}
