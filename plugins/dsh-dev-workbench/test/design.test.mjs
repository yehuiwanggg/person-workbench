import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DesignServer,
  createDesignScreen,
  hostOk,
  injectPicker,
  listDesignFiles,
  normalizeDesignLink,
  parseDesignLinks,
  parseDesignMeta,
  readDesignVariables,
} from '../lib/design/static-server.js'
import { listDesignAssets } from '../lib/design/assets.js'
import { captureVersion, listVersions, restoreVersion } from '../lib/design/versions.js'
import { registerDesignTool } from '../lib/design/tool.js'
import { eventsMethods } from '../lib/workbench/events.js'

const root = await mkdtemp(join(tmpdir(), 'wb-design-'))

function get(origin, path, host) {
  const url = new URL(origin)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: url.port,
        path,
        headers: host ? { host } : {},
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

try {
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await writeFile(join(root, 'node_modules', 'ignored.html'), '<html>ignored</html>')
  await writeFile(join(root, 'tokens.css'), ':root { --brand: #2f5d50; --radius: 12px; }')
  await writeFile(
    join(root, 'index.html'),
    '<html><head><meta name="dsh-design" content="app 390x844"><title>首页</title></head><body><h1>Hi</h1></body></html>',
  )
  await writeFile(join(root, 'b.html'), '<html><body>B</body></html>')

  assert.equal(injectPicker('<html><body></body></html>').includes('/__pw_design__/picker.js'), true)
  assert.deepEqual(parseDesignMeta('<meta name="dsh-design" content="app 390x844">'), {
    kind: 'app',
    width: 390,
    height: 844,
    title: '',
  })

  const files = listDesignFiles(root)
  assert.deepEqual(files.map((file) => file.rel), ['index.html', 'b.html'])
  assert.equal(files[0].kind, 'app')
  assert.equal(files[0].width, 390)
  assert.equal(files[0].title, '首页')

  assert.deepEqual(readDesignVariables(root), [
    { name: '--brand', value: '#2f5d50', file: 'tokens.css' },
    { name: '--radius', value: '12px', file: 'tokens.css' },
  ])

  await mkdir(join(root, 'assets'), { recursive: true })
  await mkdir(join(root, 'refs'), { recursive: true })
  await writeFile(join(root, 'assets', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  await writeFile(join(root, 'assets', 'font.woff2'), 'wOF2')
  await writeFile(join(root, 'assets', 'notes.txt'), 'ignore')
  await writeFile(join(root, 'refs', 'ref.jpg'), Buffer.from([0xff, 0xd8, 0xff]))
  await writeFile(join(root, '.hidden.png'), Buffer.from([0x89]))
  await writeFile(join(root, 'node_modules', 'ignored.png'), Buffer.from([0x89]))

  const assets = listDesignAssets(root)
  assert.deepEqual(assets.map((asset) => asset.rel), [
    'assets/logo.png',
    'refs/ref.jpg',
    'assets/font.woff2',
  ])
  assert.equal(assets[0].type, 'image')
  assert.equal(assets[0].ext, 'png')
  assert.equal(assets[1].type, 'image')
  assert.equal(assets[2].type, 'font')
  assert.equal(assets.some((asset) => asset.rel.includes('hidden')), false)
  assert.equal(assets.some((asset) => asset.rel.includes('node_modules')), false)

  const created = createDesignScreen(root, 'web')
  assert.equal(created, 'screen-1.html')
  const createdAgain = createDesignScreen(root, 'web')
  assert.equal(createdAgain, 'screen-2.html')
  assert.equal((await readFile(join(root, created), 'utf8')).includes('dsh-design'), true)

  const server = new DesignServer({ root })
  const info = await server.open()
  try {
    assert.equal(info.origin.startsWith('http://127.0.0.1:'), true)
    assert.equal(hostOk(`127.0.0.1:${info.port}`, info.port), true)
    assert.equal(hostOk(`evil.test:${info.port}`, info.port), false)

    const home = await get(info.origin, '/')
    assert.equal(home.status, 200)
    assert.match(home.body, /__pw_design__\/picker\.js/)
    assert.match(home.body, /<h1>Hi<\/h1>/)

    const picker = await get(info.origin, '/__pw_design__/picker.js')
    assert.equal(picker.status, 200)
    assert.match(picker.headers['content-type'], /javascript/)
    // picker 既要能选元素、也要把真实按钮位置报给画布连线。
    assert.match(picker.body, /type: 'links'/)
    assert.match(picker.body, /linkBoxes/)

    const css = await get(info.origin, '/tokens.css')
    assert.equal(css.status, 200)
    assert.match(css.headers['content-type'], /text\/css/)

    const traversal = await get(info.origin, '/%2e%2e/package.json')
    assert.equal(traversal.status, 404)

    const badHost = await get(info.origin, '/', 'evil.test')
    assert.equal(badHost.status, 403)
  } finally {
    server.close()
  }

  const store = new Map()
  await writeFile(join(root, 'index.html'), '<html><body>v2</body></html>')
  const version = captureVersion(store, root, '第二版')
  assert.ok(version && version.count > 0)
  assert.equal(listVersions(store, root)[0].label, '第二版')
  await writeFile(join(root, 'index.html'), '<html><body>broken</body></html>')
  const restored = restoreVersion(store, root, version.id)
  assert.equal(restored.count, version.count)
  assert.match(await readFile(join(root, 'index.html'), 'utf8'), /v2/)

  const toolRoot = await mkdtemp(join(tmpdir(), 'wb-design-tool-'))
  try {
    let spec = null
    let opened = null
    const ctx = {
      tools: {
        register(input) {
          spec = input
          return () => {}
        },
      },
      get(name) {
        if (name === 'workingDirectory') return { ensure: async () => toolRoot }
        return undefined
      },
    }
    const wb = {
      ensureDesignServer: async () => ({ origin: 'http://127.0.0.1:4321' }),
      designSnapshot: () => {},
      broadcast: (payload) => { opened = payload },
      designFileList: (target) => listDesignFiles(target),
    }
    registerDesignTool(ctx, wb)
    assert.equal(spec?.name, 'design_open')
    assert.deepEqual(Object.keys(spec.parameters.properties).sort(), ['kind', 'path'])

    const empty = await spec.execute({}, { agent: { session: { id: 's1' } } })
    assert.equal(empty.root, join(toolRoot, 'design'))
    assert.match(empty.text, /还没有 HTML/)
    assert.equal(opened?.action, 'open')
    assert.equal(opened?.reason, 'tool')

    await mkdir(join(toolRoot, 'design'), { recursive: true })
    await writeFile(join(toolRoot, 'design', 'screen.html'), '<html></html>')
    const html = await spec.execute(
      { path: join(toolRoot, 'design', 'screen.html') },
      { agent: { session: { id: 's1' } } },
    )
    assert.equal(html.root, join(toolRoot, 'design'))
    assert.match(html.text, /1 屏/)

    const calls = []
    const fake = {
      designSignals: new Map(),
      sessionRoots: new Map(),
      lastRoot: '',
      broadcastDesignOpen: async (target, reason) => { calls.push({ target, reason }) },
    }
    const session = { id: 'session-keyword', cwd: toolRoot }
    eventsMethods.maybeDesignFromUserMessage.call(fake, session, '帮我设计一下登录页')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(calls, [{ target: toolRoot, reason: 'keyword' }])
    // 同一会话 30 秒内不重复触发。
    eventsMethods.maybeDesignFromUserMessage.call(fake, session, '再画个界面')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls.length, 1)
    // 单独一个“设计”是开发讨论，不切设计 tab。
    eventsMethods.maybeDesignFromUserMessage.call(fake, { id: 'session-2', cwd: toolRoot }, '设计模式怎么用')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls.length, 1)
  } finally {
    await rm(toolRoot, { recursive: true, force: true })
  }
} finally {
  await rm(root, { recursive: true, force: true })
}

// 屏间连线：a[href] / data-href / onclick 都认，外链、锚点和目录外目标忽略。
{
  const linkRoot = await mkdtemp(join(tmpdir(), 'wb-design-links-'))
  try {
    await mkdir(join(linkRoot, 'pages'), { recursive: true })
    await writeFile(
      join(linkRoot, 'index.html'),
      '<html><body><a href="b.html">去 B</a><a href="#top">锚点</a><a href="https://example.com/x.html">外链</a></body></html>',
    )
    await writeFile(
      join(linkRoot, 'b.html'),
      '<html><body><button data-href="pages/detail.html">详情</button>'
        + '<button onclick="location.href=\'index.html\'">回首页</button></body></html>',
    )
    await writeFile(
      join(linkRoot, 'pages', 'detail.html'),
      '<html><body><a href="../b.html">返回</a><a href="missing.html">缺失</a></body></html>',
    )
    assert.deepEqual(parseDesignLinks(linkRoot), [
      { from: 'b.html', to: 'index.html' },
      { from: 'b.html', to: 'pages/detail.html' },
      { from: 'index.html', to: 'b.html' },
      { from: 'pages/detail.html', to: 'b.html' },
    ])
    assert.equal(normalizeDesignLink('pages/detail.html', '../b.html'), 'b.html')
    assert.equal(normalizeDesignLink('index.html', 'javascript:void(0)'), '')
    assert.equal(normalizeDesignLink('index.html', '../../outside.html'), '')
  } finally {
    await rm(linkRoot, { recursive: true, force: true })
  }
}

console.log('design tests passed')