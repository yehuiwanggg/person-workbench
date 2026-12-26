import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  WorkbenchProxy,
  compactWorkbenchState,
  readWorkbenchLogs,
  readWorkbenchState,
  runWorkbenchAction,
  validateWorkbenchAction,
} from '../lib/workbench-proxy.js'

test('compactWorkbenchState 只带出手机需要的字段并截断长输出', () => {
  const state = compactWorkbenchState({
    capabilities: { platform: 'win32' },
    projects: [{ id: 'p1', name: '项目', path: 'D:/p1', port: 8080, command: 'npm run dev', detected: { kind: 'node', framework: 'vite' } }],
    servers: [{ id: 'p1', status: 'running', outputLast: 'ready', external: true, extra: 'x' }],
    jobs: [{ id: 'j1', projectId: 'p1', name: '项目', status: 'ok', output: 'x'.repeat(5000), artifacts: [{ name: 'a.jar', files: 3 }] }],
  })
  assert.equal(state.platform, 'win32')
  assert.deepEqual(state.projects[0], {
    id: 'p1', name: '项目', path: 'D:/p1', kind: 'node', framework: 'vite', port: 8080, command: 'npm run dev',
  })
  assert.equal(state.servers[0].extra, undefined)
  assert.equal(state.servers[0].external, true)
  assert.equal(state.jobs[0].output.length, 4000)
  assert.deepEqual(state.jobs[0].artifacts, [{ name: 'a.jar', files: 3 }])
})

test('validateWorkbenchAction 只接受白名单动作和项目 id', () => {
  assert.deepEqual(validateWorkbenchAction({ action: 'build', id: ' p1 ' }), { action: 'build', id: 'p1' })
  assert.throws(() => validateWorkbenchAction({ action: 'rm -rf', id: 'p1' }), /不支持/)
  assert.throws(() => validateWorkbenchAction({ action: 'start', id: '' }), /缺少项目 id/)
})

test('WorkbenchProxy 按 Host 白名单调用本机工作台并解析错误', async () => {
  const calls = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      calls.push({ url: req.url, host: req.headers.host, body: Buffer.concat(chunks).toString('utf8') })
      if (req.url === '/dsh-dev-workbench/state') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, projects: [], servers: [], jobs: [] }))
        return
      }
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: '项目不存在' }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const proxy = new WorkbenchProxy(() => port)
    const state = await readWorkbenchState(proxy)
    assert.equal(state.ok, true)
    assert.equal(calls[0].host, `127.0.0.1:${port}`)
    await assert.rejects(() => proxy.call('/build', { method: 'POST', body: { id: 'p1' } }), (error) => {
      assert.equal(error.statusCode, 400)
      assert.equal(error.message, '项目不存在')
      return true
    })
    assert.equal(JSON.parse(calls[1].body).id, 'p1')
    await assert.rejects(() => readWorkbenchLogs(proxy, { id: '' }), /项目不存在/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('runWorkbenchAction 的 restart 先停后起，build 走 /build', async () => {
  const calls = []
  const proxy = {
    call: async (path, options) => {
      calls.push({ path, body: options.body })
      return { ok: true }
    },
  }
  await runWorkbenchAction(proxy, { action: 'build', id: 'p1' })
  assert.deepEqual(calls[0], { path: '/build', body: { id: 'p1' } })
  calls.length = 0
  await runWorkbenchAction(proxy, { action: 'restart', id: 'p1' })
  assert.deepEqual(calls.map((item) => item.body.action), ['stop', 'start'])
})
