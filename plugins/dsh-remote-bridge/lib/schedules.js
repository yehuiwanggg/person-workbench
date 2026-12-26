// 定时任务：把一段提示词在指定时间/间隔自动发到某个会话。
// 只负责时间计算与 JSON 持久化；真正发 prompt 由桥调用 DSH sessionController。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

const KINDS = new Set(['once', 'interval', 'daily', 'weekly'])
const MIN_INTERVAL_MINUTES = 5
const MAX_INTERVAL_MINUTES = 7 * 24 * 60
const MAX_PROMPT_CHARS = 4000

function scheduleError(statusCode, code, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  return error
}

export function parseTimeOfDay(value) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim())
  if (!match) return null
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

/** 下一个本地时间的每日 HH:mm。 */
export function nextDailyAt(now, hour, minute) {
  const current = new Date(now)
  const next = new Date(current.getFullYear(), current.getMonth(), current.getDate(), hour, minute, 0, 0)
  if (next.getTime() <= now) next.setDate(next.getDate() + 1)
  return next.getTime()
}

/** 下一个本地时间的每周 weekday（0=周日）HH:mm。 */
export function nextWeeklyAt(now, weekday, hour, minute) {
  const current = new Date(now)
  const delta = (weekday - current.getDay() + 7) % 7
  const next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + delta, hour, minute, 0, 0)
  if (next.getTime() <= now) next.setDate(next.getDate() + 7)
  return next.getTime()
}

export function computeNextRun(schedule, now = Date.now()) {
  if (!schedule || typeof schedule !== 'object') return null
  if (schedule.kind === 'once') {
    return typeof schedule.runAt === 'number' && schedule.runAt > now ? schedule.runAt : null
  }
  if (schedule.kind === 'interval') {
    const minutes = Number(schedule.everyMinutes)
    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES) return null
    return now + Math.round(minutes * 60_000)
  }
  const time = parseTimeOfDay(schedule.time)
  if (time === null) return null
  if (schedule.kind === 'daily') return nextDailyAt(now, time.hour, time.minute)
  if (schedule.kind === 'weekly') {
    const weekday = Number(schedule.weekday)
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return null
    return nextWeeklyAt(now, weekday, time.hour, time.minute)
  }
  return null
}

export function normalizeScheduleInput(input, now = Date.now()) {
  const body = input && typeof input === 'object' ? input : {}
  const sessionId = String(body.sessionId || '').trim()
  const prompt = String(body.prompt || '').trim().slice(0, MAX_PROMPT_CHARS)
  const title = String(body.title || '').trim().slice(0, 80) || prompt.slice(0, 30) || '定时任务'
  const kind = String(body.kind || 'daily')
  if (sessionId === '') throw scheduleError(400, 'bad_request', '缺少会话 id')
  if (prompt === '') throw scheduleError(400, 'bad_request', '提示词不能为空')
  if (!KINDS.has(kind)) throw scheduleError(400, 'bad_request', '不支持的调度类型')
  const base = { sessionId, title, prompt, kind }
  if (kind === 'once') {
    const delayMinutes = Number(body.delayMinutes)
    if (!Number.isFinite(delayMinutes) || delayMinutes < 1 || delayMinutes > MAX_INTERVAL_MINUTES) {
      throw scheduleError(400, 'bad_request', `延迟分钟数需在 1 到 ${MAX_INTERVAL_MINUTES} 之间`)
    }
    base.runAt = now + Math.round(delayMinutes * 60_000)
  } else if (kind === 'interval') {
    const everyMinutes = Number(body.everyMinutes)
    if (!Number.isInteger(everyMinutes) || everyMinutes < MIN_INTERVAL_MINUTES || everyMinutes > MAX_INTERVAL_MINUTES) {
      throw scheduleError(400, 'bad_request', `间隔分钟数需在 ${MIN_INTERVAL_MINUTES} 到 ${MAX_INTERVAL_MINUTES} 之间`)
    }
    base.everyMinutes = everyMinutes
  } else {
    const time = parseTimeOfDay(body.time)
    if (time === null) throw scheduleError(400, 'bad_request', '时间格式应为 HH:mm')
    base.time = `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`
    if (kind === 'weekly') {
      const weekday = Number(body.weekday)
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
        throw scheduleError(400, 'bad_request', 'weekday 需在 0 到 6 之间')
      }
      base.weekday = weekday
    }
  }
  base.nextRunAt = computeNextRun(base, now)
  if (base.nextRunAt === null) throw scheduleError(400, 'bad_request', '无法计算下次执行时间')
  return base
}

function validItem(item) {
  return Boolean(
    item
    && typeof item === 'object'
    && typeof item.id === 'string'
    && typeof item.sessionId === 'string'
    && item.sessionId !== ''
    && typeof item.prompt === 'string'
    && item.prompt !== ''
    && KINDS.has(item.kind),
  )
}

export class ScheduleStore {
  constructor(filePath) {
    this.filePath = filePath
    this.items = this.#load()
  }

  #load() {
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return Array.isArray(raw?.items) ? raw.items.filter(validItem) : []
    } catch {
      return []
    }
  }

  #save() {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const temp = `${this.filePath}.${process.pid}.tmp`
      writeFileSync(temp, `${JSON.stringify({ version: 1, items: this.items }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      renameSync(temp, this.filePath)
    } catch {
      // 写失败时保留内存里的列表，下次改动再尝试落盘。
    }
  }

  list() {
    return this.items.map((item) => ({ ...item }))
  }

  get(id) {
    return this.items.find((item) => item.id === id) ?? null
  }

  add(input, now = Date.now()) {
    const normalized = normalizeScheduleInput(input, now)
    const item = {
      id: `sch-${randomUUID().slice(0, 8)}`,
      ...normalized,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      lastRunAt: null,
      lastStatus: null,
      lastError: '',
    }
    this.items.push(item)
    this.#save()
    return { ...item }
  }

  remove(id) {
    const before = this.items.length
    this.items = this.items.filter((item) => item.id !== id)
    if (this.items.length === before) return false
    this.#save()
    return true
  }

  update(id, patch) {
    const item = this.get(id)
    if (item === null) return null
    Object.assign(item, patch, { updatedAt: Date.now() })
    this.#save()
    return { ...item }
  }

  due(now = Date.now()) {
    return this.items.filter((item) => item.enabled === true && typeof item.nextRunAt === 'number' && item.nextRunAt <= now)
  }

  markRun(id, { now = Date.now(), status, error = '' } = {}) {
    const item = this.get(id)
    if (item === null) return null
    item.lastRunAt = now
    item.lastStatus = status || 'ok'
    item.lastError = error || ''
    item.updatedAt = now
    if (item.kind === 'once') {
      item.enabled = false
      item.nextRunAt = null
    } else {
      item.nextRunAt = computeNextRun(item, now)
    }
    this.#save()
    return { ...item }
  }
}
