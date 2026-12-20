import assert from 'node:assert/strict'
import test from 'node:test'
import { Readable } from 'node:stream'
import { handleRequest } from '../lib/router.js'

function res() {
  return {
    headersSent: false,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; this.headersSent = true },
    end(body) { this.body = body },
  }
}

function request(method, url, body) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  stream.method = method
  stream.url = url
  stream.headers = {
    host: '127.0.0.1:3180',
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  }
  stream.socket = { remoteAddress: '127.0.0.1', localPort: 3180 }
  return stream
}

function records(count) {
  return Array.from({ length: count }, (_, index) => ({
    header: {
      id: `session-${String(index).padStart(3, '0')}`,
      cwd: index === 0 ? 'D:\\proj\\mall' : `D:\\proj\\mall\\s${index}`,
      createdAt: 1000 + index,
      origin: 'user',
    },
    live: false,
  }))
}

function context(rows, archiveImpl) {
  const archived = new Set()
  const registry = {
    archivedSessionIds: archived,
    archiveSession: archiveImpl ?? (async (id) => { archived.add(id) }),
    unarchiveSession: async (id) => { archived.delete(id) },
  }
  return {
    archived,
    ctx: {
      get: (name) => {
        if (name === 'workspaceRegistry') return registry
        if (name === 'sessionQuery') {
          return {
            listSessions: async () => rows,
            readTitleSnapshots: async (ids) => ids.map((sessionId) => ({
              sessionId,
              status: 'fulfilled',
              value: { title: { title: sessionId === 'session-000' ? '最早的项目会话' : `会话 ${sessionId}`, updatedAt: 2000 } },
            })),
            readSurface: async (id) => ({ events: [{ time: 3000, type: 'user/message', data: { text: `摘要 ${id}` } }] }),
          }
        }
        return undefined
      },
    },
  }
}

const PREFIX = '/dsh-dev-workbench'

test('会话历史不再截断到 80 条，并能按工作台分类与分页搜索最早记录', async () => {
  const rows = records(95)
  rows[10].header.cwd = 'D:\\Designs\\Hotel'
  rows[11].header.cwd = 'D:\\Videos\\launch'
  rows[12].header.cwd = 'D:\\proj\\mall\\video\\projects\\old'
  const { ctx } = context(rows)
  const params = new URLSearchParams({
    designRoots: JSON.stringify(['D:\\Designs\\Hotel']),
    videoRoots: JSON.stringify(['D:\\Videos\\launch', 'D:\\proj\\mall\\video']),
    devRoots: JSON.stringify(['D:\\proj\\mall']),
  })
  const response = res()
  await handleRequest(request('GET', `${PREFIX}/sessions?${params}`), response, {}, ctx, { PREFIX })
  const payload = JSON.parse(response.body.toString('utf8'))
  assert.equal(payload.ok, true)
  assert.equal(payload.sessions.length, 95)
  assert.equal(payload.total, 95)
  assert.equal(payload.archiveAvailable, true)
  assert.equal(payload.sessions.find((item) => item.id === 'session-010').workbench, 'design')
  assert.equal(payload.sessions.find((item) => item.id === 'session-011').workbench, 'video')
  assert.equal(payload.sessions.find((item) => item.id === 'session-012').workbench, 'video')
  assert.equal(payload.sessions.find((item) => item.id === 'session-000').workbench, 'dev')

  // 搜索最早一条（旧实现会在 80 条处截断，导致找不到）。
  const searched = res()
  await handleRequest(request('GET', `${PREFIX}/sessions?q=${encodeURIComponent('最早')}`), searched, {}, ctx, { PREFIX })
  const found = JSON.parse(searched.body.toString('utf8'))
  assert.deepEqual(found.sessions.map((item) => item.id), ['session-000'])

  // 服务端分页仍返回完整总数。
  const paged = res()
  await handleRequest(request('GET', `${PREFIX}/sessions?offset=90&limit=10`), paged, {}, ctx, { PREFIX })
  const page = JSON.parse(paged.body.toString('utf8'))
  assert.equal(page.total, 95)
  assert.equal(page.sessions.length, 5)
})

test('会话列表返回 DSH 官方归档状态，归档与取消归档调用官方注册表', async () => {
  const rows = records(3)
  const { ctx, archived } = context(rows)
  archived.add('session-001')
  const listed = res()
  await handleRequest(request('GET', `${PREFIX}/sessions`), listed, {}, ctx, { PREFIX })
  const payload = JSON.parse(listed.body.toString('utf8'))
  assert.equal(payload.sessions.find((item) => item.id === 'session-001').archived, true)

  const archive = res()
  await handleRequest(request('POST', `${PREFIX}/session/archive`, { sessionId: 'session-002', archived: true }), archive, {}, ctx, { PREFIX })
  assert.equal(archive.statusCode, 200)
  assert.equal(archived.has('session-002'), true)

  const unarchive = res()
  await handleRequest(request('POST', `${PREFIX}/session/archive`, { sessionId: 'session-002', archived: false }), unarchive, {}, ctx, { PREFIX })
  assert.equal(unarchive.statusCode, 200)
  assert.equal(archived.has('session-002'), false)
})

test('归档正在运行的会话被官方拒绝时返回 409 与原因', async () => {
  const rows = records(1)
  const failure = Object.assign(new Error('会话正在运行，不能归档'), { name: 'WorkspaceActiveSessionError' })
  const { ctx } = context(rows, async () => { throw failure })
  const response = res()
  await handleRequest(request('POST', `${PREFIX}/session/archive`, { sessionId: 'session-000', archived: true }), response, {}, ctx, { PREFIX })
  assert.equal(response.statusCode, 409)
  const payload = JSON.parse(response.body.toString('utf8'))
  assert.equal(payload.ok, false)
  assert.match(payload.error, /正在运行/)
})

test('工作台项目登记接口保存各工作台自己的项目，供上下文解析共用', async () => {
  const wb = {}
  const response = res()
  await handleRequest(request('POST', `${PREFIX}/workbench/registry`, {
    dev: [{ root: 'D:\\proj\\mall', name: '商城' }],
    design: [{ root: 'D:\\Designs\\Hotel', name: '酒店原型' }],
    video: [{ root: 'D:\\Videos\\launch', name: '发布短片', workspaceRoot: 'D:\\Videos' }],
    videoWorkspaces: ['D:\\Videos'],
  }), response, wb, { get: () => undefined }, { PREFIX })
  assert.equal(response.statusCode, 200)
  assert.equal(wb.workbenchRegistry.design[0].name, '酒店原型')
  assert.equal(wb.workbenchRegistry.video[0].workspaceRoot, 'D:\\Videos')
  assert.deepEqual(wb.workbenchRegistry.videoWorkspaces, ['D:\\Videos'])
})
