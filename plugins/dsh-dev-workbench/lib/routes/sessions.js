// /session /select：会话创建与“当前会话切目录”。只做宿主服务查询，不缓存状态。
import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { samePath, str } from '../shared.js'
import { sendError, sendJson } from '../http.js'

export async function handleSessionRoute({ route, body, res, wb, ctx }) {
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
        // 默认复用该 workspace 下最近更新的根会话（跳过子代理），避免每次切项目
        // 都堆一个空会话。只有显式新建（reuse: false）才跳过复用、直接建新会话：
        // 桌面“新建会话”和开发记录续接都走这条路径。
        if (body.reuse !== false) {
          const page = await sessions.list({})
          // list() 的条目没有 archived 字段，得用工作区的归档集合排除；
          // 否则手机/桌面归档过的会话仍会被当成“最近会话”重新打开。
          const archived = registry.archivedSessionIds instanceof Set
            ? registry.archivedSessionIds
            : new Set(Array.isArray(registry.archivedSessionIds) ? registry.archivedSessionIds : [])
          const candidates = (Array.isArray(page?.items) ? page.items : [])
            .filter((item) => item && typeof item.sessionId === 'string')
            .filter((item) => typeof item.cwd === 'string' && samePath(item.cwd, target))
            .filter((item) => !(typeof item.parentSessionId === 'string' && item.parentSessionId !== ''))
            .filter((item) => !archived.has(item.sessionId))
            .sort((left, right) => (Number(right.updatedAt) || 0) - (Number(left.updatedAt) || 0))
          const latest = candidates[0]
          if (latest) {
            return sendJson(res, 200, {
              ok: true,
              sessionId: latest.sessionId,
              workspaceId: workspace.id,
              cwd: workspace.path,
              reused: true,
            })
          }
        }
        // 传 workspaceId 让会话进入该 workspace；cwd 由 workspace.path 决定，
        // 与左栏选中的目录一致，但 UI 能正常打开它。
        const created = await sessions.create({ workspaceId: workspace.id })
        return sendJson(res, 200, {
          ok: true,
          sessionId: created.sessionId,
          workspaceId: workspace.id,
          cwd: workspace.path,
          reused: false,
        })
      } catch (error) {
        return sendError(res, 500, `创建会话失败：${error instanceof Error ? error.message : String(error)}`)
      }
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
    default:
      return false
  }
}