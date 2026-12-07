import assert from 'node:assert/strict'
import test from 'node:test'
import { projectRecordEvent } from '../lib/workbench/development-record.js'

test('开发记录只保存公开的回合证据，并隐藏常见凭证', () => {
  const wb = { ctx: { get: () => ({ summary: () => ({ total: 3 }) }) } }
  const make = (type, data) => projectRecordEvent(wb, 'a', { seq: 1, at: 1_800_000_000_000, type, data })
  assert.equal(make('user/message', { content: [{ type: 'text', text: '修复回放 API_KEY=example-value' }] }).text,
    '修复回放 API_KEY=[已隐藏]')
  assert.equal(make('user/message', {
    source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '宿主内部上下文' }],
  }), null)
  const reply = make('assistant/message', { message: { content: [
    { type: 'reasoning', text: '内部推理' }, { type: 'text', text: '已复测' },
  ] } })
  assert.equal(reply.text, '已复测')
  assert.equal(make('tool/call', { name: 'shell', arguments: '私密参数' }).text, 'shell')
  assert.equal(make('tool/result', { result: '私密输出' }), null)
  assert.equal(make('turn/end', { reason: { kind: 'cancel' } }).text, '已取消')
  assert.equal(make('workspace/changes', {}).text, '3 个文件有改动')
})
