import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function loadBridge() {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const listeners = new Map()
  const opened = []
  const timers = []
  const window = {
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) },
    dispatchEvent(event) {
      if (event.type === 'person-workbench:open-session') {
        const fn = listeners.get(event.type)
        if (fn) fn(event)
      }
    },
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length },
  }
  window.__ModuleLoader__ = {
    load(definition) {
      const module = definition.factory(() => {})
      module.apply({
        inject(names, callback) { callback({ uiWorkspace: { openSession: (id) => opened.push(id) } }) },
        effect(fn) { fn() },
      })
    },
  }
  const sandbox = {
    window,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    console: { info() {}, warn() {} },
    setTimeout: window.setTimeout,
  }
  vm.runInNewContext(source, sandbox)
  return { window, opened, timers }
}

function open(window, sessionId, seq) {
  window.__personWorkbenchLastSession = sessionId
  // 壳层只递增序号；模拟迟到事件时不能把最新序号改小。
  window.__personWorkbenchLastSessionSeq = Math.max(seq, window.__personWorkbenchLastSessionSeq || 0)
  window.__personWorkbenchOpenResult = null
  window.dispatchEvent(new CustomEvent('person-workbench:open-session', { detail: { sessionId, seq } }))
  return window.__personWorkbenchOpenResult
}

test('会话桥只执行最新序号并回报结果', () => {
  const { window, opened } = loadBridge()
  const first = open(window, 'session-a', 1)
  assert.deepEqual({ ...first }, { seq: 1, sessionId: 'session-a', ok: true })
  const second = open(window, 'session-b', 2)
  assert.deepEqual({ ...second }, { seq: 2, sessionId: 'session-b', ok: true })
  // 旧序号迟到的事件被丢弃，不抢回旧会话。
  const stale = open(window, 'session-a', 1)
  assert.equal(stale, null)
  assert.deepEqual(opened, ['session-a', 'session-b'])
})

test('插件晚加载时只补开仍是最新的缓存会话', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const listeners = new Map()
  const opened = []
  const timers = []
  const window = {
    __personWorkbenchLastSession: 'session-old',
    __personWorkbenchLastSessionSeq: 3,
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener() {},
    dispatchEvent() {},
    setTimeout(fn, ms) { timers.push(fn); return timers.length },
  }
  window.__ModuleLoader__ = {
    load(definition) {
      const module = definition.factory(() => {})
      module.apply({
        inject(names, callback) { callback({ uiWorkspace: { openSession: (id) => opened.push(id) } }) },
        effect(fn) { fn() },
      })
    },
  }
  const sandbox = {
    window,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    console: { info() {}, warn() {} },
    setTimeout: window.setTimeout,
  }
  vm.runInNewContext(source, sandbox)
  assert.equal(timers.length, 1)
  // 延迟期间用户又选了新会话：缓存的旧会话不得再打开。
  window.__personWorkbenchLastSession = 'session-new'
  window.__personWorkbenchLastSessionSeq = 4
  timers[0]()
  assert.deepEqual(opened, [])
})
