import assert from 'node:assert/strict'
import test from 'node:test'
import { projectRecordEvent } from '../lib/workbench/development-record.js'
import { injectRecordContext, sessionRootFor, setRecordContext } from '../lib/workbench/events.js'
import { handleRequest } from '../lib/router.js'

test('开发记录续接上下文只在首轮注入一次，并能从两种会话 id 找到项目根', () => {
  const wb = { recordContexts: new Map(), sessionRoots: new Map([['session-abc', 'D:\\project\\demo']]) }
  assert.equal(setRecordContext.call(wb, 'session-abc', '【开发记录续接】继续修复回调'), true)
  const decision = { kind: 'enter', messages: [{ role: 'user', content: [] }] }
  const first = injectRecordContext.call(wb, { agent: { session: { id: 'session-abc' } }, step: 1 }, decision)
  assert.equal(first.messages.length, 2)
  assert.match(first.messages[1].content[0].text, /继续修复回调/)
  assert.equal(first.messages[1].source.kind, 'development-record')
  // 注入一次后立即消费，第二轮不再重复占窗口。
  assert.equal(injectRecordContext.call(wb, { agent: { session: { id: 'session-abc' } }, step: 1 }, decision), decision)
  assert.equal(injectRecordContext.call(wb, { agent: { session: { id: 'session-other' } }, step: 1 }, decision), decision)
  assert.equal(sessionRootFor.call(wb, { cwd: 'D:\\project\\demo' }, 'session-abc'), 'D:\\project\\demo')
  assert.equal(sessionRootFor.call({ sessionRoots: new Map() }, { header: { cwd: 'D:\\project\\fallback' } }, 'x'), 'D:\\project\\fallback')
})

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

test('开发记录会话索引把标题快照拆成字符串', async () => {
  const ctx = {
    get: (name) => name !== 'sessionQuery' ? undefined : {
      listSessions: async () => [
        {
          header: { id: 'session-a', cwd: 'D:\\demo', createdAt: 1000, origin: 'user' },
          live: false,
        },
      ],
      // 宿主返回的 value 是 { title: <标题快照> }，路由必须只取内层快照。
      readTitleSnapshots: async () => [{
        sessionId: 'session-a',
        status: 'fulfilled',
        value: { title: { title: '修复回调', updatedAt: 2000 } },
      }],
    },
  }
  const headers = {}
  const res = {
    headersSent: false,
    writeHead(status, next) { this.statusCode = status; Object.assign(headers, next); this.headersSent = true },
    end(body) { this.body = body },
  }
  const req = {
    url: '/dsh-dev-workbench/development-record/sessions?root=D%3A%5Cdemo&limit=12',
    method: 'GET',
    headers: { host: '127.0.0.1:3180' },
    socket: { remoteAddress: '127.0.0.1', localPort: 3180 },
  }
  await handleRequest(req, res, {}, ctx, { PREFIX: '/dsh-dev-workbench' })
  const payload = JSON.parse(res.body.toString('utf8'))
  assert.equal(payload.ok, true)
  assert.equal(payload.sessions[0].title, '修复回调')
  assert.equal(payload.sessions[0].updatedAt, 2000)
})

test('开发记录历史补录能把裸会话 id 解析回持久化日志', async () => {
  const ctx = {
    get: (name) => name !== 'sessionQuery' ? undefined : {
      readSession: async (id) => {
        if (id !== 'session-abc') throw new Error('not found')
        return {
          events: [
            { seq: 1, at: 1000, type: 'user/message', data: { content: [{ type: 'text', text: '修复回调' }] } },
          ],
        }
      },
    },
  }
  const res = {
    headersSent: false,
    writeHead(status, next) { this.statusCode = status; Object.assign(this, { headers: next }); this.headersSent = true },
    end(body) { this.body = body },
  }
  const req = {
    url: '/dsh-dev-workbench/development-record/history?sessionId=abc&after=-1',
    method: 'GET',
    headers: { host: '127.0.0.1:3180' },
    socket: { remoteAddress: '127.0.0.1', localPort: 3180 },
  }
  await handleRequest(req, res, { ctx: { get: () => undefined } }, ctx, { PREFIX: '/dsh-dev-workbench' })
  const payload = JSON.parse(res.body.toString('utf8'))
  assert.equal(payload.events.length, 1)
  assert.equal(payload.events[0].kind, 'prompt')
  assert.equal(payload.events[0].text, '修复回调')
})
