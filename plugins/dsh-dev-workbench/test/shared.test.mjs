import test from 'node:test'
import assert from 'node:assert/strict'
import { stripAnsi } from '../lib/shared.js'

// 回归：拆插件时 stripAnsi 曾被落下，项目第一条日志就抛 ReferenceError，
// 把整个 DSH 宿主带崩。这里锁住日志入口必须能安全处理 ANSI 和 null。
test('stripAnsi removes terminal color codes', () => {
  assert.equal(stripAnsi('\u001b[31merror\u001b[0m'), 'error')
  assert.equal(stripAnsi('\u001b[1;32mready\u001b[0m\n'), 'ready\n')
})

test('stripAnsi tolerates missing values', () => {
  assert.equal(stripAnsi(null), '')
  assert.equal(stripAnsi(undefined), '')
})