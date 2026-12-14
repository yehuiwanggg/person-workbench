import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { connectRelay } from '../src/main/mobile-remote/socket-relay'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

test('中继首段即时到达，普通请求并行返回，取消 SSE 后释放本地连接', { timeout: 5000 }, async () => {
  const controller = new AbortController()
  const hub = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  const closed = deferred<void>()
  const gateway = createServer((req, res) => {
    assert.equal(req.headers['x-pw-workbench-id'], 'wb_a')
    assert.equal(req.headers['x-pw-proxy'], 'relay')
    if (req.url?.endsWith('/follow')) {
      res.on('close', () => closed.resolve())
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: 第一段\n\n')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  gateway.listen(0, '127.0.0.1')
  await Promise.all([once(gateway, 'listening'), once(hub, 'listening')])
  try {
    const connection = once(hub, 'connection')
    const done = connectRelay({
      serverUrl: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`,
      workbenchId: 'wb_a', secret: 'test',
    }, (gateway.address() as AddressInfo).port, controller.signal, () => {})
    const [socket, upgrade] = await connection
    assert.equal(upgrade.url, '/cp/v1/relay/ws')
    assert.equal(upgrade.headers['x-workbench-id'], 'wb_a')
    const first = deferred<string>()
    const normal = deferred<string>()
    const normalType = deferred<string>()
    ;(socket as WebSocket).on('message', (raw) => {
      const frame = JSON.parse(raw.toString())
      if (frame.type === 'head' && frame.id === 'normal') normalType.resolve(frame.contentType)
      if (frame.type === 'data') {
        const text = Buffer.from(frame.body, 'base64').toString()
        if (frame.id === 'stream') first.resolve(text)
        if (frame.id === 'normal') normal.resolve(text)
      }
    })
    const request = (id: string, path: string) => socket.send(JSON.stringify({
      type: 'request', id, path, headers: {}, method: 'GET', body: null,
    }))
    request('stream', '/remote-gateway/sessions/one/follow')
    assert.equal(await first.promise, 'data: 第一段\n\n')
    request('normal', '/remote-gateway/health')
    assert.equal(await normal.promise, '{"ok":true}')
    assert.equal(await normalType.promise, 'application/json')
    socket.send(JSON.stringify({ type: 'cancel', id: 'stream' }))
    await closed.promise
    controller.abort()
    await done
  } finally {
    controller.abort()
    hub.close()
    gateway.closeAllConnections()
    gateway.close()
  }
})
