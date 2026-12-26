import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import test from 'node:test'
import { PreviewProxy, isPortListening, lanAddresses } from '../lib/preview.js'

async function freePort() {
  const server = createNetServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function withTarget(run) {
  const target = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/hello` })
      res.end()
      return
    }
    if (req.url === '/frame') {
      res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' })
      res.end('<h1>preview</h1>')
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(`hello ${req.url}`)
  })
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve))
  const port = target.address().port
  try {
    await run(port)
  } finally {
    await new Promise((resolve) => target.close(resolve))
  }
}

test('isPortListening 只认可真正在监听的端口', async () => {
  await withTarget(async (port) => {
    assert.equal(await isPortListening(port), true)
    assert.equal(await isPortListening(await freePort()), false)
  })
})

test('PreviewProxy 拒绝未监听端口并返回局域网地址', async () => {
  await withTarget(async (targetPort) => {
    const proxy = new PreviewProxy({ port: await freePort(), host: '127.0.0.1' })
    try {
      const closedPort = await freePort()
      await assert.rejects(() => proxy.open({ port: closedPort }), /没有在监听/)
      const opened = await proxy.open({ port: targetPort })
      assert.match(opened.token, /^[a-f0-9]+$/)
      assert.ok(opened.ttlSec >= 60 && opened.ttlSec <= 1800)
      assert.ok(opened.urls.length >= 1)
      assert.ok(opened.urls.every((url) => url.includes(`/_open/${opened.token}`)))
      assert.ok(Array.isArray(lanAddresses()))
    } finally {
      proxy.dispose()
    }
  })
})

test('PreviewProxy 用一次性 token 换 Cookie 后代理目标服务，过期即拒绝', async () => {
  await withTarget(async (targetPort) => {
    const proxyPort = await freePort()
    const proxy = new PreviewProxy({ port: proxyPort, host: '127.0.0.1' })
    proxy.start()
    try {
      const opened = await proxy.open({ port: targetPort })
      const base = `http://127.0.0.1:${proxyPort}`

      // 无 Cookie 直接访问被拒绝。
      const denied = await fetch(`${base}/hello`)
      assert.equal(denied.status, 403)

      const open = await fetch(`${base}/_open/${opened.token}`, { redirect: 'manual' })
      assert.equal(open.status, 302)
      assert.equal(open.headers.get('location'), '/')
      const cookie = open.headers.get('set-cookie')?.split(';')[0] ?? ''
      assert.match(cookie, /^wb_preview=/)

      const hello = await fetch(`${base}/hello?x=1`, { headers: { cookie } })
      assert.equal(hello.status, 200)
      assert.equal(await hello.text(), 'hello /hello?x=1')

      // 目标服务重定向到 127.0.0.1 时改成站内相对路径。
      const redirect = await fetch(`${base}/redirect`, { headers: { cookie }, redirect: 'manual' })
      assert.equal(redirect.status, 302)
      assert.equal(redirect.headers.get('location'), '/hello')

      // 去掉阻止 iframe 的响应头。
      const frame = await fetch(`${base}/frame`, { headers: { cookie } })
      assert.equal(frame.headers.get('x-frame-options'), null)

      // 过期 token 立即失效。
      const entry = proxy.tokens.get(opened.token)
      assert.ok(entry)
      entry.expiresAt = Date.now() - 1
      const expired = await fetch(`${base}/hello`, { headers: { cookie } })
      assert.equal(expired.status, 403)
    } finally {
      proxy.dispose()
    }
  })
})
