// /memory/*：上下文快照、语义搜索与提炼入口。插件只做中转，不落盘。
import { str } from '../shared.js'
import { sendError, sendJson } from '../http.js'
import { extractMemoryCandidates } from '../memory-api.js'

export async function handleMemoryRoute({ route, body, res, wb, ctx }) {
  switch (route) {
    case '/memory/context': {
      // Electron 主进程推送的只读快照；不落盘，插件退出即忘。
      const count = wb.setMemoryContext(body)
      return sendJson(res, 200, { ok: true, count })
    }
    case '/memory/search': {
      // 语义搜索只读插件内存快照；主进程按 id 回查完整条目和证据。
      const scope = str(body.scope) === 'global' ? 'global' : 'project'
      const root = str(body.root)
      const query = str(body.query)
      if (!query || (scope === 'project' && !root)) return sendError(res, 400, '缺少项目路径或搜索词')
      try {
        const items = await wb.searchMemory(root, query, scope)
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
    default:
      return false
  }
}