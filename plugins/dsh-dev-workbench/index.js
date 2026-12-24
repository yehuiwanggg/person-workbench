import { serverMethods } from './lib/workbench/server.js'
import { serviceMethods } from './lib/workbench/services.js'
import { eventsMethods } from './lib/workbench/events.js'
import { buildMethods } from './lib/workbench/build.js'
import { designMethods } from './lib/workbench/design.js'
import { codeFlowMethods } from './lib/workbench/editflow.js'
import { registerDesignTool } from './lib/design/tool.js'
import { registerVideoTools } from './lib/video/tool.js'
import { sessionContextLines } from './lib/workbench/registry.js'
import { registerRunTool } from './lib/workbench/tool-run.js'
import { registerPreviewTool } from './lib/workbench/tool-preview.js'
import {
  WORKBENCH_SECTION_NAME,
  WORKBENCH_SECTION_ORDER,
  capabilitySectionText,
  designScreensFor,
  skillProvider,
} from './lib/workbench/prompt.js'
/**
 * dsh-dev-workbench — 宿主半边。
 *
 * 职责（全部落在「开发模式」这一件事上）：
 *   1. 持久化模式（正常 / 开发）与项目注册表；
 *   2. 托管每个项目的本地开发服务（启动 / 停止 / 日志 / 端口识别）；
 *   3. 采集 AI 的活动流：思考、工具调用、文件改动、子 agent 编排、工作台进程；
 *   4. 本地项目构建、Maven 生命周期和 Git 操作；
 *   5. 把进度推到微信机器人（企业微信群机器人 webhook）。
 *
 * 安全与边界：
 *   · 只读写自己目录下的 state.json（不碰会话数据、不碰别人的插件配置）；
 *   · 子进程一律走宿主 `subprocess` 服务，插件卸载时由它统一回收，不留孤儿；
 *   · HTTP 路由自带请求策略：只接受 JSON、限制体积、禁止缓存（webServer 不代劳）；
 */
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { baseName, mapLimit, samePath, str } from './lib/shared.js'
import { choosePackageManager, collectProjects, detectAt, detectWorkspace, portHint, resolvePackageManager } from './lib/detect.js'
import { FILE_PREVIEW_BYTES, findFiles, readTree } from './lib/tree.js'
import { handleRequest } from './lib/router.js'
import { SessionListCache } from './lib/session-list-cache.js'

export {
  choosePackageManager,
  collectProjects,
  detectAt,
  detectWorkspace,
  FILE_PREVIEW_BYTES,
  findFiles,
  portHint,
  readTree,
  resolvePackageManager,
}

import { probeAnyHost, stateFile, sanitizeEnv, blankState, listArtifactSnapshots, normalizeProject, normalizeState, userMessageText, eventText, cleanSummary, listDirectories, listRoots, crumbsOf, PREFIX, JOB_RING, MODES } from './lib/workbench/common.js'
export class Workbench {
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config && typeof config === 'object' ? config : {}
    // 运行提示默认开启；配置里显式写 launchHint:false 才关闭，避免默认行为被静默改掉。
    this.launchHintEnabled = this.config.launchHint !== false
    /**
     * 会话事件类型计数。宿主的 session/event 是唯一能看到“AI 在干什么”的口子，
     * 但事件类型会随版本变化（比如 workspace/changes 在某些版本里不存在）。
     * 留一份计数，出问题时 GET /diag 看看到底收到哪些类型，不用猜。
     */
    this.eventTypes = new Map()
    /** 诊断：每个宿主事件名的监听是否注册成功（注册失败会被吞掉，出问题时只能靠它看出来）。 */
    this.hostListen = { ok: 0, failed: [], error: '' }
    this.saveQueue = Promise.resolve()
    this.detections = new Map()
    this.file = stateFile()
    this.state = blankState()
    /** 运行中的开发服务：id → 运行时条目（不落盘，进程死了就该忘掉）。 */
    this.servers = new Map()
    /** 活动环形缓冲，最新的在尾部。 */
    this.activity = []
    this.activitySeq = 0
    /** 代码编辑流：每次写/改文件一条，最新的在尾部，供面板实时展示。 */
    this.codeFlow = []
    /** 本机构建记录（最近 JOB_RING 条）。 */
    this.jobs = []
    /** 正在构建的项目路径。构建/Maven 生命周期必须同项目串行，避免两个进程同时改 target。 */
    this.buildLocks = new Set()
    /**
     * 最近有动静的会话 id。客户端拿不到 sessionId 时（视图槽不保证透传），
     * /transcript 用它兜底——总比空着好，而且“最近在动的那个”就是用户正在看的会话。
     */
    this.activeSessionId = ''
    // 会话 id → 它最初的工作区根。选中子目录只改会话 cwd，
    // 面板的树仍然从这个根开始画，否则一选中就再也回不到上一级。
    this.sessionRoots = new Map()
    /** 最近一次真正解析出来的工作区根：空白会话没有目录时用它，别去猜某个历史选中的子目录。 */
    this.lastRoot = ''
    /** 最近几次「改动快照」，只为了让 /diff 找回 summary.files 的索引。 */
    this.changeSets = new Map()
    /** 设计目录 → 独立静态预览服务器；随宿主进程存在，重启后按 root 重建。 */
    this.designServers = new Map()
    /** 设计目录 → 正在进行中的 open()；并发打开同一目录时复用，避免起两个服务。 */
    this.designServerPending = new Map()
    /** 设计目录 → 内存版本快照（最多 40 版）。 */
    this.designVersions = new Map()
    /** 关键词兜底的节流表：sessionId → 上次自动切设计 tab 的时间。 */
    this.designSignals = new Map()
    /** 设计目录 → 局域网手机分享入口（只在用户点「手机」时开）。 */
    this.designShares = new Map()
    /** SSE 连接集合。 */
    this.streams = new Set()
    this.keepalive = null
    /**
     * 主进程推来的记忆快照：项目快照按 root 路径键 → {root, items, at}；全局快照单独存放。
     * 插件本身不读用户数据；没有快照就不注入，避免把非工作台项目也塞记忆。
     */
    this.memoryContexts = new Map()
    /** 全局记忆快照：所有工作台会话共享，不按项目根匹配。 */
    this.globalMemoryContext = null
    /** sessionId → 已注入记忆 id/文本；同一会话后续轮只补增量，避免规则每轮重复。 */
    this.memoryInjectionStates = new Map()
    /** 最近注入 trace；只给诊断接口用，不落盘。 */
    this.memoryInjectionTraces = []
    /** 已注入「运行提示」的项目根：root → 注入时间；每个项目根只提示一次，避免每轮重复。 */
    this.launchHintedRoots = new Map()
    /**
     * sessionId → 从开发记录节点开启会话时预置的续接上下文。
     * 只在首轮注入一次；按会话 id 存，会话结束或超过 30 分钟自然失效。
     */
    this.recordContexts = new Map()
    this.disposers = []
    this.logTimers = new Map()
    this.watchdog = null
    this.disposed = false
  }

  async init() {
    await this.load()
    this.subscribeHostEvents()
    this.startWatchdog()
  }

  /**
   * 每 8 秒检查一次「标记为运行中」的服务是否还真的在听端口。
   *
   * 为什么需要它：进程可能不是我们启动的那个句柄死的（cmd 退出后 java/node 还在跑，
   * 或者反过来孙进程被系统/用户其它手段杀掉），这种情况下 done 不会给我们任何回调，
   * 面板会永远显示「运行中」而预览打不开。连续两次探不到才算死，避免一次抖动误判。
   */
  startWatchdog() {
    if (this.watchdog) return
    this.watchdog = setInterval(() => {
      void this.checkAlive()
    }, 8000)
    if (typeof this.watchdog.unref === 'function') this.watchdog.unref()
  }

  async checkAlive() {
    if (this.disposed) return
    for (const [id, entry] of this.servers) {
      if (entry.status !== 'running' || !entry.port) continue
      const alive = await probeAnyHost(entry.port)
      if (alive) {
        entry.missed = 0
        continue
      }
      entry.missed = (entry.missed || 0) + 1
      if (entry.missed < 2) continue
      entry.missed = 0
      entry.status = 'exited'
      entry.handle = null
      entry.exit = entry.exit || { at: Date.now(), code: null, signal: 'gone' }
      this.appendLog(id, '\n[workbench] 端口已不再监听，进程应该在外部退出了\n')
      this.broadcast({ type: 'server', server: this.serverState(id) })
    }
  }

  async load() {
    try {
      const raw = await readFile(this.file, 'utf8')
      this.state = normalizeState(JSON.parse(raw))
    } catch {
      // 首次运行或文件损坏：以空状态起步，下一次写入会覆盖掉坏文件。
      this.state = blankState()
    }
  }

  async save() {
    const data = JSON.stringify(this.state, null, 2)
    const write = this.saveQueue.then(async () => {
      await mkdir(dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      await writeFile(tmp, data, 'utf8')
      await rename(tmp, this.file)
    })
    this.saveQueue = write.catch(() => {})
    return write
  }

  // ------------------------------------------------------------ 项目与模式

  projects() {
    return this.state.projects
  }

  project(id) {
    return this.state.projects.find((item) => item.id === id)
  }

  async setMode(mode) {
    const next = MODES.has(mode) ? mode : 'normal'
    if (this.state.mode === next) return next
    this.state.mode = next
    await this.save()
    this.broadcast({ type: 'mode', mode: next })
    this.pushActivity({ kind: 'mode', title: next === 'dev' ? '进入开发模式' : '回到正常模式' })
    return next
  }

  /**
   * 解析一个工作项真正要执行的命令与端口：手填的覆盖值优先，留空就用探测值。
   * 探测顺手把结果带回去，界面上的「自动识别」区块和启动用的是同一份数据，
   * 避免出现「显示 vite 5173，启动却按用户手填的 0」这种自相矛盾。
   */
  async resolveProject(project) {
    const detected = await detectWorkspace(project.path).catch(() => null)
    return {
      devCommand: project.devCommand || (detected ? detected.devCommand : ''),
      port: project.port || (detected ? detected.port : 0),
      shell: project.shell || 'cmd',
      detected,
    }
  }

  /**
   * 打开一个文件夹当工作区。
   *
   * 选文件夹就够了：名字取文件夹名，启动命令/端口/git 全部现探测。
   * 重复选择同一个文件夹时复用已有条目（Windows 路径大小写不敏感），
   * 否则用户从目录树里点两次就会得到两个指向同一文件夹的工作项。
   */
  async addWorkspace(rawPath, overrides) {
    const target = str(rawPath).trim()
    if (!target) throw new Error('请选择一个文件夹')
    const info = await stat(target).catch(() => null)
    if (!info || !info.isDirectory()) throw new Error('不是文件夹，或者路径不存在')
    const existing = this.state.projects.find((item) => samePath(item.path, target))
    if (existing) {
      this.detections.delete(existing.path)
      this.state.activeProjectId = existing.id
      await this.save()
      this.broadcast({ type: 'state' })
      return existing
    }
    const project = normalizeProject({ ...(overrides && typeof overrides === 'object' ? overrides : {}), path: target })
    if (!project.name) project.name = baseName(target)
    this.state.projects.unshift(project)
    this.state.activeProjectId = project.id
    await this.save()
    this.broadcast({ type: 'state' })
    this.pushActivity({ kind: 'note', projectId: project.id, title: `打开工作区：${project.name}`, detail: target })
    return project
  }

  /** 只更新覆盖值：path 不允许改，改了就是另一个工作区。 */
  async updateWorkspace(id, patch) {
    const current = this.project(id)
    if (!current) throw new Error('工作区不存在')
    const source = patch && typeof patch === 'object' ? patch : {}
    const next = normalizeProject({ ...current, ...source, id: current.id, path: current.path, createdAt: current.createdAt })
    next.updatedAt = Date.now()
    const index = this.state.projects.findIndex((item) => item.id === id)
    this.detections.delete(current.path)
    this.state.projects[index] = next
    await this.save()
    this.broadcast({ type: 'state' })
    return next
  }

  async deleteProject(id) {
    const index = this.state.projects.findIndex((item) => item.id === id)
    if (index < 0) throw new Error('项目不存在')
    // 先停服务再删记录，避免留下一个再也管不到的进程。
    await this.stopServer(id)
    this.detections.delete(this.state.projects[index].path)
    this.state.projects.splice(index, 1)
    if (this.state.activeProjectId === id) {
      this.state.activeProjectId = this.state.projects[0] ? this.state.projects[0].id : null
    }
    await this.save()
    this.broadcast({ type: 'state' })
    return true
  }

  async setActiveProject(id) {
    this.state.activeProjectId = this.project(id) ? id : null
    await this.save()
    this.broadcast({ type: 'state' })
  }

  async setNotify(webhook, enabled) {
    this.state.notify = {
      webhook: typeof webhook === 'string' ? webhook.trim() : this.state.notify.webhook,
      enabled: enabled === undefined ? this.state.notify.enabled : Boolean(enabled),
    }
    await this.save()
    this.broadcast({ type: 'state' })
    return this.state.notify
  }

  // ------------------------------------------------------------ 开发服务

  async snapshot() {
    // 项目之间互不依赖，最多并发 4 个探测；串行时一个慢项目会拖住整个页面。
    const projects = await mapLimit(this.state.projects, 4, async (project) => {
      let cached = this.detections.get(project.path)
      if (!cached || Date.now() >= cached.expires) {
        cached = { expires: Infinity, result: detectWorkspace(project.path) }
        this.detections.set(project.path, cached)
        const finish = () => { cached.expires = Date.now() + 60_000 }
        cached.result.then(finish, finish)
      }
      const detected = await cached.result.catch((error) => ({
        path: project.path,
        error: error && error.message ? error.message : String(error),
        children: [],
      }))
      return { ...project, detected }
    })
    return {
      mode: this.state.mode,
      projects,
      activeProjectId: this.state.activeProjectId,
      notify: this.state.notify,
      servers: this.listServers(),
      jobs: this.jobs.slice(0, JOB_RING),
      activity: this.readActivity(0),
      activitySeq: this.activitySeq,
      // 让界面能如实说明「这些能力现在能不能用」，而不是给个点了没反应的按钮。
      capabilities: {
        subprocess: Boolean(this.ctx.get('subprocess')),
        workspaceChanges: Boolean(this.ctx.get('workspaceChanges')),
        platform: process.platform,
      },
    }
  }

  // ------------------------------------------------------------ 发布

  /**
   * 决定一条命令怎么起：第一个词是存在的可执行文件就直接 spawn，否则交给 shell。
   *
   * 直接 spawn 是为了避开 Windows 的引号地狱：`"C:\…\python.exe" -m uvicorn …`
   * 经 `cmd /c` 会被当成一整个程序名；而 npm/pnpm/yarn 是 .cmd，必须过 shell。
   */
  dispose() {
    if (this.disposed) return
    this.disposed = true
    for (const stop of this.disposers) {
      try {
        stop()
      } catch {
        /* ignore */
      }
    }
    this.disposers.length = 0
    for (const timer of this.logTimers.values()) clearTimeout(timer)
    this.logTimers.clear()
    if (this.keepalive) {
      clearInterval(this.keepalive)
      this.keepalive = null
    }
    if (this.watchdog) {
      clearInterval(this.watchdog)
      this.watchdog = null
    }
    for (const res of this.streams) {
      try {
        res.end()
      } catch {
        /* ignore */
      }
    }
    this.streams.clear()
    this.closeDesignServers()
    this.closeDesignShares()
    void this.stopAll()
  }
}

// ---------------------------------------------------------------- 纯函数

export { memoryTranscript, parseMemoryCandidates, parseMemorySemanticTerms, redactMemorySecrets, selectMemoryContext, formatMemoryContext, formatMemoryContextWithUsed, memoryPathInside } from './lib/memory-api.js'
export { capabilitySectionText, designScreensFor, skillProvider } from './lib/workbench/prompt.js'

// ---------------------------------------------------------------- 插件入口

// 方法按域拆到 lib/workbench/*.js，用 mixin 装回原型：拆的是文件，不是对象模型。
Object.assign(Workbench.prototype, serverMethods, serviceMethods, eventsMethods, buildMethods, designMethods, codeFlowMethods)

export const name = 'dsh-dev-workbench'

export function apply(ctx, config) {
  const workbench = new Workbench(ctx, config)
  // 会话中心标题/摘要缓存，文件在 DSH_HOME/dev-workbench/session-cache.json。
  const sessionCache = new SessionListCache()
  workbench.sessionCache = sessionCache

  ctx.effect(() => {
    void workbench.init()
    return () => workbench.dispose()
  }, 'dev-workbench: state and activity')

  // webServer 是可选依赖：没有它时工作台仍要能加载（只是没有 HTTP 接口），
  // 这样插件审查页面不会因为宿主组合不同而整片消失。
  ctx.inject(['webServer'], (inner) => {
    const webServer = inner.webServer
    if (!webServer || typeof webServer.register !== 'function') return
    const disposer = webServer.register({
      kind: 'prefix',
      path: PREFIX,
      // DSH 0.3 起 webServer 路由默认要求登录 cookie；壳层主进程只走本机
      // Host 校验，没有 cookie，因此沿用旧版本的无 cookie 行为。
      // 路由内部仍由 router.js 检查 Host、方法和 JSON/体积，不额外扩大暴露面。
      auth: 'anonymous',
      handler: (req, res) => handleRequest(req, res, workbench, ctx, {
        PREFIX,
        sessionCache,
        cleanSummary,
        crumbsOf,
        eventText,
        listArtifactSnapshots,
        listDirectories,
        listRoots,
        sanitizeEnv,
        userMessageText,
      }),
    })
    inner.effect(() => disposer, 'dev-workbench: http routes')
  })

  // 设计触发工具也是可选依赖：没有 tools 服务时只是少一个模型入口，
  // 工作台其余功能（HTTP/预览/记忆）仍要能加载。
  ctx.inject(['tools'], (inner) => {
    const disposer = registerDesignTool(inner, workbench)
    if (typeof disposer === 'function') inner.effect(() => disposer, 'dev-workbench: design tool')
    // 运行工具同样可选：没有 tools 服务时只是少一个模型入口，
    // 用户仍能在面板里手动启动/停止。
    const runDisposer = registerRunTool(inner, workbench)
    if (typeof runDisposer === 'function') inner.effect(() => runDisposer, 'dev-workbench: run tool')
    const previewDisposer = registerPreviewTool(inner)
    if (typeof previewDisposer === 'function') inner.effect(() => previewDisposer, 'dev-workbench: preview tool')
    // 视频工作台工具：只读状态 + 打开界面；写操作仍然留给用户在面板里点。
    const videoDisposer = registerVideoTools(inner, workbench)
    if (typeof videoDisposer === 'function') inner.effect(() => videoDisposer, 'dev-workbench: video tools')
  })

  // 系统提示里的工作台能力清单：模型每一步都能看到有哪些面板、该用哪个工具。
  // 文本按当前项目的 design/ 动态拼接（带缓存），其余是固定短句。
  // systemPrompt 属于宿主可选契约，老版本没有就跳过，不影响其它功能。
  ctx.inject(['systemPrompt'], (inner) => {
    try {
      const disposer = inner.systemPrompt.section({
        name: WORKBENCH_SECTION_NAME,
        order: WORKBENCH_SECTION_ORDER,
        // 设计稿文件名里可能出现 {{ }}，不参与变量插值。
        interpolate: false,
        text: (context) => {
          const cwd = context?.session?.header?.cwd || context?.agent?.session?.header?.cwd
          const registry = workbench.workbenchRegistry || null
          return capabilitySectionText(designScreensFor(cwd, Date.now(), registry), sessionContextLines(cwd, registry))
        },
      })
      if (typeof disposer === 'function') inner.effect(() => disposer, 'dev-workbench: capability prompt')
    } catch {
      // 宿主版本没有 section 时静默跳过。
    }
  })

  // 完整说明书做成技能：常驻提示只留短清单，细节等模型自己加载。
  ctx.inject(['skills'], (inner) => {
    try {
      const disposer = inner.skills.registerProvider(() => skillProvider)
      if (typeof disposer === 'function') inner.effect(() => disposer, 'dev-workbench: workbench skill')
    } catch {
      // 没有技能服务时忽略。
    }
  })
}
