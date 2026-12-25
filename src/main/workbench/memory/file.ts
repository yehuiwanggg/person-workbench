import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ProjectMemoryCandidate, ProjectMemoryItem } from '../../../shared/workbench'
import { learningFor } from './lifecycle'
import { maintenanceState, type MaintenanceState } from './retention'

export const MEMORY_VERSION = 6

export interface MemoryFile {
  root: string | null
  items: ProjectMemoryItem[]
  candidates: ProjectMemoryCandidate[]
  autoExtract: boolean
  autoWrite: boolean
  maintenance?: MaintenanceState
}

export function validateVersion(version: unknown): void {
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version > MEMORY_VERSION)) {
    throw new Error('记忆文件版本不兼容，已停止写入')
  }
}

/**
 * v6 起自动提炼/自动写入默认开启。v5 及更早文件里的 false 来自旧的默认关闭，
 * 无法区分是否用户主动关闭，因此升级时一次性迁移为开启；写入 v6 后用户手动关闭会被保留。
 */
export function autoFlagsFor(raw: { version?: unknown; autoExtract?: unknown; autoWrite?: unknown }): {
  autoExtract: boolean
  autoWrite: boolean
} {
  if (raw.version !== MEMORY_VERSION) return { autoExtract: true, autoWrite: true }
  return { autoExtract: raw.autoExtract === true, autoWrite: raw.autoWrite === true }
}

export function atomicWrite(file: string, payload: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, payload, { encoding: 'utf8', mode: 0o600 })
    chmodSync(temp, 0o600)
    // Windows 防护软件短暂持有刚写出的文件时，即使同目录替换也会返回 EPERM。
    // 只重试瞬时占用，不删除目标；同步路径累计等待上限 56ms。
    for (let retry = 0; ; retry++) {
      try {
        renameSync(temp, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (process.platform !== 'win32' || retry >= 3 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8 * 2 ** retry)
      }
    }
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

export function writeMemoryFile(file: string, data: MemoryFile, projectId: string | null, now: number): void {
  const original = existsSync(file) ? readFileSync(file, 'utf8') : null
  const prior = original === null ? null : JSON.parse(original)
  validateVersion(prior?.version)
  if (original !== null && prior?.version !== MEMORY_VERSION) {
    // 原样备份通过后再升级。备份在子目录中，不会被当成另一个项目读取。
    const backup = join(dirname(file), `.v${MEMORY_VERSION}-backup`, basename(file))
    if (!existsSync(backup)) atomicWrite(backup, original)
    else if (readFileSync(backup, 'utf8') !== original) {
      atomicWrite(join(dirname(backup), `${randomUUID()}-${basename(file)}`), original)
    }
  }
  const items = data.items.map(item => {
    const learning = learningFor(item, now)
    learning.sourceProjectId ??= projectId
    return { ...item, learning }
  })
  const payload = {
    version: MEMORY_VERSION,
    ...data,
    items,
    updatedAt: new Date(now).toISOString(),
    maintenance: data.maintenance ?? maintenanceState(prior?.maintenance, now),
  }
  atomicWrite(file, JSON.stringify(payload, null, 2))
}
