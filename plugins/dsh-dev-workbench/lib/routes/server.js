// /server /build /maven /deploy /snapshots /rollback /publish /notify /mode：
// 运行、构建、Maven 生命周期、部署、产物与通知。这里只做参数校验和调度，进程与产物细节都在 Workbench。
import { clip, str } from '../shared.js'
import { sendError, sendJson } from '../http.js'

export async function handleServerRoute({ route, body, res, wb, deps }) {
  const { sanitizeEnv, listArtifactSnapshots } = deps
  switch (route) {
    case '/maven': {
      // 只跑 Maven 生命周期目标；目录校验在 Workbench.maven，避免 Node 项目误触。
      const wanted = str(body.id)
      const project = wanted ? wb.project(wanted) : await wb.ensureProject(str(body.path))
      if (!project) return sendError(res, 400, '项目不存在')
      const goal = str(body.goal)
      if (goal !== 'clean' && goal !== 'install') {
        return sendError(res, 400, 'Maven 目标只支持 clean 或 install')
      }
      const job = await wb.maven(project.id, goal, sanitizeEnv(body.env))
      return sendJson(res, 202, { ok: true, job })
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
    case '/publish': {
      const result = await wb.publish(str(body.id), str(body.target))
      return sendJson(res, 200, { ok: true, result })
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
    case '/mode': {
      const mode = await wb.setMode(str(body.mode))
      return sendJson(res, 200, { ok: true, mode })
    }
    case '/server': {
      // id 与 path 二选一：树里的行只有路径，旧调用方仍可以传 id。
      const wanted = str(body.path).trim()
      const resolvedProject = wanted ? await wb.ensureProject(wanted) : null
      const id = resolvedProject ? resolvedProject.id : str(body.id)
      if (body.action === 'start') {
        // command/port 可选：多模块仓库里探测出的命令经常起不来，
        // 允许调用方显式指定（白名单校验在 startServer 里，路由只透传）。
        return sendJson(res, 200, {
          ok: true,
          server: await wb.startServer(id, sanitizeEnv(body.env), {
            command: body.command,
            port: body.port,
          }),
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
    default:
      return false
  }
}