import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Socket } from 'node:net'
import { test } from 'node:test'
import {
  isTransientNetworkError,
  requestWorkbench,
  stopWorkbenchServers,
} from '../src/main/dev-workbench/dev-workbench-request'

/** 记录收到的每个请求，方便断言重试次数与请求方法。 */
interface Probe {
  url: string
  methods: string[]
  /** 服务端看到的客户端端口：每个请求都应换成新连接，所以 4 次请求应有 4 个端口。 */
  ports: Set<number>
  close: () => Promise<void>
}

async function startProbe(
  handle: (_hit: { method: string; count: number; body: string }, _response: ServerResponse) => void,
): Promise<Probe> {
  let count = 0
  const methods: string[] = []
  const sockets = new Set<Socket>()
  const ports = new Set<number>()
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      count += 1
      methods.push(incoming.method ?? 'GET')
      if (incoming.socket.remotePort) ports.add(incoming.socket.remotePort)
      handle(
        { method: incoming.method ?? 'GET', count, body: Buffer.concat(chunks).toString('utf8') },
        response,
      )
    })
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    methods,
    ports,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

test('退出前通过插件 /server 停掉全部项目服务', async () => {
  let seenBody = ''
  const probe = await startProbe(({ method, body }, response) => {
    assert.equal(method, 'POST')
    seenBody = body
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  })
  try {
    const port = Number(new URL(probe.url).port)
    assert.equal(await stopWorkbenchServers(port, 1000), true)
    assert.deepEqual(JSON.parse(seenBody), { action: 'stopAll' })
    assert.equal(probe.methods.length, 1)
  } finally {
    await probe.close()
  }
})

test('DSH 未启动时不发停止请求', async () => {
  assert.equal(await stopWorkbenchServers(null), false)
})

test('不复用连接：每个请求都用新连接', async () => {
  const probe = await startProbe((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  })
  try {
    // 服务端把连接标记为可复用，客户端也必须主动关掉，否则会撞上复用连接被 reset 的问题。
    for (let index = 0; index < 4; index += 1) {
      const response = await requestWorkbench(`${probe.url}/tree`, { method: 'GET' }, true)
      assert.equal(response.ok, true)
      assert.equal(response.text, '{"ok":true}')
    }
    assert.equal(probe.methods.length, 4)
    assert.equal(probe.ports.size, 4)
  } finally {
    await probe.close()
  }
})

test('GET 遇到连接重置会退避重试并最终成功', async () => {
  const probe = await startProbe(({ count }, response) => {
    if (count <= 2) {
      // 直接掐掉连接：客户端看到的就是 ECONNRESET。
      response.socket?.destroy()
      return
    }
    response.writeHead(200)
    response.end('ok')
  })
  try {
    const response = await requestWorkbench(`${probe.url}/tree`, { method: 'GET' }, true)
    assert.equal(response.text, 'ok')
    assert.equal(probe.methods.length, 3)
  } finally {
    await probe.close()
  }
})

test('POST 不重试，失败一次就抛错', async () => {
  const probe = await startProbe((_request, response) => {
    response.socket?.destroy()
  })
  try {
    await assert.rejects(() => requestWorkbench(`${probe.url}/tree`, { method: 'POST' }, false))
    assert.equal(probe.methods.length, 1)
    assert.deepEqual(probe.methods, ['POST'])
  } finally {
    await probe.close()
  }
})

test('重试耗尽后把最后一次错误抛出去', async () => {
  const probe = await startProbe((_request, response) => {
    response.socket?.destroy()
  })
  try {
    await assert.rejects(() => requestWorkbench(`${probe.url}/tree`, { method: 'GET' }, true))
    assert.equal(probe.methods.length, 3)
  } finally {
    await probe.close()
  }
})

test('非 2xx 不重试，原样返回状态码与正文', async () => {
  const probe = await startProbe((_request, response) => {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end('{"ok":false,"error":"boom"}')
  })
  try {
    const response = await requestWorkbench(`${probe.url}/tree`, { method: 'GET' }, true)
    assert.equal(response.ok, false)
    assert.equal(response.status, 500)
    assert.equal(response.text, '{"ok":false,"error":"boom"}')
    assert.equal(probe.methods.length, 1)
  } finally {
    await probe.close()
  }
})

test('POST 正文按原样传给宿主', async () => {
  const probe = await startProbe((request, response) => {
    response.writeHead(200)
    response.end(JSON.stringify({ ok: true, received: request.body }))
  })
  try {
    const payload = JSON.stringify({ action: 'commit', message: 'x' })
    const response = await requestWorkbench(
      `${probe.url}/git/source-control`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload },
      false,
    )
    assert.equal(response.ok, true)
    assert.deepEqual(JSON.parse(response.text), { ok: true, received: payload })
  } finally {
    await probe.close()
  }
})

test('瞬时网络错误识别', () => {
  assert.equal(isTransientNetworkError({ cause: { code: 'ECONNRESET' } }), true)
  assert.equal(isTransientNetworkError({ code: 'ECONNREFUSED' }), true)
  assert.equal(isTransientNetworkError({ cause: { code: 'ENOENT' } }), false)
  assert.equal(isTransientNetworkError(null), false)
  assert.equal(isTransientNetworkError('boom'), false)
  // 超时/取消不能算瞬时网络错误，否则会对着已经取消的信号白重试。
  assert.equal(isTransientNetworkError(Object.assign(new Error('aborted'), { name: 'AbortError' })), false)
  assert.equal(isTransientNetworkError({ name: 'AbortError', cause: { code: 'ECONNRESET' } }), false)
})

test('取消搜索会关闭已经发到 Host 的请求，而且不重试', { timeout: 5000 }, async () => {
  const controller = new AbortController()
  let markClosed: () => void = () => undefined
  const closed = new Promise<void>((resolve) => { markClosed = resolve })
  const probe = await startProbe((_request, response) => {
    response.once('close', markClosed)
    controller.abort()
  })
  try {
    await assert.rejects(
      requestWorkbench(`${probe.url}/search?q=fixture`, { method: 'GET', signal: controller.signal }, true),
      { name: 'AbortError' },
    )
    await closed
    assert.deepEqual(probe.methods, ['GET'])
  } finally {
    await probe.close()
  }
})
