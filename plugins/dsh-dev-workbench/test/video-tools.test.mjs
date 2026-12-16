import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isVideoWorkspaceDir, readVideoState, videoRootFrom, videoSummaryText } from '../lib/video/project.js'
import { registerVideoTools } from '../lib/video/tool.js'
import { handleVideoRoute } from '../lib/routes/video.js'

async function workspace(t) {
  const home = await mkdtemp(join(tmpdir(), 'pw-video-tools-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

function fakeCtx(cwd) {
  const registered = []
  return {
    registered,
    tools: { register: (definition) => { registered.push(definition); return () => {} } },
    get: (name) => (name === 'workingDirectory'
      ? { ensure: async () => cwd, get: () => cwd }
      : undefined),
  }
}

test('videoRootFrom 把项目根/视频目录/文件都收敛到 <项目>/video', () => {
  assert.equal(videoRootFrom('D:\\proj\\demo', 'C:\\'), join('D:\\proj\\demo', 'video'))
  assert.equal(videoRootFrom('D:\\proj\\demo\\video', 'C:\\'), 'D:\\proj\\demo\\video')
  assert.equal(videoRootFrom('D:\\proj\\demo\\video\\project.json', 'C:\\'), 'D:\\proj\\demo\\video')
  assert.equal(videoRootFrom('', 'D:\\proj\\demo'), join('D:\\proj\\demo', 'video'))
})

test('多项目下会话 cwd 就是片子目录，不再往下拼 video', () => {
  const project = 'D:\\proj\\demo\\video\\projects\\促销版'
  assert.equal(isVideoWorkspaceDir(project), true)
  assert.equal(isVideoWorkspaceDir('D:\\proj\\demo\\video'), true)
  assert.equal(isVideoWorkspaceDir('D:\\proj\\demo'), false)
  assert.equal(videoRootFrom(project, 'C:\\'), project)
  assert.equal(videoRootFrom('', project), project)
  assert.equal(videoRootFrom('D:\\proj\\demo\\video\\projects\\促销版\\project.json', 'C:\\'), project)
})

test('没有项目文件时给出可操作的提示', async (t) => {
  const home = await workspace(t)
  const root = join(home, 'video')
  const state = readVideoState(root)
  assert.equal(state.exists, false)
  assert.match(videoSummaryText(state), /还没有内容/)
})

test('摘要包含项目参数、分镜状态、任务和导出', async (t) => {
  const home = await workspace(t)
  const root = join(home, 'video')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'project.json'), JSON.stringify({
    name: '演示片', aspect: '9:16', resolution: '720x1280', targetDuration: 30, workflowName: '故事短片', exportFile: 'demo.mp4',
  }))
  await writeFile(join(root, 'storyboard.json'), JSON.stringify({
    version: 1,
    shots: [
      { index: 1, status: 'done', durationSec: 4, voiceFile: '01.wav', subtitle: '开场' },
      { index: 2, status: 'error', durationSec: 3, subtitle: '' },
      { index: 3, status: 'idle', durationSec: 5, narration: '结尾' },
    ],
  }))
  await writeFile(join(root, 'tasks.json'), JSON.stringify({
    version: 1,
    tasks: [
      { status: 'running', provider: 'mock' },
      { status: 'queued', provider: 'mock' },
      { status: 'error', error: 'Provider 未配置', provider: 'wanxiang' },
    ],
  }))
  // 成片真实存在时才应该显示「最近导出」，这里补一个占位文件。
  await mkdir(join(root, 'exports'), { recursive: true })
  await writeFile(join(root, 'exports', 'demo.mp4'), 'x')
  const text = videoSummaryText(readVideoState(root))
  assert.match(text, /项目「演示片」· 9:16 720x1280 · 目标 30s/)
  assert.match(text, /分镜：3 镜（已完成 1 · 失败 1 · 待生成 1）/)
  assert.match(text, /分镜总时长：12\.0s/)
  assert.match(text, /配音 1 镜 · 字幕文案 2 镜/)
  assert.match(text, /任务：1 个生成中、1 个排队/)
  assert.match(text, /失败任务：1 个（例如：Provider 未配置）/)
  assert.match(text, /最近导出：demo\.mp4/)
})

test('损坏的 JSON 不会让工具崩，按空状态处理', async (t) => {
  const home = await workspace(t)
  const root = join(home, 'video')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'project.json'), '{ not json')
  const state = readVideoState(root)
  assert.equal(state.project, null)
  assert.match(videoSummaryText(state), /还没有内容/)
})

test('导出文件被删掉时，摘要说明它已经不在了', async (t) => {
  const home = await workspace(t)
  const root = join(home, 'video')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'project.json'), JSON.stringify({
    name: '演示', targetDuration: 10, exportFile: 'gone.mp4',
  }))
  const missing = videoSummaryText(readVideoState(root))
  assert.match(missing, /上次导出的 gone\.mp4 已经不在导出目录/)

  await mkdir(join(root, 'exports'), { recursive: true })
  await writeFile(join(root, 'exports', 'gone.mp4'), 'x')
  const present = videoSummaryText(readVideoState(root))
  assert.match(present, /最近导出：gone\.mp4/)
  assert.doesNotMatch(present, /已经不在/)
})

test('导出后分镜又改过时给出提醒', async (t) => {
  const home = await workspace(t)
  const root = join(home, 'video')
  await mkdir(join(root, 'exports'), { recursive: true })
  await writeFile(join(root, 'exports', 'demo.mp4'), 'x')
  await writeFile(join(root, 'project.json'), JSON.stringify({
    name: '演示', exportFile: 'demo.mp4', exportedAt: 1_000,
  }))
  const fresh = { version: 1, shots: [{ index: 1, status: 'done', durationSec: 4, updatedAt: 900 }] }
  const dirty = { version: 1, shots: [{ index: 1, status: 'done', durationSec: 4, updatedAt: 2_000 }] }

  await writeFile(join(root, 'storyboard.json'), JSON.stringify(fresh))
  assert.doesNotMatch(videoSummaryText(readVideoState(root)), /不是最新内容/)

  await writeFile(join(root, 'storyboard.json'), JSON.stringify(dirty))
  assert.match(videoSummaryText(readVideoState(root)), /注意：导出之后分镜又改过/)
})

test('video_status 读磁盘并返回摘要，video_open 广播 type=video', async (t) => {
  const home = await workspace(t)
  const projectRoot = join(home, 'demo')
  const videoRoot = join(projectRoot, 'video')
  await mkdir(videoRoot, { recursive: true })
  await writeFile(join(videoRoot, 'storyboard.json'), JSON.stringify({
    version: 1,
    shots: [{ index: 1, status: 'done', durationSec: 4 }],
  }))
  const ctx = fakeCtx(projectRoot)
  const signals = []
  const dispose = registerVideoTools(ctx, { broadcast: (signal) => signals.push(signal) })
  assert.equal(ctx.registered.length, 2)
  const status = ctx.registered.find((item) => item.name === 'video_status')
  const open = ctx.registered.find((item) => item.name === 'video_open')
  assert.ok(status && open)

  // 会话 cwd 由宿主注入到 exec.agent.session，工具靠它定位项目。
  const exec = { agent: { session: { cwd: projectRoot } } }
  const statusResult = await status.execute({}, exec)
  assert.equal(statusResult.root, videoRoot)
  assert.match(statusResult.text, /分镜：1 镜（已完成 1）/)

  const openResult = await open.execute({}, exec)
  assert.equal(openResult.root, videoRoot)
  assert.equal(signals.length, 1)
  assert.equal(signals[0].type, 'video')
  assert.equal(signals[0].action, 'open')
  assert.equal(signals[0].root, videoRoot)

  dispose()
})

test('没有 tools 服务时注册函数是空操作', () => {
  const dispose = registerVideoTools({ get: () => undefined }, { broadcast: () => {} })
  assert.equal(typeof dispose, 'function')
  dispose()
})

/** 极简 res 替身：记录状态码和 JSON 响应体。 */
function fakeRes() {
  const state = { status: 0, body: null }
  return {
    state,
    writeHead(code) { state.status = code },
    end(text) { state.body = text ? JSON.parse(text) : null },
  }
}

test('/video/status 返回摘要，/video/open 广播信号', async (t) => {
  const home = await workspace(t)
  const videoRoot = join(home, 'video')
  await mkdir(videoRoot, { recursive: true })
  await writeFile(join(videoRoot, 'project.json'), JSON.stringify({ name: '演示', targetDuration: 12 }))
  const signals = []
  const wb = { broadcast: (signal) => signals.push(signal) }

  const statusRes = fakeRes()
  const handled = await handleVideoRoute({ route: '/video/status', body: { root: videoRoot }, res: statusRes, wb })
  assert.equal(handled, true)
  assert.equal(statusRes.state.status, 200)
  assert.match(statusRes.state.body.text, /项目「演示」/)

  const openRes = fakeRes()
  await handleVideoRoute({ route: '/video/open', body: { root: videoRoot }, res: openRes, wb })
  assert.equal(openRes.state.body.ok, true)
  assert.equal(signals.length, 1)
  assert.equal(signals[0].type, 'video')
  assert.equal(signals[0].reason, 'manual')

  // 非 /video/ 前缀不归它管，避免抢其它路由。
  assert.equal(await handleVideoRoute({ route: '/design/open', body: {}, res: fakeRes(), wb }), false)
})
