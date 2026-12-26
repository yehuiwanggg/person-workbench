import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import {
  TaskEventPublisher,
  deriveTaskSnapshots,
  diffTaskEvents,
  readBridgeControl,
  type TaskEventInput,
} from '../src/main/mobile-remote/task-publisher'

test('deriveTaskSnapshots 按待处理 > 运行中 > 已完成/暂停 推导任务状态', () => {
  const sessions = [
    { id: 's1', title: '等回答', cwd: 'D:/a', running: true, updatedAt: 100 },
    { id: 's2', title: '等授权', cwd: 'D:/a', running: true, updatedAt: 100 },
    { id: 's3', title: '运行中', cwd: 'D:/b', running: true, updatedAt: 100 },
    { id: 's4', title: '已完成', cwd: 'D:/b', running: false, lastReplyAt: 200, updatedAt: 100 },
    { id: 's5', title: '暂停', cwd: 'D:/b', running: false, updatedAt: 100 },
    { id: 's6', title: '空会话', cwd: 'D:/b', blank: true, running: false, updatedAt: 100 },
  ]
  const attentions = [
    { kind: 'question', sessionId: 's1', status: 'pending' },
    { kind: 'approval', sessionId: 's2', status: 'pending' },
    { kind: 'approval', sessionId: 's3', status: 'settled' },
  ]
  const snapshots = deriveTaskSnapshots(sessions, attentions)
  const bySession = Object.fromEntries(Array.from(snapshots.values(), (value) => [value.sessionId, value]))
  assert.deepEqual(
    Object.fromEntries(Object.entries(bySession).map(([id, value]) => [id, value.state])),
    {
      s1: 'waiting_input',
      s2: 'waiting_approval',
      s3: 'running',
      s4: 'completed',
      s5: 'paused',
    },
  )
  assert.equal(bySession.s1?.summary, '等待回答')
  assert.equal(bySession.s6, undefined)
  // 一个会话固定对应一条任务快照，不随 updatedAt 变化拆成多条。
  assert.ok(snapshots.has('s4'))
  assert.equal(bySession.s4?.data.promptAt, 100)
})

test('diffTaskEvents 只在状态/进展变化时发事件，eventId 唯一', () => {
  const sessions = [
    { id: 's1', title: '任务', cwd: 'D:/a', running: false, lastReplyAt: 200, updatedAt: 100 },
  ]
  const first = deriveTaskSnapshots(sessions, [])
  let counter = 0
  const created = diffTaskEvents(new Map(), first, 1000, () => `evt-${++counter}`)
  assert.equal(created.length, 1)
  assert.equal(created[0]?.eventId, 'evt-1')
  assert.equal(created[0]?.state, 'completed')
  assert.equal(created[0]?.createdAt, new Date(1000).toISOString())

  assert.deepEqual(diffTaskEvents(first, first, 2000), [])

  const next = deriveTaskSnapshots(
    [{ ...sessions[0], lastReplyAt: 300 }],
    [],
  )
  const updated = diffTaskEvents(first, next, 2000, () => 'evt-2')
  assert.equal(updated.length, 1)
  assert.equal(updated[0]?.eventId, 'evt-2')

  // updatedAt 变化只更新同一条任务，不会产生重复任务。
  const nextRound = deriveTaskSnapshots(
    [{ ...sessions[0], updatedAt: 500, lastReplyAt: 0, running: true }],
    [],
  )
  assert.deepEqual(Array.from(nextRound.keys()), ['s1'])
  const roundEvent = diffTaskEvents(first, nextRound, 3000, () => 'evt-3')
  assert.equal(roundEvent.length, 1)
  assert.equal(roundEvent[0]?.state, 'running')
})

test('TaskEventPublisher 从桥读取状态并只上报变化事件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-task-pub-'))
  let sessions: Array<Record<string, unknown>> = [
    { id: 's1', title: '任务一', cwd: 'D:/a', running: true, updatedAt: 100 },
  ]
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer bridge-token')
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url === '/remote-bridge/sessions') res.end(JSON.stringify({ ok: true, items: sessions }))
    else if (req.url === '/remote-bridge/attentions') res.end(JSON.stringify({ ok: true, items: [] }))
    else res.end(JSON.stringify({ ok: false }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  mkdirSync(join(dir, 'remote'), { recursive: true })
  writeFileSync(join(dir, 'remote', 'control.json'), JSON.stringify({ port, token: 'bridge-token' }))
  const published: TaskEventInput[][] = []
  const publisher = new TaskEventPublisher({
    userDataDir: dir,
    credentials: () => ({ workbenchId: 'wb1', secret: 'secret' }),
    publish: async (_id, _secret, events) => {
      published.push(events)
      return { ok: true }
    },
    intervalMs: 60_000,
  })
  try {
    assert.deepEqual(readBridgeControl(dir), { port, token: 'bridge-token' })
    await publisher.poll()
    assert.equal(published.length, 1)
    assert.equal(published[0]?.[0]?.state, 'running')

    await publisher.poll()
    assert.equal(published.length, 1)

    sessions = [{ id: 's1', title: '任务一', cwd: 'D:/a', running: false, lastReplyAt: 500, updatedAt: 100 }]
    await publisher.poll()
    assert.equal(published.length, 2)
    assert.equal(published[1]?.[0]?.state, 'completed')
  } finally {
    publisher.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dir, { recursive: true, force: true })
  }
})
