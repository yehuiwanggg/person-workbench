import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  ScheduleStore,
  computeNextRun,
  nextDailyAt,
  nextWeeklyAt,
  normalizeScheduleInput,
  parseTimeOfDay,
} from '../lib/schedules.js'

test('parseTimeOfDay 接受 HH:mm，拒绝越界与非法格式', () => {
  assert.deepEqual(parseTimeOfDay('9:05'), { hour: 9, minute: 5 })
  assert.deepEqual(parseTimeOfDay('23:59'), { hour: 23, minute: 59 })
  assert.equal(parseTimeOfDay('24:00'), null)
  assert.equal(parseTimeOfDay('9点'), null)
})

test('每日/每周下次执行时间按本地时区计算', () => {
  const base = new Date(2026, 11, 26, 10, 0, 0, 0).getTime()
  const sameDay = nextDailyAt(base, 9, 0)
  assert.equal(new Date(sameDay).getDate(), 27)
  const laterToday = nextDailyAt(base, 18, 30)
  assert.equal(new Date(laterToday).getDate(), 26)
  // 2026-12-26 是周六（6），下一个周一（1）是 12-28。
  const weekly = nextWeeklyAt(base, 1, 8, 0)
  assert.equal(new Date(weekly).getDate(), 28)
  assert.equal(new Date(weekly).getHours(), 8)
})

test('computeNextRun 覆盖一次/间隔/每日/每周', () => {
  const now = new Date(2026, 11, 26, 10, 0, 0, 0).getTime()
  assert.equal(computeNextRun({ kind: 'once', runAt: now + 1000 }, now), now + 1000)
  assert.equal(computeNextRun({ kind: 'once', runAt: now - 1 }, now), null)
  assert.equal(computeNextRun({ kind: 'interval', everyMinutes: 30 }, now), now + 30 * 60_000)
  assert.ok(computeNextRun({ kind: 'daily', time: '09:00' }, now) > now)
  assert.ok(computeNextRun({ kind: 'weekly', weekday: 1, time: '08:00' }, now) > now)
  assert.equal(computeNextRun({ kind: 'daily', time: 'bad' }, now), null)
})

test('normalizeScheduleInput 校验并计算 nextRunAt', () => {
  const now = 1_800_000_000_000
  const daily = normalizeScheduleInput({ sessionId: 's1', prompt: '写日报', kind: 'daily', time: '9:30' }, now)
  assert.equal(daily.time, '09:30')
  assert.equal(daily.title, '写日报')
  assert.ok(daily.nextRunAt > now)
  assert.throws(() => normalizeScheduleInput({ sessionId: '', prompt: 'x', kind: 'daily', time: '09:00' }, now), /缺少会话/)
  assert.throws(() => normalizeScheduleInput({ sessionId: 's1', prompt: '', kind: 'daily', time: '09:00' }, now), /提示词/)
  assert.throws(() => normalizeScheduleInput({ sessionId: 's1', prompt: 'x', kind: 'interval', everyMinutes: 1 }, now), /间隔分钟数/)
  assert.throws(() => normalizeScheduleInput({ sessionId: 's1', prompt: 'x', kind: 'weekly', time: '09:00', weekday: 9 }, now), /weekday/)
})

test('ScheduleStore 持久化、执行后推进时间，一次性任务自动停用', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-schedules-'))
  const file = join(dir, 'schedules.json')
  try {
    const store = new ScheduleStore(file)
    const now = Date.now()
    const interval = store.add({ sessionId: 's1', prompt: '每小时检查', kind: 'interval', everyMinutes: 60 }, now)
    const once = store.add({ sessionId: 's1', prompt: '稍后提醒', kind: 'once', delayMinutes: 10 }, now)
    assert.equal(store.list().length, 2)
    assert.equal(store.due(now).length, 0)
    assert.equal(store.due(now + 11 * 60_000).length, 1)

    const ran = store.markRun(once.id, { now: now + 11 * 60_000, status: 'ok' })
    assert.equal(ran.enabled, false)
    assert.equal(ran.nextRunAt, null)
    assert.equal(ran.lastStatus, 'ok')

    const next = store.markRun(interval.id, { now: now + 61 * 60_000, status: 'error', error: '会话不存在' })
    assert.equal(next.enabled, true)
    assert.equal(next.nextRunAt, now + 121 * 60_000)
    assert.equal(next.lastError, '会话不存在')

    // 重新加载后任务还在。
    const reloaded = new ScheduleStore(file)
    assert.equal(reloaded.list().length, 2)
    assert.equal(reloaded.remove(once.id), true)
    assert.equal(reloaded.remove('missing'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
