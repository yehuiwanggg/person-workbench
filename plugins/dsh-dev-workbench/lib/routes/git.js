// /git*：源码管理直接执行。提交走 sourceControl，推送/拉取走 Workbench 的 Windows git。
import { sourceControl } from '../source-control.js'
import { str } from '../shared.js'
import { sendError, sendJson } from '../http.js'

export async function handleGitRoute({ route, body, res, wb }) {
  switch (route) {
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
    default:
      return false
  }
}