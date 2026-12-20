import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DesignServer,
  createDesignScreen,
  hostOk,
  injectPicker,
  injectViewport,
  listDesignFiles,
  normalizeDesignLink,
  parseDesignLinks,
  parseDesignMeta,
  readDesignVariables,
} from '../lib/design/static-server.js'
import { listDesignAssets, safeAssetName, saveDesignAsset, trashDesignAsset } from '../lib/design/assets.js'
import { DesignShare, lanAddress } from '../lib/design/share.js'
import { normalizeSourceRel, readDesignSource, saveDesignSource } from '../lib/design/source.js'
import { qrMatrix, qrPath } from '../lib/design/qr.js'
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
    // 改字：contenteditable 就地编辑，改完整页 HTML 回传；对齐复用同一条保存链路。
    assert.match(picker.body, /contenteditable/)
    assert.match(picker.body, /text-commit/)
    assert.match(picker.body, /applyAlign/)
    assert.match(picker.body, /data\.type === 'text'/)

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

  // 版本列表满 40 时，“恢复前”快照会淘汰最旧版本；目标必须在快照前锁定，
  // 否则恢复最旧一版会报“版本不存在或已被清理”。
  const pinnedRoot = await mkdtemp(join(tmpdir(), 'wb-design-pinned-'))
  try {
    await writeFile(join(pinnedRoot, 'index.html'), '<html>target</html>')
    const pinnedStore = new Map()
    const target = captureVersion(pinnedStore, pinnedRoot, '目标版本')
    for (let index = 1; index < 40; index += 1) captureVersion(pinnedStore, pinnedRoot, `版本 ${index}`)
    assert.equal(listVersions(pinnedStore, pinnedRoot).length, 40)
    await writeFile(join(pinnedRoot, 'index.html'), '<html>changed</html>')
    const pinned = restoreVersion(pinnedStore, pinnedRoot, target.id)
    assert.equal(pinned.count, 1)
    assert.match(await readFile(join(pinnedRoot, 'index.html'), 'utf8'), /target/)
  } finally {
    await rm(pinnedRoot, { recursive: true, force: true })
  }

  // 部分文件恢复失败时要带回 failed，界面不能只显示“已恢复”。
  const partialRoot = await mkdtemp(join(tmpdir(), 'wb-design-partial-'))
  try {
    await writeFile(join(partialRoot, 'a.txt'), 'a-target')
    await writeFile(join(partialRoot, 'b.txt'), 'b-target')
    const partialStore = new Map()
    const partial = captureVersion(partialStore, partialRoot, '部分失败')
    await rm(join(partialRoot, 'b.txt'))
    await mkdir(join(partialRoot, 'b.txt'))
    const result = restoreVersion(partialStore, partialRoot, partial.id)
    assert.equal(result.total, 2)
    assert.equal(result.count, 1)
    assert.equal(result.failed.length, 1)
    assert.equal(result.failed[0].rel, 'b.txt')
  } finally {
    await rm(partialRoot, { recursive: true, force: true })
  }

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
      workbenchRegistry: {
        dev: [{ root: toolRoot, name: '演示项目' }],
        design: [{ root: join(toolRoot, 'design'), name: '演示设计' }],
      },
      broadcastDesignOpen: async (target, reason) => { calls.push({ target, reason }) },
    }
    const session = { id: 'session-keyword', cwd: toolRoot }
    eventsMethods.maybeDesignFromUserMessage.call(fake, session, '帮我设计一下登录页')
    await new Promise((resolve) => setTimeout(resolve, 10))
    // 开发会话里的设计关键词不再自动抢占前台或落到最近开发目录，交给模型显式调用 design_open。
    assert.deepEqual(calls, [])
    const designSession = { id: 'session-design-keyword', cwd: join(toolRoot, 'design') }
    eventsMethods.maybeDesignFromUserMessage.call(fake, designSession, '帮我设计一下登录页')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.deepEqual(calls, [{ target: join(toolRoot, 'design'), reason: 'keyword' }])
    // 同一会话 30 秒内不重复触发。
    eventsMethods.maybeDesignFromUserMessage.call(fake, designSession, '再画个界面')
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls.length, 1)
    // 单独一个“设计”是开发讨论，不切设计 tab。
    eventsMethods.maybeDesignFromUserMessage.call(fake, { id: 'session-2', cwd: join(toolRoot, 'design') }, '设计模式怎么用')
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

function shareGet(share, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: share.ip, port: share.port, path, headers }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }))
    })
    req.on('error', reject)
    req.end()
  })
}

// 素材：文件名清洗、同名不覆盖、只支持图片/字体、删除走 .trash
{
  const assetRoot = await mkdtemp(join(tmpdir(), 'wb-design-assets-'))
  try {
    assert.equal(safeAssetName('C:\\Users\\me\\Logo?.PNG'), 'Logo-.PNG')
    assert.equal(safeAssetName('run.exe'), '')
    assert.equal(safeAssetName('   '), '')
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64')
    const first = saveDesignAsset(assetRoot, 'Hero Banner?.PNG', 'data:image/png;base64,' + png)
    assert.equal(first.rel, 'assets/Hero Banner-.PNG')
    assert.equal(first.type, 'image')
    assert.equal(first.size, 8)
    const second = saveDesignAsset(assetRoot, 'Hero Banner?.PNG', png)
    assert.equal(second.rel, 'assets/Hero Banner--2.PNG')
    assert.throws(() => saveDesignAsset(assetRoot, 'setup.exe', png), /只支持图片和字体/)
    assert.throws(() => saveDesignAsset(assetRoot, 'empty.png', 'data:image/png;base64,'), /缺少文件内容/)
    assert.throws(() => trashDesignAsset(assetRoot, '../outside.png'), /路径不合法/)
    assert.deepEqual(listDesignAssets(assetRoot).map((asset) => asset.rel), [second.rel, first.rel])
    const removed = trashDesignAsset(assetRoot, first.rel)
    assert.equal(removed.rel, first.rel)
    assert.match(removed.trashed, /^\.trash\//)
    assert.deepEqual(listDesignAssets(assetRoot).map((asset) => asset.rel), [second.rel])
    const trashed = await readdir(join(assetRoot, '.trash'))
    assert.equal(trashed.length, 1)
  } finally {
    await rm(assetRoot, { recursive: true, force: true })
  }
}

// 源码编辑：只收设计目录里的文本文件，大小受限
{
  const sourceRoot = await mkdtemp(join(tmpdir(), 'wb-design-src-'))
  try {
    assert.equal(normalizeSourceRel('pages\\detail.html'), 'pages/detail.html')
    assert.equal(normalizeSourceRel('C:\\project\\a.html'), '')
    assert.equal(normalizeSourceRel('../a.html'), '')
    assert.equal(normalizeSourceRel('.cache/a.css'), '')
    assert.equal(normalizeSourceRel('a.exe'), '')
    const saved = saveDesignSource(sourceRoot, 'pages/detail.html', '<html>v1</html>')
    assert.equal(saved.rel, 'pages/detail.html')
    assert.ok(saved.version)
    const opened = readDesignSource(sourceRoot, 'pages/detail.html')
    assert.equal(opened.text, '<html>v1</html>')
    assert.equal(opened.version, saved.version)
    const next = saveDesignSource(sourceRoot, 'pages/detail.html', '<html>v2</html>', opened.version)
    assert.notEqual(next.version, opened.version)
    assert.equal(readDesignSource(sourceRoot, 'pages/detail.html').text, '<html>v2</html>')
    // 打开后文件被外部改过：旧 version 保存必须拒绝，不能静默覆盖。
    saveDesignSource(sourceRoot, 'pages/detail.html', '<html>external</html>')
    assert.throws(
      () => saveDesignSource(sourceRoot, 'pages/detail.html', '<html>stale</html>', next.version),
      /外部修改/,
    )
    // 文件被删掉也不能凭旧编辑器内容重新创建。
    await rm(join(sourceRoot, 'pages/detail.html'))
    assert.throws(
      () => saveDesignSource(sourceRoot, 'pages/detail.html', '<html>deleted</html>', next.version),
      /已被删除/,
    )
    assert.throws(() => readDesignSource(sourceRoot, 'missing.html'), /ENOENT/)
    assert.throws(() => saveDesignSource(sourceRoot, 'big.html', 'x'.repeat(512 * 1024 + 1)), /512KB/)
  } finally {
    await rm(sourceRoot, { recursive: true, force: true })
  }
}

// 手机预览补 viewport，不覆盖设计稿自己写的
assert.equal(injectViewport('<html><head><title>a</title></head></html>').includes('width=device-width'), true)
const ownViewport = '<html><head><meta name="viewport" content="width=390"></head></html>'
assert.equal(injectViewport(ownViewport), ownViewport)
assert.equal(injectViewport('<html><body>x</body></html>').startsWith('<meta name="viewport"'), true)

// 局域网地址挑选：私有网段优先，虚拟网卡靠后，回环不参与
assert.equal(lanAddress({}), '')
assert.equal(lanAddress({ Wi: [{ family: 4, internal: true, address: '127.0.0.1' }] }), '')
assert.equal(
  lanAddress({
    Wi: [{ family: 'IPv4', internal: false, address: '203.0.113.9' }],
    Eth: [{ family: 'IPv4', internal: false, address: '192.168.1.7' }],
  }),
  '192.168.1.7',
)
assert.equal(lanAddress({ Docker: [{ family: 'IPv4', internal: false, address: '172.17.0.1' }] }), '172.17.0.1')

// 二维码：版本随内容增长，path 从 M 开始
{
  const matrix = qrMatrix('http://192.168.1.7:8080/a.html?k=abcdefghijklmnop')
  assert.equal(matrix.length % 4, 1)
  assert.equal(matrix.every((row) => row.length === matrix.length), true)
  assert.equal(qrPath(matrix).startsWith('M'), true)
}

// 手机预览：Host 校验、口令换 Cookie、必须带 Cookie、没有 picker 但有 viewport
{
  const shareRoot = await mkdtemp(join(tmpdir(), 'wb-design-share-'))
  await writeFile(join(shareRoot, 'phone.html'), '<html><body>手机预览</body></html>')
  if (!lanAddress()) {
    console.log('share test skipped: no lan address')
  } else {
    let reason = ''
    const share = new DesignShare({ root: shareRoot, file: 'phone.html', onClose: (value) => { reason = value } })
    try {
      const status = await share.open()
      assert.equal(status.on, true)
      assert.equal(status.file, 'phone.html')
      assert.match(status.url, /^http:\/\/[\d.]+:\d+\/phone\.html\?k=[A-Za-z0-9_-]+$/)

      const badHost = await shareGet(share, '/phone.html?k=' + share.token, { host: '127.0.0.1:' + share.port })
      assert.equal(badHost.status, 403)
      assert.equal((await shareGet(share, '/phone.html')).status, 403)
      assert.equal((await shareGet(share, '/phone.html?k=wrong')).status, 403)

      const redirect = await shareGet(share, '/phone.html?k=' + share.token)
      assert.equal(redirect.status, 302)
      assert.equal(redirect.headers.location, '/phone.html')
      assert.match(String(redirect.headers['set-cookie']), /HttpOnly/)

      const cookie = String(redirect.headers['set-cookie']).split(';')[0]
      const page = await shareGet(share, '/phone.html', { cookie })
      assert.equal(page.status, 200)
      assert.equal(page.body.includes('width=device-width'), true)
      assert.equal(page.body.includes('picker.js'), false)

      const traversal = await shareGet(share, '/..%2Fpackage.json', { cookie })
      assert.equal([403, 404].includes(traversal.status), true)

      share.updateFile('index.html')
      assert.equal(share.status().file, 'index.html')
    } finally {
      share.close('manual')
      await rm(shareRoot, { recursive: true, force: true })
    }
    assert.equal(share.status().on, false)
    assert.equal(reason, 'manual')
  }
}

console.log('design tests passed')
