import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDshUrl, stripAnsi } from '../src/shared/dsh-url'

test('parses a DSH web URL', () => {
  assert.equal(
    parseDshUrl('dsh web: http://127.0.0.1:3180/?token=abc_DEF-123'),
    'http://127.0.0.1:3180/?token=abc_DEF-123'
  )
})

test('strips ANSI before parsing', () => {
  const line = '\u001b[32mdsh web:\u001b[0m \u001b[36mhttp://127.0.0.1:3181/?token=x9\u001b[0m'
  assert.equal(stripAnsi(line), 'dsh web: http://127.0.0.1:3181/?token=x9')
  assert.equal(parseDshUrl(line), 'http://127.0.0.1:3181/?token=x9')
})

test('accepts localhost and stops at quotes', () => {
  assert.equal(
    parseDshUrl('open "http://localhost:3182/?token=abc" now'),
    'http://localhost:3182/?token=abc'
  )
})

test('ignores unrelated text', () => {
  assert.equal(parseDshUrl('server listening on 127.0.0.1:3180'), null)
})