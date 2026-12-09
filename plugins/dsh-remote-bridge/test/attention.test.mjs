import assert from 'node:assert/strict'
import test from 'node:test'

import { AttentionQueue } from '../lib/attention.js'

function queue(overrides = {}) {
  return new AttentionQueue({ timeoutMs: 1000, unref: false, ...overrides })
}

test('allow 只结算一次，重复决定返回 settled', async () => {
  const q = queue()
  const attention = q.create({ sessionId: 'session-1', toolName: 'bash', owner: 'bridge' })
  assert.equal(q.pendingCount(), 1)
  const first = q.decide(attention.id, 'allow', 'bridge')
  assert.equal(first.ok, true)
  assert.equal(first.attention.status, 'decided')
  assert.equal(first.attention.outcome, 'allowed-once')
  assert.equal(first.attention.decidedBy, 'bridge')
  assert.equal(await attention.promise, 'allowed-once')
  const second = q.decide(attention.id, 'reject', 'bridge')
  assert.equal(second.ok, false)
  assert.equal(second.code, 'settled')
  assert.equal(q.pendingCount(), 0)
  q.dispose()
})

test('非当前 owner 不能决定', () => {
  const q = queue()
  const attention = q.create({ toolName: 'bash', owner: 'phone' })
  const denied = q.decide(attention.id, 'allow', 'desktop')
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'not_owner')
  assert.equal(denied.attention.status, 'pending')
  assert.equal(q.pendingCount(), 1)
  q.dispose()
})

test('超时 fail-closed 为 unavailable', async () => {
  const q = queue({ timeoutMs: 20 })
  const attention = q.create({ toolName: 'bash' })
  assert.equal(await attention.promise, 'unavailable')
  const view = q.get(attention.id)
  assert.equal(view.status, 'expired')
  assert.equal(view.decidedBy, 'timeout')
  q.dispose()
})

test('转交只改 owner，旧 owner 之后的决定被拒绝', () => {
  const q = queue()
  const attention = q.create({ toolName: 'bash', owner: 'phone' })
  const moved = q.transfer(attention.id, 'desktop')
  assert.equal(moved.ok, true)
  assert.equal(moved.attention.owner, 'desktop')
  const latePhone = q.decide(attention.id, 'allow', 'phone')
  assert.equal(latePhone.code, 'not_owner')
  const desktop = q.decide(attention.id, 'reject', 'desktop')
  assert.equal(desktop.ok, true)
  assert.equal(desktop.attention.outcome, 'rejected')
  q.dispose()
})

test('cancelAll 清空所有 pending，空队列安全', () => {
  const q = queue()
  q.create({ toolName: 'a' })
  q.create({ toolName: 'b' })
  assert.equal(q.cancelAll(), 2)
  assert.equal(q.pendingCount(), 0)
  assert.equal(q.cancelAll(), 0)
  q.dispose()
})

test('同一 id 不允许重复创建', () => {
  const q = queue()
  q.create({ id: 'same', toolName: 'a' })
  assert.throws(() => q.create({ id: 'same', toolName: 'b' }), /已存在/)
  q.dispose()
})

test('提问答案只结算一次，且不能用审批动作结算', async () => {
  const q = queue()
  const attention = q.create({ kind: 'question', questions: [{ id: 'q1', question: '选哪个？' }] })
  const wrong = q.decide(attention.id, 'allow', 'bridge')
  assert.equal(wrong.ok, false)
  assert.equal(wrong.code, 'wrong_kind')
  const answer = { answers: [{ id: 'q1', selected: ['A'] }] }
  const first = q.answer(attention.id, answer, 'bridge')
  assert.equal(first.ok, true)
  assert.equal(first.attention.status, 'answered')
  assert.deepEqual(first.attention.answer, answer)
  assert.deepEqual(await attention.promise, answer)
  const second = q.answer(attention.id, answer, 'bridge')
  assert.equal(second.code, 'settled')
  q.dispose()
})

test('带 timeoutError 的提问超时会 reject 原始原因', async () => {
  const q = queue({ timeoutMs: 10 })
  const timeout = new Error('timed out')
  timeout.code = 'ASK_TIMED_OUT'
  const attention = q.create({ kind: 'question', timeoutError: timeout })
  await assert.rejects(attention.promise, (error) => error === timeout)
  assert.equal(q.get(attention.id).status, 'expired')
  q.dispose()
})

test('abort 把外部取消原因 reject 回等待方', async () => {
  const q = queue()
  const attention = q.create({ kind: 'question' })
  const reason = new Error('connection closed')
  assert.equal(q.abort(attention.id, reason), true)
  await assert.rejects(attention.promise, (error) => error === reason)
  assert.equal(q.abort(attention.id, reason), false)
  q.dispose()
})