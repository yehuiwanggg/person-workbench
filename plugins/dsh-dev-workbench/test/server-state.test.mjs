import test from 'node:test'
import assert from 'node:assert/strict'
import { serverState } from '../lib/workbench/server.js'

function host(entry) {
  return {
    servers: new Map(entry ? [['p1', entry]] : []),
    project: () => ({ path: 'D:/demo', port: 3000 }),
  }
}

function entryWith(logs) {
  return { status: 'error', startedAt: 1, logs }
}

test('serverState 没有条目时 outputLast 为 null', () => {
  const state = serverState.call(host(null), 'p1')
  assert.equal(state.status, 'stopped')
  assert.equal(state.outputLast, null)
})

test('serverState 返回最后一条业务输出，跳过 workbench 标记', () => {
  const state = serverState.call(
    host(entryWith([
      { text: 'vite v5 ready' },
      { text: 'Error: listen EADDRINUSE: address already in use 3000' },
      { text: '[workbench] 进程已结束（退出码 1）' },
    ])),
    'p1',
  )
  assert.equal(state.outputLast, 'Error: listen EADDRINUSE: address already in use 3000')
})

test('serverState 优先返回最后几十行里的报错，而不是没用的尾巴', () => {
  const state = serverState.call(
    host(entryWith([
      { text: "'npm' is not recognized as an internal or external command," },
      { text: 'operable program or batch file.' },
      { text: '[workbench] 进程已结束（退出码 1）' },
    ])),
    'p1',
  )
  assert.match(state.outputLast, /not recognized/)
})

test('serverState 只有 workbench 标记时不把标记当输出', () => {
  const state = serverState.call(
    host(entryWith([{ text: '[workbench] 仍在等待端口 3000' }])),
    'p1',
  )
  assert.equal(state.outputLast, null)
})

test('serverState 截断过长的最后一行', () => {
  const state = serverState.call(host(entryWith([{ text: 'x'.repeat(200) }])), 'p1')
  assert.equal(state.outputLast.length, 161)
  assert.equal(state.outputLast.endsWith('…'), true)
})