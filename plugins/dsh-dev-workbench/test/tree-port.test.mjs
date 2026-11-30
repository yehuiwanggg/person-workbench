// 目录树与端口探测：两个都在真实项目里暴露过“看起来没重新加载”的问题。
//   · readTree 的 400 节点预算曾被前面的子目录吃光，后面的顶层目录整块消失；
//   · portHint 读不到 `port: Number(env.VITE_APP_PORT)`，一直回退 5173，
//     用户改了 .env 端口仍提示端口被占用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { portHint, readTree } from '../index.js'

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