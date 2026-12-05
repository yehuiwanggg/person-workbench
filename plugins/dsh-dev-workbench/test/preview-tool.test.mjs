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
    if (body.action === 'snapshot') {
      res.end(JSON.stringify({
        ok: true,
        result: {
          title: '测试页',
          url: 'http://127.0.0.1:5190/',
          text: '页面正文',
          elements: [{ ref: 1, tag: 'button', role: '', name: '提交', type: '', value: '', disabled: false, rect: {} }],
        },
      }))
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
    'open', 'close', 'snapshot', 'click', 'type', 'press', 'eval', 'screenshot', 'console', 'refresh',
  ])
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

test('missing control file returns a readable error', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'pw-preview-tool-empty-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const spec = tool(home, t)
  await assert.rejects(
    () => spec.execute({ action: 'snapshot' }, {}),
    /工作台预览服务未连接/,
  )
})