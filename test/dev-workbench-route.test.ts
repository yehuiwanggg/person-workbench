import assert from 'node:assert/strict'
import test from 'node:test'
import { isSafeHostRoute } from '../src/shared/dev-workbench-route'

test('accepts plugin routes with Windows query paths', () => {
  assert.equal(isSafeHostRoute('/tree?path=D%3A%5Cproject%5Cperson-workbench&depth=2'), true)
  assert.equal(isSafeHostRoute('/state'), true)
  assert.equal(isSafeHostRoute('/workspace'), true)
})

test('rejects path traversal in the pathname', () => {
  assert.equal(isSafeHostRoute('/../etc/passwd'), false)
  assert.equal(isSafeHostRoute('/tree/../../secret'), false)
  assert.equal(isSafeHostRoute('/%2e%2e/secret'), false)
  assert.equal(isSafeHostRoute('/%252e%252e/secret'), false)
})

test('rejects backslashes and external URLs in the pathname', () => {
  assert.equal(isSafeHostRoute('/tree\\..\\secret'), false)
  assert.equal(isSafeHostRoute('http://127.0.0.1:3180/state'), false)
})

test('does not treat query values as traversal', () => {
  assert.equal(isSafeHostRoute('/tree?path=..'), true)
  assert.equal(isSafeHostRoute('/tree?path=D%3A%5Cproject%5C..%5Csecret'), true)
})