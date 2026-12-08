import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerPreviewTool } from '../lib/workbench/tool-preview.js'

const TOKEN = 'test-token'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'pw-preview-tool-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const calls = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    calls.push({ body, token: req.headers['x-person-workbench-preview-token'] })
    res.writeHead(200, { 'content-type': 'application/json' })
    if (body.action === 'open') {
      res.end(JSON.stringify({ ok: true, result: { id: 7, url: body.url || 'http://127.0.0.1:5190/' } }))
    } else if (body.action === 'snapshot') {
      res.end(JSON.stringify({
        ok: true,
        result: {
          title: '测试页',
          url: 'http://127.0.0.1:5190/',
          text: '页面正文',
          elements: [{ ref: 1, tag: 'button', role: '', name: '提交', type: '', value: '', disabled: false, fingerprint: 'button|||提交', rect: {} }],
        },
      }))
    } else if (body.action === 'console') {
      res.end(JSON.stringify({
        ok: true,
        result: { lines: [{ level: 'error', text: JSON.stringify({ args: [{ value: 'boom' }] }) }] },
      }))
    } else if (body.action === 'refresh') {
      res.end(JSON.stringify({ ok: true, result: { refreshed: true, url: 'http://127.0.0.1:5190/next' } }))
    } else if (body.action === 'type') {
      res.end(JSON.stringify({ ok: true, result: { ref: body.ref, length: String(body.text || '').length, changed: true } }))
    } else if (body.action === 'eval') {
      res.end(JSON.stringify({ ok: true, result: 42 }))
    } else if (body.action === 'viewport') {
      res.end(JSON.stringify({ ok: true, result: { width: body.width, height: body.height, dpr: body.dpr || 1, mobile: body.mobile === true } }))
    } else {
      res.end(JSON.stringify({ ok: true, result: { ok: true } }))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  t.after(() => new Promise((resolve) => server.close(resolve)))
  await writeFile(
    join(home, '.person-workbench-preview.json'),
    JSON.stringify({ url: `http://127.0.0.1:${port}/command`, token: TOKEN, pid: process.pid }),
  )
  return { home, calls }
}

function tool(home, t) {
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })
  let spec = null
  registerPreviewTool({
    tools: { register(value) { spec = value; return () => {} } },
    get() { return null },
  })
  assert.ok(spec)
  return spec
}

test('workbench_preview registers its action surface', async (t) => {
  const { home } = await fixture(t)
  const spec = tool(home, t)
  assert.equal(spec.name, 'workbench_preview')
  assert.deepEqual(spec.parameters.properties.action.enum, [
    'open', 'close', 'snapshot', 'click', 'type', 'press', 'eval', 'screenshot', 'viewport', 'console', 'refresh',
  ])
})

test('open 默认在后台运行，不需要 background 参数', async (t) => {
  const { home, calls } = await fixture(t)
  const spec = tool(home, t)
  const result = await spec.execute({ action: 'open', url: 'http://127.0.0.1:5190/', path: 'D:/demo/web' }, {})
  assert.equal(calls[0].body.background, true)
  assert.equal(calls[0].body.url, 'http://127.0.0.1:5190/')
  assert.match(result.text, /后台验证中打开/)
  assert.match(result.text, /id=7/)
})

test('open 传 visible 才打开可见预览', async (t) => {
  const { home, calls } = await fixture(t)
  const spec = tool(home, t)
  const result = await spec.execute(
    { action: 'open', url: 'http://127.0.0.1:5190/', path: 'D:/demo/web', visible: true },
    {},
  )
  assert.equal(calls[0].body.background, undefined)
  assert.match(result.text, /按你的要求打开可见预览/)
})

test('open 没给 url 时回退到可见项目预览并提示', async (t) => {
  const { home, calls } = await fixture(t)
  const spec = tool(home, t)
  const result = await spec.execute({ action: 'open', path: 'D:/demo/web' }, {})
  assert.equal(calls[0].body.background, undefined)
  assert.match(result.text, /没给 url/)
})

test('snapshot formats elements and sends the control token', async (t) => {
  const { home, calls } = await fixture(t)
  const spec = tool(home, t)
  const result = await spec.execute({ action: 'snapshot', path: 'D:/demo/web' }, {})
  assert.match(result.text, /可操作元素 1 个/)
  assert.match(result.text, /\[1\] button “提交”/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].token, TOKEN)
  assert.equal(calls[0].body.path, 'D:\\demo\\web')
  assert.equal(result.ok, true)
})

test('click and type forward ref/text', async (t) => {
  const { home, calls } = await fixture(t)
  const spec = tool(home, t)
  await spec.execute({ action: 'type', path: 'D:/demo/web', ref: 2, text: '你好', clear: true }, {})
  assert.deepEqual(
    { action: calls[0].body.action, ref: calls[0].body.ref, text: calls[0].body.text, clear: calls[0].body.clear },
    { action: 'type', ref: 2, text: '你好', clear: true },
  )
})

test('refresh and console always return object data', async (t) => {
  const { home } = await fixture(t)
  const spec = tool(home, t)
  const refreshed = await spec.execute({ action: 'refresh', path: 'D:/demo/web' }, {})
  assert.equal(refreshed.data.refreshed, true)
  assert.match(refreshed.text, /已刷新：http:\/\/127\.0\.0\.1:5190\/next/)
  const logged = await spec.execute({ action: 'console', path: 'D:/demo/web' }, {})
  assert.deepEqual(Object.keys(logged.data), ['lines'])
  assert.match(logged.text, /\[error\] boom/)
})

test('eval scalar values are wrapped so the output stays an object', async (t) => {
  const { home } = await fixture(t)
  const spec = tool(home, t)
  const result = await spec.execute({ action: 'eval', path: 'D:/demo/web', expression: '40 + 2' }, {})
  assert.equal(result.data.value, 42)
  assert.equal(result.text, '42')
})

test('viewport forwards the target size and reports it', async (t) => {
  const { home, calls } = await fixture(t)
  const spec = tool(home, t)
  const result = await spec.execute({ action: 'viewport', path: 'D:/demo/web', width: 1440, height: 900, dpr: 2 }, {})
  assert.deepEqual(
    { width: calls[0].body.width, height: calls[0].body.height, dpr: calls[0].body.dpr },
    { width: 1440, height: 900, dpr: 2 },
  )
  assert.match(result.text, /1440×900/)
})

test('missing control file returns a readable error', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pw-preview-tool-empty-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const spec = tool(home, t)
  await assert.rejects(
    () => spec.execute({ action: 'snapshot' }, {}),
    /工作台预览服务未连接/,
  )
})