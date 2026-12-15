import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { handleSessionRoute } from '../lib/routes/sessions.js'

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    headersSent: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
      this.headersSent = true
    },
    end(body) {
      this.body = body
    },
  }
}

async function callSession(dir, body, sessions, registry) {
  const ctx = {
    get(name) {
      if (name === 'sessionController') return sessions
      if (name === 'workspaceRegistry') return registry
      return undefined
    },
  }
  const res = makeRes()
  const handled = await handleSessionRoute({
    route: '/session',
    body: { path: dir, ...body },
    res,
    wb: {},
    ctx,
  })
  assert.equal(handled, true)
  return { status: res.statusCode, payload: JSON.parse(res.body.toString('utf8')) }
}

function makeServices(existingItems) {
  const sessionsCreated = []
  const workspacesCreated = []
  const sessions = {
    async list() {
      return { items: existingItems }
    },
    async create(input) {
      const id = `session-new-${sessionsCreated.length + 1}`
      sessionsCreated.push({ id, input })
      return { sessionId: id }
    },
  }
  const registry = {
    archivedSessionIds: new Set(),
    async resolveByPath() {
      return null
    },
    async create(path) {
      const workspace = { id: 'ws-1', path }
      workspacesCreated.push(workspace)
      return workspace
    },
  }
  return { sessions, registry, sessionsCreated, workspacesCreated }
}

test('/session 默认复用该目录最近的根会话', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-session-reuse-'))
  try {
    const target = resolve(dir)
    const { sessions, registry, sessionsCreated } = makeServices([
      { sessionId: 'session-old', cwd: target, updatedAt: 100, parentSessionId: undefined },
      { sessionId: 'session-sub', cwd: target, updatedAt: 300, parentSessionId: 'session-old' },
      { sessionId: 'session-newer', cwd: target, updatedAt: 200 },
    ])
    const { status, payload } = await callSession(dir, {}, sessions, registry)
    assert.equal(status, 200)
    assert.equal(payload.sessionId, 'session-newer')
    assert.equal(payload.reused, true)
    assert.equal(sessionsCreated.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('/session 传 reuse:false 时跳过复用并新建会话', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-session-create-'))
  try {
    const target = resolve(dir)
    const { sessions, registry, sessionsCreated } = makeServices([
      { sessionId: 'session-existing', cwd: target, updatedAt: 100 },
    ])
    const { status, payload } = await callSession(dir, { reuse: false }, sessions, registry)
    assert.equal(status, 200)
    assert.equal(payload.sessionId, 'session-new-1')
    assert.equal(payload.reused, false)
    assert.equal(payload.workspaceId, 'ws-1')
    assert.equal(sessionsCreated.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('/session 拒绝不存在的目录', async () => {
  const { sessions, registry } = makeServices([])
  const missing = join(tmpdir(), 'dsh-session-missing-' + Date.now())
  const { status, payload } = await callSession(missing, { reuse: false }, sessions, registry)
  assert.equal(status, 400)
  assert.equal(payload.ok, false)
})
