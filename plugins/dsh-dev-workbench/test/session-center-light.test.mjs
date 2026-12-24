import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { handleRequest } from '../lib/router.js'
import { SessionListCache } from '../lib/session-list-cache.js'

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

function responseJson(response) {
  return JSON.parse(response.body.toString('utf8'))
}

function makeContext(rows) {
  const calls = { titles: 0, surfaces: 0, titleIds: [], surfaceIds: [] }
  const archived = new Set(['session-001'])
  const registry = {
    archivedSessionIds: archived,
    archiveSession: async (id) => archived.add(id),
    unarchiveSession: async (id) => archived.delete(id),
  }
  const callbacks = {}
  const ctx = {
    get: (name) => {
      if (name === 'workspaceRegistry') return registry
      if (name === 'sessionQuery') {
        return {
          listSessions: async () => rows,
          readTitleSnapshots: async (ids) => {
            calls.titles += 1
            calls.titleIds.push(...ids)
            return ids.map((sessionId) => {
              if (callbacks.rejectTitle?.has(sessionId)) {
                return { sessionId, status: 'rejected', reason: new Error('读不到') }
              }
              const title = callbacks.noTitle?.has(sessionId) ? undefined : `标题 ${sessionId}`
              return {
                sessionId,
                status: 'fulfilled',
                value: {
                  session: { id: sessionId, createdAt: 1000 },
                  ...(title === undefined ? {} : { title: { title, updatedAt: 5000 } }),
                },
              }
            })
          },
          readSurface: async (id) => {
            calls.surfaces += 1
            calls.surfaceIds.push(id)
            return {
              events: [
                { time: 4000, type: 'user/message', data: { text: `旧摘要 ${id}` } },
                { time: 6000, type: 'assistant/message', data: { text: `最新摘要 ${id}` } },
              ],
            }
          },
        }
      }
      return undefined
    },
  }
  return { ctx, calls, callbacks, archived }
}

const PREFIX = '/dsh-dev-workbench'
const rows = [
  {
    header: { id: 'session-000', cwd: 'D:\\proj\\mall', createdAt: 1000 },
    live: false,
  },
  {
    header: { id: 'session-001', cwd: 'D:\\proj\\mall', createdAt: 2000 },
    live: false,
  },
  {
    header: { id: 'session-002', cwd: 'D:\\proj\\mall', createdAt: 3000 },
    live: true,
  },
]

test('会话中心渐进加载：轻量列表不读日志，标题与摘要按需读取并缓存', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-session-cache-'))
  const cache = new SessionListCache({ file: join(dir, 'session-cache.json') })
  const { ctx, calls, callbacks } = makeContext(rows)
  const deps = {
    PREFIX,
    sessionCache: cache,
    cleanSummary: (text) => String(text || '').trim(),
    eventText: (event) => event?.data?.text || '',
  }
  try {
    // 1. 轻量列表：只调 listSessions，不读任何会话日志。
    const light = res()
    await handleRequest(
      request('GET', `${PREFIX}/sessions/light?devRoots=${encodeURIComponent(JSON.stringify(['D:\\proj\\mall']))}`),
      light,
      {},
      ctx,
      deps,
    )
    const lightPayload = responseJson(light)
    assert.equal(lightPayload.ok, true)
    assert.equal(lightPayload.sessions.length, 3)
    assert.equal(calls.titles, 0)
    assert.equal(calls.surfaces, 0)
    assert.equal(lightPayload.sessions.every((item) => item.titlePending === true), true)
    assert.equal(lightPayload.sessions.every((item) => item.summaryPending === true), true)
    assert.equal(lightPayload.sessions.find((item) => item.id === 'session-001').archived, true)
    assert.equal(lightPayload.sessions.find((item) => item.id === 'session-002').live, true)

    // 2. 补标题：只按传入 ids 读；未命名、失败分别处理。
    callbacks.noTitle = new Set(['session-001'])
    callbacks.rejectTitle = new Set(['session-002'])
    const titles = res()
    await handleRequest(
      request('POST', `${PREFIX}/sessions/titles`, { ids: ['session-000', 'session-001', 'session-002'] }),
      titles,
      {},
      ctx,
      deps,
    )
    const titlesPayload = responseJson(titles)
    assert.equal(calls.titles, 1)
    assert.deepEqual(calls.titleIds, ['session-000', 'session-001', 'session-002'])
    const byId = new Map(titlesPayload.titles.map((item) => [item.id, item]))
    assert.equal(byId.get('session-000').title, '标题 session-000')
    assert.equal(byId.get('session-000').missing, false)
    assert.equal(byId.get('session-001').title, '')
    assert.equal(byId.get('session-001').missing, false)
    assert.equal(byId.get('session-002').missing, true)

    // 3. 补摘要：只读当前页。
    const summaries = res()
    await handleRequest(
      request('POST', `${PREFIX}/sessions/summaries`, { ids: ['session-000', 'session-001'] }),
      summaries,
      {},
      ctx,
      deps,
    )
    const summaryPayload = responseJson(summaries)
    assert.equal(calls.surfaces, 2)
    assert.deepEqual(calls.surfaceIds, ['session-000', 'session-001'])
    const summaryById = new Map(summaryPayload.summaries.map((item) => [item.id, item]))
    assert.equal(summaryById.get('session-000').summary, '最新摘要 session-000')
    assert.equal(summaryById.get('session-000').updatedAt, 6000)

    // 4. 再次打开：冷会话直接用缓存，活跃会话和失败会话仍待补。
    const again = res()
    await handleRequest(request('GET', `${PREFIX}/sessions/light`), again, {}, ctx, deps)
    const second = responseJson(again)
    const cached0 = second.sessions.find((item) => item.id === 'session-000')
    assert.equal(cached0.title, '标题 session-000')
    assert.equal(cached0.titlePending, false)
    assert.equal(cached0.summary, '最新摘要 session-000')
    assert.equal(cached0.summaryPending, false)
    assert.equal(cached0.updatedAt, 6000)
    const unnamed = second.sessions.find((item) => item.id === 'session-001')
    assert.equal(unnamed.title, '')
    assert.equal(unnamed.titlePending, false)
    assert.equal(unnamed.summaryPending, false)
    const live = second.sessions.find((item) => item.id === 'session-002')
    assert.equal(live.titlePending, true)
    assert.equal(live.summaryPending, true)

    // 5. 缓存文件落盘，新实例可直接读到。
    await cache.flush()
    const reloaded = new SessionListCache({ file: join(dir, 'session-cache.json') })
    await reloaded.ensureLoaded()
    assert.equal(reloaded.titleOf('session-000').title, '标题 session-000')
    assert.equal(reloaded.summaryOf('session-000').summary, '最新摘要 session-000')
    assert.equal(reloaded.titleOf('session-002'), null)

    // 6. 会话产生新事件后缓存失效并落盘，下次打开重新读取。
    cache.invalidate('session-000')
    await cache.flush()
    assert.equal(cache.titleOf('session-000'), null)
    assert.equal(cache.summaryOf('session-000'), null)
    const afterInvalidate = new SessionListCache({ file: join(dir, 'session-cache.json') })
    await afterInvalidate.ensureLoaded()
    assert.equal(afterInvalidate.titleOf('session-000'), null)
    assert.equal(afterInvalidate.titleOf('session-001')?.title, '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('会话中心接口校验参数与归档状态', async () => {
  const { ctx } = makeContext(rows)
  const deps = { PREFIX, sessionCache: new SessionListCache({ file: null }) }
  const bad = res()
  await handleRequest(request('POST', `${PREFIX}/sessions/titles`, { ids: 'session-000' }), bad, {}, ctx, deps)
  assert.equal(bad.statusCode, 400)

  const empty = res()
  await handleRequest(request('POST', `${PREFIX}/sessions/summaries`, { ids: [] }), empty, {}, ctx, deps)
  assert.equal(empty.statusCode, 200)
  assert.deepEqual(responseJson(empty).summaries, [])

  const unknown = res()
  await handleRequest(request('POST', `${PREFIX}/sessions/titles`, { ids: ['ghost'] }), unknown, {}, ctx, deps)
  assert.equal(unknown.statusCode, 200)
  assert.equal(responseJson(unknown).titles[0].id, 'ghost')
})

test('会话缓存文件损坏时从空缓存开始，越界条目会被淘汰', async () => {
  assert.equal(typeof SessionListCache, 'function')
  const dir = await mkdtemp(join(tmpdir(), 'pw-session-cache-corrupt-'))
  try {
    const file = join(dir, 'cache.json')
    await writeFile(file, '{ not json', 'utf8')
    const cache = new SessionListCache({ file, maxEntries: 2 })
    await cache.ensureLoaded()
    assert.equal(cache.titleOf('a'), null)
    await cache.setTitles([
      { id: 'a', title: 'A', updatedAt: 1 },
      { id: 'b', title: 'B', updatedAt: 2 },
      { id: 'c', title: 'C', updatedAt: 3 },
    ])
    assert.equal(cache.titleOf('a'), null)
    assert.equal(cache.titleOf('b').title, 'B')
    assert.equal(cache.titleOf('c').title, 'C')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
