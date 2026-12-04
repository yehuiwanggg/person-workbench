// 目录树与端口探测：两个都在真实项目里暴露过“看起来没重新加载”的问题。
//   · readTree 的 400 节点预算曾被前面的子目录吃光，后面的顶层目录整块消失；
//   · portHint 读不到 `port: Number(env.VITE_APP_PORT)`，一直回退 5173，
//     用户改了 .env 端口仍提示端口被占用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  collectProjects,
  FILE_PREVIEW_BYTES,
  findFiles,
  portHint,
  publishHints,
  readTree,
  choosePackageManager,
  resolvePackageManager,
} from '../index.js'

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tree-port-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('顶层目录不被子目录预算挤掉，超过 40 条时给 more', async (t) => {
  const root = await tempDir(t)
  for (let index = 0; index < 45; index += 1) {
    const name = `app-${String(index).padStart(2, '0')}`
    await mkdir(join(root, name))
    for (let child = 0; child < 12; child += 1) {
      await writeFile(join(root, name, `file-${child}.ts`), '')
    }
  }
  const tree = await readTree(root, 3)
  assert.equal(tree.entries.length, 40)
  assert.equal(tree.entries[0].name, 'app-00')
  assert.equal(tree.entries[39].name, 'app-39')
  assert.equal(tree.entries[39].more, true)
  // 预算按顶层目录均分：后面的目录也要能展开，不能只有前几个有 children。
  assert.ok(tree.entries[0].children.length > 0)
  assert.ok(tree.entries[39].children.length > 0)
})

test('同一目录先列全兄弟再展开子目录，文件不被大目录挤掉', async (t) => {
  const root = await tempDir(t)
  // 顶层目录足够多，让 dy 分到的子预算不足以同时展开两个大目录；
  // 旧实现会先展开 ai-company/docs 再列 dy 的文件，后面的兄弟整块消失。
  for (let index = 0; index < 21; index += 1) await mkdir(join(root, `top-${index}`))
  const dy = join(root, 'dy')
  await mkdir(dy)
  for (const name of ['ai-company', 'docs', 'scripts']) {
    await mkdir(join(dy, name))
    for (let index = 0; index < 12; index += 1) {
      await writeFile(join(dy, name, `f-${index}.md`), '')
    }
  }
  for (const name of ['测试.txt', '文档', 'README.md']) await writeFile(join(dy, name), '')
  const tree = await readTree(root, 3)
  const dyNode = tree.entries.find((entry) => entry.name === 'dy')
  assert.ok(dyNode, 'dy 必须出现在顶层')
  assert.deepEqual(
    dyNode.children.map((entry) => entry.name).sort(),
    ['README.md', 'ai-company', 'docs', 'scripts', '测试.txt', '文档'].sort(),
  )
})

test('深度边界目录不带空 children，展开时可以继续补读', async (t) => {
  const root = await tempDir(t)
  await mkdir(join(root, 'a', 'b', 'c'), { recursive: true })
  await writeFile(join(root, 'a', 'b', 'c', 'deep.txt'), '')
  const tree = await readTree(root, 3)
  const a = tree.entries.find((entry) => entry.name === 'a')
  const b = a.children.find((entry) => entry.name === 'b')
  const c = b.children.find((entry) => entry.name === 'c')
  // 旧实现给深度边界的目录塞了 children: []，前端会以为已经加载完，
  // 点击展开没有任何反应；必须留成 undefined，交给按需加载。
  assert.equal(c.children, undefined)
  const next = await readTree(c.path, 1)
  assert.deepEqual(next.entries.map((entry) => entry.name), ['deep.txt'])
})

test('目录树显示产物目录（target/dist），但搜索仍跳过它们', async (t) => {
  const root = await tempDir(t)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src', 'main.java'), '')
  // 打完包的 jar：用户要在树里看到，而不是只剩一个“构建成功”的日志。
  await mkdir(join(root, 'target'), { recursive: true })
  await writeFile(join(root, 'target', 'app-1.0.0.jar'), '')
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), '')

  const tree = await readTree(root, 2)
  const names = tree.entries.map((entry) => entry.name)
  assert.ok(names.includes('target'), `目录树应包含 target，实际 ${names.join(',')}`)
  assert.ok(!names.includes('node_modules'), '依赖目录仍然不显示')
  const targetNode = tree.entries.find((entry) => entry.name === 'target')
  assert.ok(targetNode.children.some((entry) => entry.name.endsWith('.jar')), '展开 target 应能读到 jar')

  // 搜索是找源码的：产物目录里翻出来的文件只会挤掉真正想找的源码。
  const found = await findFiles(root, 'jar')
  assert.equal(found.items.length, 0, '文件名搜索不应进入 target')
})

test('端口支持 .env 表达式，不再回退默认 5173', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, '.env.development'), 'VITE_APP_PORT = 5188\n')
  await writeFile(join(root, 'vite.config.ts'), `export default { server: { port: Number(env.VITE_APP_PORT) } }\n`)
  assert.equal(await portHint(root, 'vite'), 5188)
})

test('端口优先取 server 块，不被 preview.port 抢走', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'vite.config.ts'), `export default { preview: { port: 4173 }, server: { port: 9300 } }\n`)
  assert.equal(await portHint(root, 'vite'), 9300)
})

test('端口表达式解析不到时返回 0，避免误报端口被占用', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'vite.config.ts'), `export default { server: { port: Number(env.MISSING_PORT) } }\n`)
  assert.equal(await portHint(root, 'vite'), 0)
})

test('没有配置文件时读 npm 脚本里的 --port', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'vite --port 9400' } }))
  assert.equal(await portHint(root, 'vite'), 9400)
})

test('uni-app 的 manifest.json devServer.port', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'manifest.json'), JSON.stringify({ h5: { devServer: { port: 9500 } } }))
  assert.equal(await portHint(root, 'vite'), 9500)
})

test('HBuilderX 工程被识别，但标成不可自动运行', async (t) => {
  const root = await tempDir(t)
  const app = join(root, 'water_app')
  await mkdir(app)
  // HBuilderX 直接管理的 uni-app：有工程文件，但没有 @dcloudio 依赖和 dev:h5。
  await writeFile(join(app, 'manifest.json'), '{}')
  await writeFile(join(app, 'pages.json'), '{}')
  await writeFile(join(app, 'App.vue'), '<template><view /></template>')
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({ name: 'water_app', scripts: { test: 'exit 1' } }),
  )
  const projects = await collectProjects(root, 2)
  const found = projects.find((item) => item.name === 'water_app')
  assert.ok(found, 'water_app 必须出现在项目列表里')
  assert.equal(found.runnable, false)
  assert.equal(found.hbuilderx, true)
  assert.equal(found.framework, 'hbuilderx')
  assert.equal(found.kind, 'app')
})

test('包管理器先看 packageManager，再看最新锁文件', () => {
  assert.equal(
    choosePackageManager({ packageManager: 'pnpm@9.1.0' }, [{ name: 'npm', mtimeMs: 20 }]),
    'pnpm',
  )
  assert.equal(
    choosePackageManager({}, [
      { name: 'pnpm', mtimeMs: 10 },
      { name: 'npm', mtimeMs: 20 },
    ]),
    'npm',
  )
  assert.equal(choosePackageManager({}, []), 'npm')
})

test('声明的包管理器不可执行时回退 npm', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@9.1.0' }))
  const fallback = await resolvePackageManager(root, { packageManager: 'pnpm@9.1.0' }, async () => false)
  assert.deepEqual(fallback, { manager: 'npm', requested: 'pnpm', fallback: true })
  const usable = await resolvePackageManager(root, { packageManager: 'pnpm@9.1.0' }, async () => true)
  assert.deepEqual(usable, { manager: 'pnpm', requested: 'pnpm', fallback: false })
})

test('微信小程序被识别为不可预览，构建命令取 build:mp-weixin', async (t) => {
  const root = await tempDir(t)
  const app = join(root, 'water_app')
  await mkdir(app)
  // manifest.json 允许注释：真实 HBuilderX 工程就带 /* */，不能因此漏识别。
  await writeFile(join(app, 'manifest.json'), '{ /* 小程序 */ "mp-weixin": { "appid": "wx-test" } }')
  await writeFile(join(app, 'pages.json'), '{}')
  await writeFile(join(app, 'App.vue'), '<template><view /></template>')
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({ name: 'water_app', scripts: { test: 'exit 1', 'build:mp-weixin': 'echo build' } }),
  )
  const projects = await collectProjects(root, 2)
  const found = projects.find((item) => item.name === 'water_app')
  assert.ok(found)
  assert.equal(found.miniprogram, true)
  assert.equal(found.kind, 'miniprogram')
  assert.equal(found.framework, 'mp-weixin')
  assert.equal(found.runnable, false)
  assert.equal(found.port, 0)
  assert.equal(found.buildCommand, 'npm run build:mp-weixin')
})

test('发布提示只按真实文件给值，预览上限是 512KB', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'Jenkinsfile'), 'pipeline {}')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ scripts: { 'build:app': 'uni build -p app' } }),
  )
  const hints = await publishHints(root)
  // 没有 Dockerfile 就不该凭猜测给部署命令；Jenkins 任务名取目录名。
  assert.equal(hints.jenkinsJob, basename(root))
  assert.equal(hints.deployCommand, '')
  assert.equal(hints.hbuilderCommand, 'npm run build:app')
  assert.equal(FILE_PREVIEW_BYTES, 512 * 1024)
})