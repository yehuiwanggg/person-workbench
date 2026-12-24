import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LocalMediaServer } from '../src/main/media/local-media-server'

test('本地媒体服务：令牌地址可 Range 取流，未登记地址 404，跨源可读', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pw-media-'))
  const server = new LocalMediaServer()
  try {
    const file = join(dir, 'demo.txt')
    await writeFile(file, 'hello world')
    await server.start()
    const url = server.register(file, 'text/plain')
    assert.ok(url)
    assert.equal(server.register(join(dir, 'missing.txt'), 'text/plain'), null)

    const full = await fetch(url)
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('access-control-allow-origin'), '*')
    assert.equal(full.headers.get('content-type'), 'text/plain')
    assert.equal(await full.text(), 'hello world')

    const partial = await fetch(url, { headers: { Range: 'bytes=6-10' } })
    assert.equal(partial.status, 206)
    assert.equal(partial.headers.get('content-range'), 'bytes 6-10/11')
    assert.equal(await partial.text(), 'world')

    const invalid = await fetch(url, { headers: { Range: 'bytes=99-' } })
    assert.equal(invalid.status, 416)

    const missing = await fetch(server.baseUrl + '/media/00000000000000000000000000000000/x.txt')
    assert.equal(missing.status, 404)
  } finally {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
