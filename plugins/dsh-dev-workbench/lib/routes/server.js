// /server /build /maven /snapshots /notify /mode：
// 运行、构建、Maven 生命周期、产物与通知。这里只做参数校验和调度，进程与产物细节都在 Workbench。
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
    case '/snapshots': {
      // 列出本地产物快照的元数据，不回传磁盘路径。
      const project = wb.project(str(body.id)) || (await wb.ensureProject(str(body.path)))
      if (!project) return sendError(res, 400, '项目不存在')
      const list = await listArtifactSnapshots(project.path)
      return sendJson(res, 200, { ok: true, snapshots: list })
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
      // 工作台退出前由壳调用：不等项目/路径，收掉本进程记录的所有服务。
      // 直接复用 Workbench.stopAll，多服务工程和单服务工程走同一条终止逻辑。
      if (body.action === 'stopAll') {
        await wb.stopAll()
        return sendJson(res, 200, { ok: true })
      }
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
    case '/service': {
      // 多服务项目：单服务启停与「全部启动/停止」/基础设施探测。
      // 项目用 id 或 path 定位，与 /server 一致。
      const wanted = str(body.path).trim()
      const project = wanted ? await wb.ensureProject(wanted) : wb.project(str(body.id))
      if (!project) return sendError(res, 400, '项目不存在')
      const service = str(body.service)
      const action = str(body.action)
      if (action === 'start') {
        if (!service) return sendError(res, 400, '缺少服务名')
        await wb.startService(project.id, service, sanitizeEnv(body.env))
        return sendJson(res, 200, { ok: true, server: wb.serverState(project.id) })
      }
      if (action === 'stop') {
        if (!service) return sendError(res, 400, '缺少服务名')
        await wb.stopService(project.id, service)
        return sendJson(res, 200, { ok: true, server: wb.serverState(project.id) })
      }
      if (action === 'startAll') {
        return sendJson(res, 200, { ok: true, server: wb.startAllServices(project.id, sanitizeEnv(body.env)) })
      }
      if (action === 'stopAll') {
        await wb.stopAllServices(project.id)
        return sendJson(res, 200, { ok: true, server: wb.serverState(project.id) })
      }
      if (action === 'infra') {
        const infra = await wb.probeInfra(project.id)
        // 探测结果要广播回界面（面板在打开时只请求一次，状态靠 /state 刷新）。
        wb.broadcastService(project.id)
        return sendJson(res, 200, { ok: true, infra, server: wb.serverState(project.id) })
      }
      return sendError(res, 400, '未知的服务操作')
    }
    default:
      return false
  }
}
