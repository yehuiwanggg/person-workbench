// /workspace /project /active：工作区记录增删改与当前项目。旧 /project 保留为别名。
import { str } from '../shared.js'
import { sendError, sendJson } from '../http.js'

export async function handleWorkspaceRoute({ route, body, res, wb }) {
  switch (route) {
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
    default:
      return false
  }
}