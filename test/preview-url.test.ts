import test from 'node:test'
import assert from 'node:assert/strict'
import { isEngineHttpUrl, isLoopbackHttpUrl } from '../src/shared/preview'

test('引擎地址只允许本次拉起的端口和回环主机', () => {
  assert.equal(isEngineHttpUrl('http://127.0.0.1:3180/', 3180), true)
  assert.equal(isEngineHttpUrl('http://localhost:3180', 3180), true)
  assert.equal(isEngineHttpUrl('http://[::1]:3180/', 3180), true)
  assert.equal(isEngineHttpUrl('http://127.0.0.1:3181/', 3180), false)
  assert.equal(isEngineHttpUrl('http://192.168.1.10:3180/', 3180), false)
  assert.equal(isEngineHttpUrl('https://127.0.0.1:3180/', 3180), false)
  assert.equal(isEngineHttpUrl('http://user:pass@127.0.0.1:3180/', 3180), false)
  assert.equal(isEngineHttpUrl('http://127.0.0.1:3180/', null), false)
  assert.equal(isEngineHttpUrl('not-a-url', 3180), false)
})

test('回环判断和引擎端口判断互不越界', () => {
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:9000/'), true)
  assert.equal(isEngineHttpUrl('http://127.0.0.1:9000/', 3180), false)
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:3180/'), true)
})