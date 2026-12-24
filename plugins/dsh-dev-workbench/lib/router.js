// HTTP 路由：只做参数校验与分发，业务动作交给 Workbench。
import { isAbsolute, relative, resolve } from 'node:path'
import { baseName, isPathWithin, str } from './shared.js'
import { isAllowedHost, isLoopback, readJsonBody, sendError, sendJson } from './http.js'
import { handleFilesReadRoute } from './routes/files.js'
import { handleServerRoute } from './routes/server.js'
import { handleMemoryRoute } from './routes/memory.js'
import { handleSessionRoute } from './routes/sessions.js'
import { handleSessionCenterRoute } from './routes/session-center.js'
import { handleDesignRoute } from './routes/design.js'
import { handleVideoRoute } from './routes/video.js'
import { handleGitRoute } from './routes/git.js'
import { handleWorkspaceRoute } from './routes/workspace.js'
import { projectRecordEvent } from './workbench/development-record.js'

export async function handleRequest(req, res, wb, ctx, deps = {}) {
  const {
    PREFIX,
    cleanSummary,
    eventText,
    listArtifactSnapshots,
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
    // files 路由用 sendJson 发送后返回 undefined；不能只靠返回值判断是否已处理，
    // 否则会继续落到下面的 405 分支，在已发出的响应上再次 writeHead
    // （gzip 中间件下会直接销毁连接，前端只看到 fetch failed）。
    if ((await handleFilesReadRoute({ route, method, url, res, wb, deps })) || res.headersSent) return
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

    if (method === 'GET' && route === '/development-record/events') {
      const sessionId = url.searchParams.get('sessionId') || ''
      const after = Number(url.searchParams.get('after') ?? -1)
      if (!sessionId || !Number.isSafeInteger(after) || after < -1) {
        return sendError(res, 400, '无效的记录游标')
      }
      const session = wb.findSession(sessionId)
      if (!session || typeof session.snapshotEvents !== 'function') return sendError(res, 404, '会话不可用')
      const page = []
      let cursor = after
      const slice = session.snapshotEvents(after + 1, after + 257)
      for (const event of slice) {
        if (!Number.isSafeInteger(event.seq) || event.seq <= cursor) continue
        cursor = event.seq
        const item = projectRecordEvent(wb, String(session.id), event)
        if (item) page.push(item)
        if (page.length >= 100) break
      }
      return sendJson(res, 200, { events: page, cursor, more: page.length >= 100 || slice.length >= 256 })
    }

    // 冷会话（DSH 重启后已不在内存里）读不到 snapshotEvents，但日志仍在磁盘。
    // 开发记录的基线补录和断线恢复都走这里，避免把历史会话误判成「会话已删除」。
    if (method === 'GET' && route === '/development-record/history') {
      const sessionId = url.searchParams.get('sessionId') || ''
      const after = Number(url.searchParams.get('after') ?? -1)
      if (!sessionId || !Number.isSafeInteger(after) || after < -1) {
        return sendError(res, 400, '无效的记录游标')
      }
      const query = ctx.get('sessionQuery')
      if (!query || typeof query.readSession !== 'function') return sendError(res, 503, '会话查询服务不可用')
      let snapshot
      try {
        // 开发记录表里存的是去掉 session- 前缀的逻辑 id；readSession 需要能解析回完整会话 id。
        snapshot = await query.readSession(sessionId)
      } catch (firstFailure) {
        try {
          snapshot = await query.readSession(sessionId.startsWith('session-') ? sessionId.slice(8) : `session-${sessionId}`)
        } catch {
          return sendError(res, 404, `会话不可用：${firstFailure instanceof Error ? firstFailure.message : String(firstFailure)}`)
        }
      }
      const page = []
      let cursor = after
      for (const event of snapshot?.events || []) {
        if (!Number.isSafeInteger(event.seq) || event.seq <= cursor) continue
        cursor = event.seq
        const item = projectRecordEvent(wb, String(sessionId), event)
        if (item) page.push(item)
        if (page.length >= 100) break
      }
      const tail = Array.isArray(snapshot?.events) && snapshot.events.length
        ? Number(snapshot.events[snapshot.events.length - 1].seq)
        : cursor
      return sendJson(res, 200, { events: page, cursor, more: cursor < tail })
    }

    if (method === 'GET' && route === '/development-record/sessions') {
      // 开发记录基线：只返回 cwd 精确等于该项目的顶层会话，不读摘要，不掺设计/记忆目录。
      const rootPath = url.searchParams.get('root') || ''
      if (!rootPath || !isAbsolute(rootPath)) return sendError(res, 400, '项目目录必须是绝对路径')
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 12, 1), 30)
      const query = ctx.get('sessionQuery')
      if (!query || typeof query.listSessions !== 'function') return sendError(res, 503, '会话查询服务不可用')
      let records = []
      try {
        records = await query.listSessions()
      } catch (failure) {
        return sendError(res, 500, `读取会话失败：${failure instanceof Error ? failure.message : String(failure)}`)
      }
      const keyOf = (value) => {
        const key = String(value || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '')
        return process.platform === 'win32' ? key.toLowerCase() : key
      }
      const wanted = keyOf(rootPath)
      const rows = (Array.isArray(records) ? records : [])
        .filter((record) => record && record.header && typeof record.header.id === 'string')
        .filter((record) => record.header.origin !== 'subagent' && !record.header.parentSession)
        .filter((record) => typeof record.header.cwd === 'string' && keyOf(record.header.cwd) === wanted)
      const titleById = new Map()
      if (rows.length && typeof query.readTitleSnapshots === 'function') {
        try {
          const snapshots = await query.readTitleSnapshots(rows.map((record) => record.header.id))
          for (const item of snapshots || []) {
            // readTitleSnapshots 的 value 形如 { title: { title, updatedAt, ... } }；
            // 这里只取内层标题快照，否则下面的 title.title 会把整个快照对象当成标题。
            if (item && item.status === 'fulfilled' && item.value && item.value.title) {
              titleById.set(item.sessionId, item.value.title)
            }
          }
        } catch {
          // 标题读取失败只影响名称，不影响能否补录。
        }
      }
      const timeOf = (value) => {
        if (typeof value === 'number' && Number.isFinite(value)) return value
        if (typeof value === 'string') return Date.parse(value) || 0
        return 0
      }
      const sessions = rows.map((record) => {
        const title = titleById.get(record.header.id)
        const createdAt = timeOf(record.header.createdAt)
        return {
          id: record.header.id,
          title: title && title.title ? title.title : '未命名会话',
          createdAt,
          updatedAt: title && Number.isFinite(title.updatedAt) ? title.updatedAt : createdAt,
          live: record.live === true,
        }
      }).sort((left, right) => left.createdAt - right.createdAt).slice(-limit)
      return sendJson(res, 200, { ok: true, sessions })
    }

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
        hostListen: wb.hostListen,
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

    if (method === 'GET' && await handleSessionCenterRoute({ method, route, url, res, ctx, deps })) return

    if (method === 'GET' && route === '/sessions') {
      // 工作台会话中心：读 DSH 的完整逻辑会话列表（live + 已落盘），按会话 cwd 和各工作台
      // 自己登记的项目归到开发/设计/视频/记忆。旧版固定目录规则保留兼容。
      const memoryPath = url.searchParams.get('memoryPath') || ''
      const parseRoots = (name) => {
        const raw = url.searchParams.get(name) || ''
        if (!raw) return []
        try {
          const parsed = JSON.parse(raw)
          return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item) : []
        } catch {
          return []
        }
      }
      const designRoots = parseRoots('designRoots')
      const videoRoots = parseRoots('videoRoots')
      const devRoots = parseRoots('devRoots')
      const queryText = (url.searchParams.get('q') || '').trim().toLowerCase()
      const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0)
      const limitRaw = Number(url.searchParams.get('limit') || 0)
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 0
      let registry = null
      try {
        registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null
      } catch {
        registry = null
      }
      const archivedSet = registry && registry.archivedSessionIds instanceof Set
        ? registry.archivedSessionIds
        : new Set(Array.isArray(registry && registry.archivedSessionIds) ? registry.archivedSessionIds : [])
      const archiveAvailable = Boolean(
        registry && typeof registry.archiveSession === 'function' && typeof registry.unarchiveSession === 'function',
      )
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
        if (designRoots.some((root) => isPathWithin(root, cwd))) return 'design'
        if (videoRoots.some((root) => isPathWithin(root, cwd))) return 'video'
        if (memoryPath && isPathWithin(memoryPath, cwd)) return 'memory'
        // 壳层的固定目录约定：即便调用方没传路径，也能把设计/记忆会话分出去。
        const normalized = String(cwd).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        if (/(^|\/)workbenches\/design$/.test(normalized)) return 'design'
        if (/(^|\/)workbenches\/memory$/.test(normalized)) return 'memory'
        // 旧版视频工作区（<项目>/video 或 <项目>/video/projects/<id>）没有登记时也能归类。
        if (/(^|\/)video(\/projects\/[^/]+)?$/.test(normalized)) return 'video'
        // 已登记但 cwd 落在其子目录的开发项目仍归开发；其他目录默认开发。
        if (devRoots.length && !devRoots.some((root) => isPathWithin(root, cwd))) return 'dev'
        return 'dev'
      }

      const mapped = rows.map((record) => {
        const cwd = String(record.header.cwd)
        const title = titleById.get(record.header.id)
        const workbench = classify(cwd)
        const projectName = workbench === 'dev'
          ? baseName(cwd) || cwd
          : workbench === 'design'
            ? baseName(cwd) || '设计'
            : workbench === 'video'
              ? baseName(cwd) || '视频'
              : '记忆'
        return {
          id: record.header.id,
          cwd,
          workbench,
          projectName,
          title: title && title.title ? title.title : '未命名会话',
          updatedAt: title && Number.isFinite(title.updatedAt) ? title.updatedAt : record.header.createdAt || 0,
          summary: '',
          live: record.live === true,
          archived: archivedSet.has(record.header.id),
        }
      })
      mapped.sort((left, right) => right.updatedAt - left.updatedAt)
      // 搜索与分页在完整历史上进行，不再固定截断到最近 80 条。
      const searched = queryText
        ? mapped.filter((item) => [item.title, item.projectName, item.cwd, item.summary]
          .join(' ')
          .toLowerCase()
          .includes(queryText))
        : mapped
      const total = searched.length
      const limited = limit > 0 ? searched.slice(offset, offset + limit) : searched

      // 返回页的摘要按需补齐；并发 6 个，单条失败只让该条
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

      return sendJson(res, 200, { ok: true, sessions: limited, total, offset, limit, archiveAvailable })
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
      const global = wb.globalMemoryContext
        ? { count: wb.globalMemoryContext.items.length, at: wb.globalMemoryContext.at }
        : null
      return sendJson(res, 200, { ok: true, contexts, global })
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

    // 代码编辑流：面板可能比事件晚打开，先用它补最近几条；之后靠 SSE 的 edit 事件增量。
    if (method === 'GET' && route === '/edit-flow') {
      return sendJson(res, 200, { items: wb.readCodeFlow(url.searchParams.get('limit') || '20') })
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

    // 素材上传走 base64（8MB 图片编码后约 11MB）；源码保存允许 512KB 文本，
// JSON 转义会增加体积，所以单独放宽到 2MB。其余接口仍按 256KB。
    const bodyLimit = route === '/design/upload'
      ? 12 * 1024 * 1024
      : route === '/design/save'
        ? 2 * 1024 * 1024
        : undefined
    const body = await readJsonBody(req, bodyLimit)

    if (await handleSessionCenterRoute({ method, route, url, res, ctx, deps, body })) return

    // 各工作台登记自己的项目：模型上下文、工具和会话分类共用这一份登记。
    if (route === '/workbench/registry') {
      const rows = (value) => (Array.isArray(value) ? value : [])
        .filter((item) => item && typeof item === 'object' && typeof item.root === 'string' && item.root)
        .map((item) => ({
          root: item.root,
          name: typeof item.name === 'string' ? item.name : '',
          linkedDevRoot: typeof item.linkedDevRoot === 'string' && item.linkedDevRoot ? item.linkedDevRoot : null,
          workspaceRoot: typeof item.workspaceRoot === 'string' && item.workspaceRoot ? item.workspaceRoot : null,
        }))
      wb.workbenchRegistry = {
        dev: rows(body.dev),
        design: rows(body.design),
        video: rows(body.video),
        videoWorkspaces: Array.isArray(body.videoWorkspaces)
          ? body.videoWorkspaces.filter((item) => typeof item === 'string' && item)
          : [],
        updatedAt: Date.now(),
      }
      return sendJson(res, 200, { ok: true })
    }

    // 归档/取消归档对接 DSH 官方工作区注册表，不再只改本机隐藏偏好。
    if (route === '/session/archive') {
      const sessionId = str(body.sessionId).trim()
      if (!sessionId) return sendError(res, 400, '缺少会话 id')
      const registry = ctx.get('workspaceRegistry')
      if (!registry || typeof registry.archiveSession !== 'function') {
        return sendError(res, 503, '当前 DSH 不支持官方归档接口')
      }
      try {
        if (body.archived === true) await registry.archiveSession(sessionId)
        else await registry.unarchiveSession(sessionId)
        return sendJson(res, 200, { ok: true, sessionId, archived: body.archived === true })
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        const active = error && (error.name === 'WorkspaceActiveSessionError' || /active|运行中/.test(message))
        return sendError(res, active ? 409 : 500, message || '归档操作失败')
      }
    }

    if (route === '/development-record/context') {
      const sessionId = str(body.sessionId).trim()
      const text = str(body.text).trim()
      if (!sessionId || !text) return sendError(res, 400, '续接上下文不完整')
      if (!wb.setRecordContext(sessionId, text)) return sendError(res, 400, '续接上下文无效')
      return sendJson(res, 200, { ok: true })
    }

    if (await handleServerRoute({ route, body, res, wb, deps })) return
    if (await handleMemoryRoute({ route, body, res, wb, ctx })) return
    if (await handleSessionRoute({ route, body, res, wb, ctx })) return
    if (await handleDesignRoute({ route, body, res, wb, ctx })) return
    if (await handleVideoRoute({ route, body, res, wb })) return
    if (await handleGitRoute({ route, body, res, wb })) return
    if (await handleWorkspaceRoute({ route, body, res, wb })) return
    return sendError(res, 404, '没有这个接口')
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    return sendError(res, 400, message)
  }
}
