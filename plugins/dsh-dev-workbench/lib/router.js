// HTTP 路由：只做参数校验与分发，业务动作交给 Workbench。
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { sourceControl } from './source-control.js'
import { baseName, clip, isPathWithin, str } from './shared.js'
import { FILE_PREVIEW_BYTES, findFiles, readTree } from './tree.js'
import { isAllowedHost, isLoopback, readJsonBody, sendError, sendJson } from './http.js'
import { extractMemoryCandidates } from './memory-api.js'
import { collectProjects, detectAt, detectWorkspace } from './detect.js'

export async function handleRequest(req, res, wb, ctx, deps = {}) {
  const {
    PREFIX,
    cleanSummary,
    crumbsOf,
    eventText,
    listArtifactSnapshots,
    listDirectories,
    listRoots,
    sanitizeEnv,
    userMessageText,
  } = deps
  const url = new URL(req.url || '/', 'http://localhost')
  const route = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) || '/' : null
  if (route === null) return sendError(res, 404, 'not found')
  const method = (req.method || 'GET').toUpperCase()

  // 这些路由由插件自己负责请求策略：webServer 不会替我们套页面那层登录 cookie。
  // 所以这里自己做两道闸——只答本机来源、只收 JSON 写入（见 readJsonBody）。
  // 这几条接口能起进程、读目录、推 git，任何一条放开都等于把本机执行权交出去。
  if (!isLoopback(req) && process.env.DSH_DEV_WORKBENCH_ALLOW_REMOTE !== '1') {
    return sendError(res, 403, '工作台接口只允许本机访问')
  }
  // 本机来源还不够：DNS rebinding 的请求 socket 也是 127.0.0.1，必须再看 Host。
  if (
    process.env.DSH_DEV_WORKBENCH_ALLOW_REMOTE !== '1' &&
    !isAllowedHost(req)
  ) {
    return sendError(res, 403, 'Host 不被允许')
  }

  try {
    if (method === 'GET' && route === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(': ok\n\n')
      wb.addStream(res)
      req.on('close', () => wb.removeStream(res))
      return
    }

    if (method === 'GET' && route === '/state') return sendJson(res, 200, await wb.snapshot())

    // 诊断口：只给本机看，用来说明“宿主到底推了哪些会话事件”。
    // 改版后如果时间线突然少了某类条目，先看这里，不用靠猜事件名。
    if (method === 'GET' && route === '/diag') {
      // 顺带把会话日志里的历史事件类型也统计一遍：/diag 的计数只覆盖插件启动之后的实时推送，
      // 而「某类事件到底会不会出现」要看整段日志，所以这里直接读 session 日志。
      let logTypes = {}
      let changeSeqs = []
      try {
        const sessions = ctx.get('sessions')
        const session = sessions && typeof sessions.get === 'function' ? sessions.get(wb.activeSessionId) : undefined
        const events = session && typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
        for (const item of events) {
          if (!item || !item.type) continue
          logTypes[item.type] = (logTypes[item.type] || 0) + 1
          if (item.type === 'workspace/changes') changeSeqs.push(item.seq)
        }
        changeSeqs = changeSeqs.slice(-5)
      } catch (error) {
        logTypes = { error: String(error && error.message ? error.message : error) }
      }
      return sendJson(res, 200, {
        ok: true,
        version: wb.state.version,
        activeSessionId: wb.activeSessionId,
        eventTypes: Object.fromEntries(wb.eventTypes),
        logTypes,
        changeSeqs,
        changeSets: [...wb.changeSets.keys()],
        // 临时诊断：确认「跟随会话目录」在空白会话里到底能拿到什么。
        follow: (() => {
          const wd = ctx.get('workingDirectory')
          const registry = ctx.get('workspaceRegistry')
          const list = registry && typeof registry.list === 'function' ? registry.list() : []
          return {
            defaultDirectory: wd && typeof wd.defaultDirectory === 'string' ? wd.defaultDirectory : '',
            lastContext: wb.lastContext || null,
            workspaces: list.map((item) => ({
              id: item.id,
              path: item.path,
              title: item.title,
              sessions: Array.isArray(item.sessionIds) ? item.sessionIds.length : 0,
              last: Array.isArray(item.sessionIds) ? item.sessionIds[item.sessionIds.length - 1] : '',
            })),
          }
        })(),
        capabilities: {
          workspaceChanges: Boolean(ctx.get('workspaceChanges')),
          sessions: Boolean(ctx.get('sessions')),
        },
      })
    }

    if (method === 'GET' && route === '/scan') {
      // 只探不存：面板用它决定「这棵树上哪几行该有启动按钮」。
      const target = url.searchParams.get('path') || ''
      if (!target) return sendError(res, 400, '缺少 path')
      const detected = await detectWorkspace(target)
      const projects = await collectProjects(resolve(target), 2)
      return sendJson(res, 200, {
        ok: true,
        detected,
        runnable: projects.filter((item) => item.runnable),
        projects,
      })
    }

    if (method === 'GET' && route === '/inspect') {
      // 单个文件夹的探测结果，不落盘、不建记录。
      // 用途：会话进到某个子目录但那里还没有项目记录时，面板也要能显示仓库/命令/发布线索。
      const target = url.searchParams.get('path') || ''
      if (!target) return sendError(res, 400, '缺少 path')
      const detected = await detectAt(resolve(target))
      return sendJson(res, 200, { ok: true, detected })
    }

    if (method === 'GET' && route === '/tree') {
      // 项目地图：只读目录树，用来在面板里画出「项目长什么样、哪里在动」。
      // 刻意做得很浅（默认 2 层）、很小（每层 40 条、总共 400 个节点）：
      // 这不是文件管理器，是一张给人看的结构图，塞满反而看不出重点。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const rawDepth = Number(url.searchParams.get('depth') || 2)
      const depth = Number.isFinite(rawDepth) ? Math.min(Math.max(Math.trunc(rawDepth), 1), 4) : 2
      return sendJson(res, 200, { ok: true, tree: await readTree(target, depth) })
    }

    if (method === 'GET' && route === '/find') {
      // 文件名快速搜索：文件框顶部那格搜索框用它。
      // 和 /tree 一样只读、只答本机；目录校验放在这里是为了目录不存在时给 400，
      // 而不是让 findFiles 内部当成空结果，用户会以为「没有这个文件」。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      const query = (url.searchParams.get('q') || '').slice(0, 200)
      const rawLimit = Number(url.searchParams.get('limit') || 40)
      return sendJson(res, 200, await findFiles(target, query, rawLimit))
    }

    if (method === 'GET' && route === '/workspaces') {
      // DSH 自己的工作区列表：工作台不再维护自己的“项目”，而是复用这里的文件夹。
      const registry = ctx.get('workspaceRegistry')
      const list = registry && typeof registry.list === 'function' ? registry.list() : []
      return sendJson(res, 200, {
        ok: true,
        workspaces: (Array.isArray(list) ? list : []).map((item) => ({
          id: String(item.id),
          path: item.path,
          title: item.title,
          sessions: Array.isArray(item.sessionIds) ? item.sessionIds.length : 0,
        })),
      })
    }

    if (method === 'GET' && route === '/sessions') {
      // 工作台会话中心：读 DSH 的完整逻辑会话列表（live + 已落盘），按 cwd 归到开发/设计/记忆。
      // 设计/记忆的固定目录由壳层传进来；开发工作台的 cwd 只用于分组，不限制项目数量。
      const designPath = url.searchParams.get('designPath') || ''
      const memoryPath = url.searchParams.get('memoryPath') || ''
      const query = ctx.get('sessionQuery')
      if (!query || typeof query.listSessions !== 'function') {
        return sendError(res, 503, '会话查询服务不可用')
      }
      let records = []
      try {
        records = await query.listSessions()
      } catch (failure) {
        return sendError(res, 500, `读取会话失败：${failure instanceof Error ? failure.message : String(failure)}`)
      }
      const rows = (Array.isArray(records) ? records : [])
        .filter((record) => record && record.header && typeof record.header.id === 'string')
        .filter((record) => record.header.origin !== 'subagent' && !record.header.parentSession)
        .filter((record) => typeof record.header.cwd === 'string' && record.header.cwd.trim())
      const ids = rows.map((record) => record.header.id)
      const titleById = new Map()
      if (ids.length && typeof query.readTitleSnapshots === 'function') {
        try {
          const snapshots = await query.readTitleSnapshots(ids)
          for (const item of snapshots || []) {
            if (item && item.status === 'fulfilled' && item.value && item.value.title) {
              titleById.set(item.sessionId, item.value.title)
            }
          }
        } catch {
          // 标题读取失败不影响列表；下面用未命名会话兜底。
        }
      }

      const classify = (cwd) => {
        if (designPath && isPathWithin(designPath, cwd)) return 'design'
        if (memoryPath && isPathWithin(memoryPath, cwd)) return 'memory'
        // 壳层的固定目录约定：即便调用方没传路径，也能把设计/记忆会话分出去。
        const normalized = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        if (/(^|\/)workbenches\/design$/.test(normalized)) return 'design'
        if (/(^|\/)workbenches\/memory$/.test(normalized)) return 'memory'
        return 'dev'
      }

      const mapped = rows.map((record) => {
        const cwd = String(record.header.cwd)
        const title = titleById.get(record.header.id)
        const workbench = classify(cwd)
        return {
          id: record.header.id,
          cwd,
          workbench,
          projectName: workbench === 'dev' ? baseName(cwd) || cwd : workbench === 'design' ? '设计' : '记忆',
          title: title && title.title ? title.title : '未命名会话',
          updatedAt: title && Number.isFinite(title.updatedAt) ? title.updatedAt : record.header.createdAt || 0,
          summary: '',
          live: record.live === true,
        }
      })
      mapped.sort((left, right) => right.updatedAt - left.updatedAt)
      const limited = mapped.slice(0, 80)

      // 历史列表最多 80 条，摘要全部补齐；并发 6 个，单条失败只让该条
      // 没有摘要，不影响列表。
      if (typeof query.readSurface === 'function') {
        let cursor = 0
        const workers = Array.from({ length: Math.min(6, limited.length) }, async () => {
          while (cursor < limited.length) {
            const item = limited[cursor++]
            try {
              const surface = await query.readSurface(item.id)
              const events = Array.isArray(surface && surface.events) ? surface.events : []
              for (let index = events.length - 1; index >= 0; index -= 1) {
                const text = cleanSummary(eventText(events[index]))
                if (text) {
                  item.summary = text
                  if (Number.isFinite(events[index].time)) item.updatedAt = Math.max(item.updatedAt, events[index].time)
                  break
                }
              }
            } catch {
              // 摘要失败保持空字符串；标题和时间仍然可用。
            }
          }
        })
        await Promise.all(workers)
        limited.sort((left, right) => right.updatedAt - left.updatedAt)
      }

      return sendJson(res, 200, { ok: true, sessions: limited })
    }

    if (method === 'GET' && route === '/context') {
      // 「当前会话在哪个文件夹」：工作台的跟随源。
      // 先问 workingDirectory —— 它才是这个会话“现在”在哪（在工作台里点文件夹改的就是它）；
      // 再退到工作区注册表（会话没在跑时仍然知道它属于哪个工作区），最后才用默认目录。
      const sessionId = url.searchParams.get('sessionId') || ''
      wb.lastContext = { sessionId, at: Date.now() }
      let directory = ''
      let source = 'none'
      const registry = ctx.get('workspaceRegistry')
      const list = registry && typeof registry.list === 'function' ? registry.list() : []
      // 会话 id 有两种写法（带 `session-` 前缀是落盘名，裸 uuid 是远端 id），
      // 两种都试一遍，否则「跟随会话」会因为拼写差异静默退化到默认目录。
      const candidates = sessionId
        ? Array.from(new Set([sessionId, sessionId.replace(/^session-/, ''), 'session-' + sessionId.replace(/^session-/, '')]))
        : []
      if (!directory) {
        const wd = ctx.get('workingDirectory')
        const agents = ctx.get('agents')
        const agent =
          candidates.length && agents && typeof agents.get === 'function'
            ? candidates.map((id) => agents.get(id)).find(Boolean)
            : undefined
        if (agent && wd && typeof wd.ensure === 'function') {
          try {
            directory = await wd.ensure(agent)
            source = 'session'
          } catch {
            /* 目录被删或服务未就绪：落到默认目录 */
          }
        } else if (agent && wd && typeof wd.get === 'function') {
          try {
            directory = wd.get(agent)
            source = 'session'
          } catch {
            /* 同上 */
          }
        }
      }
      // 这个会话属于哪个工作区（注册表是权威）：树根用它，不受“当前目录”影响。
      let workspacePath = ''
      if (candidates.length && Array.isArray(list)) {
        const owner = list.find(
          (item) => Array.isArray(item.sessionIds) && item.sessionIds.some((id) => candidates.includes(String(id))),
        )
        if (owner) workspacePath = owner.path || ''
      }
      if (!directory && workspacePath) {
        directory = workspacePath
        source = 'workspace'
      }
      if (!directory) {
        // 空白会话（还没发过消息、也没有 agent）没有自己的目录。
        // 这时不能拿「上次点过的子目录」当答案——那是上一个会话的遗留，
        // 会让新会话显示到不相干的文件夹里。用最近一次解析出的工作区根，
        // 再退到第一个注册的工作区，最后才是部署默认目录。
        const remembered = wb.lastRoot
        const first = Array.isArray(list) && list.length ? list[0].path : ''
        directory = remembered || first || ''
        if (directory) source = 'workspace-last'
      }
      if (!directory) {
        const wd = ctx.get('workingDirectory')
        if (wd && typeof wd.defaultDirectory === 'string') {
          directory = wd.defaultDirectory
          source = 'default'
        }
      }
      // 树根 = 这个会话的工作区（注册表给的），退而求其次用第一次问到的目录。
      // 选中子目录只改 directory，不改 root，否则树会一路往下跑、回不到上层。
      // 目录本身落在某个注册工作区里时，树根用那个工作区：用户点进子目录后还能看见整个工程。
      const owning = Array.isArray(list) && directory
        ? list.find((item) => {
            if (!item.path) return false
            const base = resolve(item.path)
            const rel = relative(base, resolve(directory))
            return rel === '' || (rel && !rel.startsWith('..') && !isAbsolute(rel))
          })
        : null
      const rootKey = candidates[0] || sessionId || 'default'
      let root = wb.sessionRoots.get(rootKey) || ''
      if (!root) {
        root = workspacePath || (owning ? owning.path : '') || directory
        if (root) wb.sessionRoots.set(rootKey, root)
      }
      // 只在真的解析成功时更新「上次工作区」，否则一次失败查询会把记忆清空。
      if (workspacePath || owning) wb.lastRoot = workspacePath || owning.path
      return sendJson(res, 200, { ok: true, sessionId, directory, root: root || directory, source })
    }

    if (method === 'GET' && route === '/file') {
      // 只读预览：文件树点一下看内容，不写盘、不执行。
      // 限制三件事：只读文本、有大小上限、路径必须落在某个已知工作区里
      // （这条接口能读任意本地文件，所以不能只靠“本机来源”这一道闸）。
      const requested = url.searchParams.get('path') || ''
      if (!requested) return sendError(res, 400, '缺少 path')
      const target = resolve(requested)
      const info = await stat(target).catch(() => null)
      if (!info) return sendError(res, 400, '文件不存在')
      if (!info.isFile()) return sendError(res, 400, '不是一个文件')
      const allowedRoots = wb.state.projects.map((item) => item.path).filter(Boolean)
      const inside = allowedRoots.some((root) => {
        const base = resolve(root)
        const rel = relative(base, target)
        return rel && !rel.startsWith('..') && !isAbsolute(rel)
      })
      if (!inside) return sendError(res, 403, '只能预览工作区里的文件')
      if (info.size > FILE_PREVIEW_BYTES) {
        return sendJson(res, 200, {
          ok: true,
          path: target,
          name: basename(target),
          bytes: info.size,
          tooLarge: true,
          previewLimit: FILE_PREVIEW_BYTES,
        })
      }
      const buffer = await readFile(target).catch(() => null)
      if (!buffer) return sendError(res, 400, '读不了这个文件')
      // 前 8000 字节里出现 NUL 就当二进制处理：不当文本塞进面板，避免乱码和卡顿。
      const head = buffer.subarray(0, 8000)
      const binary = head.includes(0)
      return sendJson(res, 200, {
        ok: true,
        path: target,
        name: basename(target),
        bytes: info.size,
        binary,
        text: binary ? '' : buffer.toString('utf8'),
      })
    }

    if (method === 'GET' && route === '/diff') {
      // 逐行差异：客户端点「改动文件」里的一行时调这里。
      // 宿主按 (sessionId, seq, index) 比对该文件在回合开始/结束时的内容，插件只做搬运与裁剪。
      const sessionId = url.searchParams.get('sessionId') || wb.activeSessionId || ''
      const seq = Number(url.searchParams.get('seq') || 0)
      const index = Number(url.searchParams.get('index') || 0)
      if (!sessionId || !seq) return sendError(res, 400, '缺少 sessionId 或 seq')
      const changes = ctx.get('workspaceChanges')
      if (!changes || typeof changes.diff !== 'function') return sendJson(res, 200, { ok: true, diff: null, unsupported: true })
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 10000)
      try {
        const diff = await changes.diff(sessionId, seq, index, controller.signal)
        return sendJson(res, 200, { ok: true, diff: diff || null })
      } catch (error) {
        return sendJson(res, 200, { ok: false, diff: null, error: String(error && error.message ? error.message : error) })
      } finally {
        clearTimeout(timer)
      }
    }

    if (method === 'GET' && route === '/timeline') {
      // 过程面板的历史：会话一重开，内存 ring 是空的，只能从会话日志回放。
      // 形状与实时采集完全一致（activityForEvent），客户端按 srcSeq 去重后合并。
      const requested = url.searchParams.get('sessionId') || wb.activeSessionId || ''
      if (!requested) return sendJson(res, 200, { ok: true, items: [], missing: true })
      const session = wb.findSession(requested)
      if (!session) return sendJson(res, 200, { ok: true, sessionId: requested, items: [], missing: true })
      const limit = Math.min(400, Math.max(1, Number(url.searchParams.get('limit')) || 200))
      return sendJson(res, 200, {
        ok: true,
        sessionId: session.id || requested,
        items: wb.timelineFromSession(session, limit),
      })
    }

    if (method === 'GET' && route === '/user-messages') {
      // 过程面板补录最近几条用户消息：宿主的对话投影经过压缩后不一定保留原话，
      // 原始事件才可靠。这里只读 user/message，并过滤系统注入的时间采样提示。
      const requested = url.searchParams.get('sessionId') || wb.activeSessionId || ''
      if (!requested) return sendJson(res, 200, { ok: true, messages: [], missing: true })
      const sessions = ctx.get('sessions')
      if (!sessions || typeof sessions.get !== 'function') return sendJson(res, 200, { ok: true, messages: [], unsupported: true })
      const bare = requested.replace(/^session-/, '')
      const session = sessions.get(requested) || sessions.get(`session-${bare}`) || sessions.get(bare)
      if (!session) return sendJson(res, 200, { ok: true, sessionId: requested, messages: [], missing: true })
      let events = []
      try {
        events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      } catch {
        events = []
      }
      const rows = []
      for (const event of events) {
        if (!event || event.type !== 'user/message') continue
        const text = userMessageText(event.data && typeof event.data === 'object' ? event.data : {})
        if (!text) continue
        const raw = event.at ?? event.time ?? event.timestamp
        let at = 0
        if (typeof raw === 'number') at = raw < 1e12 ? raw * 1000 : raw
        else if (typeof raw === 'string') at = Date.parse(raw) || 0
        rows.push({ text: text.length > 8000 ? text.slice(0, 8000) + '…' : text, at })
      }
      // 同一条消息可能因重放出现两次；按文本去重，保留最后一次出现的位置。
      const seen = new Set()
      const unique = []
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const key = `${rows[index].text}\u0000${rows[index].at}`
        if (seen.has(key)) continue
        seen.add(key)
        unique.push(rows[index])
      }
      unique.reverse()
      const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 8))
      return sendJson(res, 200, { ok: true, sessionId: session.id || requested, messages: unique.slice(-limit) })
    }

    if (method === 'GET' && route === '/memory/context') {
      // 本机诊断：只看快照根和条数，不返回记忆正文，避免把私有内容多开一个出口。
      const contexts = [...wb.memoryContexts.values()].map(context => ({
        root: context.root,
        count: context.items.length,
        at: context.at,
      }))
      return sendJson(res, 200, { ok: true, contexts })
    }

    if (method === 'GET' && route === '/memory/trace') {
      // 注入 trace 只用于诊断「有没有注入、注入了多少」；不含记忆正文。
      const sessionId = url.searchParams.get('sessionId') || ''
      const traces = wb.memoryInjectionTraces
        .filter(item => !sessionId || item.sessionId === sessionId)
        .slice(-20)
      return sendJson(res, 200, { ok: true, traces })
    }

    if (method === 'GET' && route === '/transcript') {
      // 对话记录：工作台右侧要能看到这次会话说了什么，而不是只有工具的零散动态。
      // 数据源是宿主内存里的活会话（ctx.sessions.get），用 session.deriveMessages() 拿投影后的消息，
      // 不自己解析原始事件——投影规则属于宿主，插件跟着走才不会漏掉新事件类型。
      const requested = url.searchParams.get('sessionId') || wb.activeSessionId || ''
      if (!requested) return sendJson(res, 200, { ok: true, messages: [], missing: true })
      const sessions = ctx.get('sessions')
      if (!sessions || typeof sessions.get !== 'function') return sendJson(res, 200, { ok: true, messages: [], unsupported: true })
      const bare = requested.replace(/^session-/, '')
      const session = sessions.get(requested) || sessions.get(`session-${bare}`) || sessions.get(bare)
      if (!session) return sendJson(res, 200, { ok: true, sessionId: requested, messages: [], missing: true })
      const limit = Math.min(400, Math.max(20, Number(url.searchParams.get('limit')) || 200))
      let projected = []
      try {
        projected = session.deriveMessages()
      } catch (error) {
        return sendJson(res, 200, { ok: true, sessionId: requested, messages: [], error: String(error && error.message ? error.message : error) })
      }
      if (url.searchParams.get('debug') === '1') {
        // 临时诊断口：确认宿主这条投影出来的消息到底长什么样，定完形状就删。
        const probe = projected.slice(-3).map((message) => ({
          keys: Object.keys(message || {}),
          role: message && message.role,
          blockKeys: message && Array.isArray(message.content) && message.content[0] ? Object.keys(message.content[0]) : null,
          sample: JSON.stringify(message).slice(0, 600),
        }))
        return sendJson(res, 200, { ok: true, debug: probe })
      }
      const rows = []
      for (const message of projected) {
        const role = message && message.role ? String(message.role) : ''
        // 只收用户与助手：工具结果常常几千字，塞进对话里会把它变成日志。
        if (role !== 'user' && role !== 'assistant') continue
        // 宿主的投影消息把内容放在 content 数组里（text / reasoning / tool-call / image / file）。
        const blocks = Array.isArray(message.content) ? message.content : Array.isArray(message.blocks) ? message.blocks : []
        const texts = []
        const calls = []
        let hasImage = false
        for (const block of blocks) {
          if (!block || typeof block !== 'object') continue
          if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
          else if (block.type === 'image') hasImage = true
          else if (block.type === 'tool-call') calls.push(String(block.name || ''))
        }
        const text = texts.join('\n').trim()
        if (!text && !calls.length && !hasImage) continue
        rows.push({
          role,
          text: text.length > 8000 ? text.slice(0, 8000) + '…' : text,
          calls,
          image: hasImage,
        })
      }
      return sendJson(res, 200, { ok: true, sessionId: session.id || requested, messages: rows.slice(-limit) })
    }

    if (method === 'GET' && route === '/logs') {
      return sendJson(res, 200, wb.readLogs(url.searchParams.get('id') || '', url.searchParams.get('from') || '0', url.searchParams.get('generation'), url.searchParams.get('cursor')))
    }

    if (method === 'GET' && route === '/activity') {
      return sendJson(res, 200, { items: wb.readActivity(url.searchParams.get('after') || '0'), seq: wb.activitySeq })
    }

    if (method === 'GET' && route === '/fs') {
      // 空路径回落到用户主目录：目录选择器第一次打开必须有东西可选，
      // 否则用户只能自己去别处找路径再粘贴回来。
      const requested = url.searchParams.get('path') || ''
      // 用户可能只贴一个盘符（D:），也可能是带 .. 的相对写法；先 resolve 成绝对路径，
      // 这样 parent/crumbs 才有意义，也不会在上溯时把 'D:' 当成当前目录下的同名子目录。
      const target = requested ? resolve(requested) : homedir()
      const info = await stat(target).catch(() => null)
      if (!info || !info.isDirectory()) return sendError(res, 400, '目录不存在')
      return sendJson(res, 200, {
        path: target,
        parent: dirname(target) === target ? '' : dirname(target),
        crumbs: crumbsOf(target),
        roots: await listRoots(),
        home: homedir(),
        entries: await listDirectories(target),
      })
    }

    if (route === '/snapshots' && method === 'GET') {
      // 查询类接口走 GET：URL 上带 ?id= 或 ?path=
      const query = new URL(req.url || '/', 'http://127.0.0.1')
      const wanted = str(query.searchParams.get('id'))
      const path = str(query.searchParams.get('path'))
      const project = wanted ? wb.project(wanted) : await wb.ensureProject(path)
      if (!project) return sendError(res, 400, '项目不存在')
      const list = await listArtifactSnapshots(project.path)
      return sendJson(res, 200, { ok: true, snapshots: list })
    }
    if (method !== 'POST') return sendError(res, 405, '不支持的请求方法')

    const body = await readJsonBody(req)

    switch (route) {
      case '/session': {
        // 壳层左栏选中目录后，为它准备一个 DSH workspace 再建会话。
        // 本来 session.create 支持只传 cwd，但当前官方 Web UI 不能直接打开 ungrouped
        // 会话（会停在“选择工作区”页），所以这里自动登记/复用 workspace——用户仍然
        // 不需要在 DSH 里手动建一遍；workspace 只是项目分组，不改变目录权限。
        const rawPath = str(body.path)
        if (!rawPath || !isAbsolute(rawPath)) {
          return sendError(res, 400, '会话目录必须是绝对路径')
        }
        const target = resolve(rawPath)
        try {
          const info = await stat(target)
          if (!info.isDirectory()) return sendError(res, 400, '会话目录不是文件夹')
        } catch {
          return sendError(res, 400, '会话目录不存在')
        }
        let sessions = null
        try {
          // 不能直接读 ctx.sessionController：Cordis 会要求先 inject；get 是服务查询，
          // 拿不到就返回空，这里按 503 处理。
          sessions = typeof ctx.get === 'function' ? ctx.get('sessionController') : null
        } catch {
          sessions = null
        }
        if (!sessions || typeof sessions.create !== 'function') {
          return sendError(res, 503, '会话服务不可用')
        }
        let registry = null
        try {
          registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null
        } catch {
          registry = null
        }
        if (!registry || typeof registry.resolveByPath !== 'function' || typeof registry.create !== 'function') {
          return sendError(res, 503, '工作区服务不可用')
        }
        try {
          const existing = await registry.resolveByPath(target)
          const workspace = existing ?? (await registry.create(target))
          // 传 workspaceId 让会话进入该 workspace；cwd 由 workspace.path 决定，
          // 与左栏选中的目录一致，但 UI 能正常打开它。
          const created = await sessions.create({ workspaceId: workspace.id })
          return sendJson(res, 200, {
            ok: true,
            sessionId: created.sessionId,
            workspaceId: workspace.id,
            cwd: workspace.path,
          })
        } catch (error) {
          return sendError(res, 500, `创建会话失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      case '/memory/context': {
        // Electron 主进程推送的只读快照；不落盘，插件退出即忘。
        const count = wb.setMemoryContext(body)
        return sendJson(res, 200, { ok: true, count })
      }
      case '/memory/search': {
        // 语义搜索只读插件内存快照；主进程按 id 回查完整条目和证据。
        const root = str(body.root)
        const query = str(body.query)
        if (!root || !query) return sendError(res, 400, '缺少项目路径或搜索词')
        try {
          const items = await wb.searchMemory(root, query)
          return sendJson(res, 200, { ok: true, ids: items.map(item => item.id) })
        } catch (error) {
          return sendError(res, 502, error instanceof Error ? error.message : String(error))
        }
      }
      case '/memory/extract': {
        // 提炼只在插件侧调用模型；候选由工作台主进程保存和审核，插件不落盘。
        try {
          return sendJson(res, 200, await extractMemoryCandidates(ctx, wb, body))
        } catch (error) {
          return sendError(res, 502, error instanceof Error ? error.message : String(error))
        }
      }
      case '/build': {
        // 只构建、不启动：产物检查 / CI 前先跑一遍都走这里。
        const wanted = str(body.id)
        const project = wanted ? wb.project(wanted) : await wb.ensureProject(str(body.path))
        if (!project) return sendError(res, 400, '项目不存在')
        const job = await wb.build(project.id, sanitizeEnv(body.env))
        return sendJson(res, 202, { ok: true, job })
      }
      case '/deploy': {
        // 构建 + 部署串行：失败就停，别把半成品推出去。
        const wanted = str(body.id)
        const project = wanted ? wb.project(wanted) : await wb.ensureProject(str(body.path))
        if (!project) return sendError(res, 400, '项目不存在')
        const target = str(body.target) || 'ssh-deploy'
        const record = await wb.deploy(
          project.id,
          target,
          { skipBuild: body.skipBuild === true },
          sanitizeEnv(body.env),
        )
        return sendJson(res, 202, { ok: true, deploy: record })
      }
      case '/snapshots': {
        // 只读：给界面显示“能回到哪一份产物”，不回传磁盘路径
        const project = wb.project(str(body.id)) || (await wb.ensureProject(str(body.path)))
        if (!project) return sendError(res, 400, '项目不存在')
        const list = await listArtifactSnapshots(project.path)
        return sendJson(res, 200, { ok: true, snapshots: list })
      }
      case '/rollback': {
        const project = wb.project(str(body.id)) || (await wb.ensureProject(str(body.path)))
        if (!project) return sendError(res, 400, '项目不存在')
        const record = await wb.rollback(project.id, {
          snapshotId: str(body.snapshotId),
          target: str(body.target),
        })
        return sendJson(res, 202, { ok: true, deploy: record })
      }
      case '/mode': {
        const mode = await wb.setMode(str(body.mode))
        return sendJson(res, 200, { ok: true, mode })
      }
      case '/git/source-control': return sendJson(res, 200, await sourceControl(body))
      case '/git': {
        // 手动配置 Git 远端：没仓库时先 git init，再 add/set-url。
        const project = wb.project(str(body.id)) || (await wb.ensureProject(str(body.path)))
        if (!project) return sendError(res, 400, '项目不存在')
        const git = await wb.configureGitRemote(project.path, body.remote)
        return sendJson(res, 200, { ok: true, git })
      }
      case '/git/action': {
        // push / pull 在后端用 Windows git 执行：WSL 里的 git 读不到 GCM 凭据，
        // 交给 AI 选工具会卡在鉴权；这里直接跑，失败也能把原因带回界面。
        const project = wb.project(str(body.id)) || (await wb.ensureProject(str(body.path)))
        if (!project) return sendError(res, 400, '项目不存在')
        const result = await wb.gitAction(project.id, str(body.action))
        return sendJson(res, 200, result)
      }
      case '/workspace': {
        if (body.action === 'add') {
          const project = await wb.addWorkspace(str(body.path), body.patch)
          return sendJson(res, 200, { ok: true, project })
        }
        if (body.action === 'update') {
          const project = await wb.updateWorkspace(str(body.id), body.patch || body.project)
          return sendJson(res, 200, { ok: true, project })
        }
        if (body.action === 'delete') {
          await wb.deleteProject(str(body.id))
          return sendJson(res, 200, { ok: true })
        }
        return sendError(res, 400, '未知的工作区操作')
      }
      case '/project': {
        // 旧接口保留成别名：早期版本的面板还挂在 /project 上，不能让它点了报 404。
        if (body.action === 'delete') {
          await wb.deleteProject(str(body.id))
          return sendJson(res, 200, { ok: true })
        }
        const raw = body.project && typeof body.project === 'object' ? body.project : {}
        if (!str(raw.id)) {
          const project = await wb.addWorkspace(str(raw.path), raw)
          return sendJson(res, 200, { ok: true, project })
        }
        const project = await wb.updateWorkspace(str(raw.id), raw)
        return sendJson(res, 200, { ok: true, project })
      }
      case '/active': {
        await wb.setActiveProject(str(body.id))
        return sendJson(res, 200, { ok: true })
      }
      case '/server': {
        // id 与 path 二选一：树里的行只有路径，旧调用方仍可以传 id。
        const wanted = str(body.path).trim()
        const resolvedProject = wanted ? await wb.ensureProject(wanted) : null
        const id = resolvedProject ? resolvedProject.id : str(body.id)
        if (body.action === 'start') {
          return sendJson(res, 200, {
            ok: true,
            server: await wb.startServer(id, sanitizeEnv(body.env)),
          })
        }
        if (body.action === 'stop') {
          await wb.stopServer(id)
          return sendJson(res, 200, { ok: true, server: wb.serverState(id) })
        }
        if (body.action === 'test') {
          return sendJson(res, 200, {
            ok: true,
            result: await wb.test(id, sanitizeEnv(body.env)),
          })
        }
        if (body.action === 'clear') return sendJson(res, 200, { ok: true, cleared: await wb.clearLogs(id) })
        return sendError(res, 400, '未知的服务操作')
      }
      case '/select': {
        const target = resolve(str(body.path).trim())
        const info = await stat(target).catch(() => null)
        if (!info || !info.isDirectory()) return sendError(res, 400, '不是一个文件夹')
        const sessionId = str(body.sessionId).trim()
        const candidates = sessionId
          ? Array.from(new Set([sessionId, sessionId.replace(/^session-/, ''), 'session-' + sessionId.replace(/^session-/, '')]))
          : []
        const agents = ctx.get('agents')
        const wd = ctx.get('workingDirectory')
        const agent =
          candidates.length && agents && typeof agents.get === 'function'
            ? candidates.map((id) => agents.get(id)).find(Boolean)
            : undefined
        if (!agent || !wd || typeof wd.set !== 'function') {
          return sendError(res, 400, '当前会话不在运行，没法切换目录')
        }
        const canonical = await wd.set(agent, target)
        const rootKey = candidates[0] || sessionId || 'default'
        if (!wb.sessionRoots.get(rootKey)) wb.sessionRoots.set(rootKey, canonical)
        return sendJson(res, 200, {
          ok: true,
          directory: canonical,
          root: wb.sessionRoots.get(rootKey) || canonical,
          source: 'session',
        })
      }
      case '/notify': {
        const webhook = str(body.webhook).trim()
        if (webhook || body.enabled !== undefined) await wb.setNotify(webhook, body.enabled)
        if (body.text) {
          const result = await wb.sendWecom(webhook || wb.state.notify.webhook, str(body.text))
          wb.pushActivity({ kind: 'notify', title: '已发送微信通知', detail: clip(str(body.text), 200) })
          return sendJson(res, 200, { ok: true, result })
        }
        return sendJson(res, 200, { ok: true, notify: wb.state.notify })
      }
      case '/publish': {
        const result = await wb.publish(str(body.id), str(body.target))
        return sendJson(res, 200, { ok: true, result })
      }
      default:
        return sendError(res, 404, '没有这个接口')
    }
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    return sendError(res, 400, message)
  }
}
