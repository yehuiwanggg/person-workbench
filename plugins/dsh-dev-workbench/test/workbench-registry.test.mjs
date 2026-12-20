import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  readDesignLink,
  resolveDesignRoot,
  resolveVideoRoot,
  resolveWorkbenchContext,
  sessionContextLines,
} from '../lib/workbench/registry.js'
import { designScreensFor, capabilitySectionText } from '../lib/workbench/prompt.js'

async function temp(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('按真实会话 cwd 解析工作台与项目，不借用最近开发项目', () => {
  const registry = {
    dev: [{ root: 'D:\\proj\\mall', name: '商城' }],
    design: [
      { root: 'D:\\Designs\\Hotel', name: '酒店原型', linkedDevRoot: null },
      { root: 'D:\\proj\\mall\\design', name: '商城设计', linkedDevRoot: 'D:\\proj\\mall' },
    ],
    video: [{ root: 'D:\\Videos\\launch', name: '发布短片', workspaceRoot: 'D:\\Videos' }],
    videoWorkspaces: ['D:\\Videos'],
  }
  const hotel = resolveWorkbenchContext('D:\\Designs\\Hotel', registry)
  assert.equal(hotel.workbench, 'design')
  assert.equal(hotel.projectRoot, 'D:\\Designs\\Hotel')
  assert.equal(hotel.linkedDevRoot, null)
  const linked = resolveWorkbenchContext('D:\\proj\\mall\\design', registry)
  assert.equal(linked.linkedDevRoot, 'D:\\proj\\mall')
  assert.equal(resolveWorkbenchContext('D:\\proj\\mall\\frontend', registry).workbench, 'dev')
  assert.equal(resolveWorkbenchContext('D:\\proj\\mall\\frontend', registry).projectRoot, 'D:\\proj\\mall')
  const video = resolveWorkbenchContext('D:\\Videos\\launch', registry)
  assert.equal(video.workbench, 'video')
  assert.equal(video.workspaceRoot, 'D:\\Videos')
  // 独立设计在开发打开商城时仍归设计，不归开发。
  const text = sessionContextLines('D:\\Designs\\Hotel', registry).join('\n')
  assert.match(text, /当前设计项目：酒店原型/)
  assert.match(text, /关联开发项目：无（独立设计）/)
})

test('design_open 对已登记设计根不再追加 design，开发项目仍取 design/ 子目录', () => {
  const registry = { design: [{ root: 'D:\\Designs\\Hotel', name: '酒店原型' }] }
  assert.equal(resolveDesignRoot('', 'D:\\Designs\\Hotel', registry), 'D:\\Designs\\Hotel')
  assert.equal(resolveDesignRoot('', 'D:\\proj\\mall', registry), join('D:\\proj\\mall', 'design'))
  assert.equal(resolveDesignRoot('D:\\proj\\mall', 'C:\\', registry), join('D:\\proj\\mall', 'design'))
  assert.equal(resolveDesignRoot('D:\\Designs\\Hotel\\index.html', 'C:\\', registry), 'D:\\Designs\\Hotel')
})

test('video_open / video_status 对独立视频项目和已登记工作区不再追加 video', async (t) => {
  const home = await temp(t, 'pw-reg-video-')
  const project = join(home, 'videos', 'projects', 'launch')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'project.json'), JSON.stringify({ name: '发布短片' }))
  const registry = {
    video: [{ root: project, name: '发布短片', workspaceRoot: join(home, 'videos') }],
    videoWorkspaces: [join(home, 'videos')],
  }
  assert.equal(resolveVideoRoot('', project, registry), project)
  assert.equal(resolveVideoRoot(project, 'C:\\', registry), project)
  assert.equal(resolveVideoRoot(join(home, 'videos'), 'C:\\', registry), join(home, 'videos'))
  assert.equal(resolveVideoRoot('', join(home, 'videos'), registry), join(home, 'videos'))
  // 未登记但目录里直接有 project.json，也识别为独立项目。
  assert.equal(resolveVideoRoot(project, 'C:\\', null), project)
  // 兼容旧开发项目根。
  assert.equal(resolveVideoRoot('', 'D:\\proj\\mall', null), join('D:\\proj\\mall', 'video'))
})

test('设计项目 AGENTS.md 的关联区块可读写并保留用户内容', async (t) => {
  const home = await temp(t, 'pw-reg-link-')
  await writeFile(join(home, 'AGENTS.md'), '# 用户自己的规则\n\n保留这段。\n')
  assert.equal(readDesignLink(home), null)
  await writeFile(join(home, 'AGENTS.md'), '# 用户自己的规则\n\n<!-- person-workbench:design-link:start -->\n## Person Workbench 设计关联\ndefault-dev: D:\\proj\\mall\ndev-name: 商城\ndesign-name: 酒店原型\n<!-- person-workbench:design-link:end -->\n')
  const link = readDesignLink(home)
  assert.equal(link.devRoot, 'D:\\proj\\mall')
  assert.equal(link.name, '商城')
  const context = resolveWorkbenchContext(home, { design: [{ root: home, name: '酒店原型' }] })
  assert.equal(context.linkedDevRoot, 'D:\\proj\\mall')
})

test('设计稿清单从独立设计目录读取，提示词包含当前工作对象', async (t) => {
  const home = await temp(t, 'pw-reg-design-')
  await writeFile(join(home, '01-home.html'), '<h1>Home</h1>')
  const registry = { design: [{ root: home, name: '独立海报' }] }
  assert.deepEqual(designScreensFor(home, Date.now(), registry), ['01-home.html'])
  const text = capabilitySectionText(designScreensFor(home, Date.now(), registry), sessionContextLines(home, registry))
  assert.match(text, /独立管理设计项目/)
  assert.match(text, /当前设计项目：独立海报/)
})
