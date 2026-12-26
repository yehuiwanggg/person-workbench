// 远程设备页（手机）读本机开发工作台的运行状态/日志，并转发启动、停止、构建、重启。
// 桥插件和开发工作台插件跑在同一个 DSH 进程里，但各自注册 HTTP 路由；
// 这里走本机回环调用 /dsh-dev-workbench/*，并带上匹配的 Host 头通过 Host 白名单。
import { request as httpRequest } from 'node:http'

const PREFIX = '/dsh-dev-workbench'
const MAX_OUTPUT_CHARS = 4_000
const MAX_JOBS = 10
const ALLOWED_ACTIONS = new Set(['start', 'stop', 'build', 'restart'])

function clip(value, max = MAX_OUTPUT_CHARS) {
  const text = typeof value === 'string' ? value : ''
  return text.length > max ? text.slice(text.length - max) : text
}

function workbenchError(message, statusCode, code) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  return error
}

export class WorkbenchProxy {
  constructor(portOf) {
    this.portOf = portOf
  }

  async call(pathname, { method = 'GET', body } = {}) {
    const port = typeof this.portOf === 'function' ? this.portOf() : 0
    if (!Number.isSafeInteger(port) || port <= 0) {
      throw workbenchError('开发工作台服务尚未就绪', 503, 'workbench_unavailable')
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        hostname: '127.0.0.1',
        port,
        path: `${PREFIX}${pathname}`,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...(payload === null
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': payload.length }),
        },
      }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let data = null
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = null
          }
          if (!res.statusCode || res.statusCode >= 400 || data?.ok === false) {
            const message = typeof data?.error === 'string'
              ? data.error
              : data?.error?.message || data?.message || `开发工作台返回 HTTP ${res.statusCode}`
            reject(workbenchError(message, res.statusCode || 502, 'workbench_error'))
            return
          }
          resolve(data ?? {})
        })
      })
      req.setTimeout(30_000, () => req.destroy(new Error('开发工作台响应超时')))
      req.on('error', (error) => reject(workbenchError(error.message || '连接开发工作台失败', 502, 'workbench_unreachable')))
      if (payload !== null) req.write(payload)
      req.end()
    })
  }
}

/** 只把手机需要的字段带出去：不暴露环境变量、完整日志文件和本机路径细节。 */
export function compactWorkbenchState(snapshot) {
  const state = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const projects = Array.isArray(state.projects) ? state.projects : []
  const servers = Array.isArray(state.servers) ? state.servers : []
  const jobs = Array.isArray(state.jobs) ? state.jobs : []
  return {
    ok: true,
    platform: state.capabilities?.platform || '',
    projects: projects.map((project) => ({
      id: String(project.id || ''),
      name: String(project.name || ''),
      path: String(project.path || ''),
      kind: String(project.detected?.kind || ''),
      framework: String(project.detected?.framework || ''),
      port: Number(project.port) || 0,
      command: String(project.command || ''),
    })),
    servers: servers.map((server) => ({
      id: String(server.id || ''),
      path: String(server.path || ''),
      status: String(server.status || 'stopped'),
      url: String(server.url || ''),
      port: Number(server.port) || 0,
      command: String(server.command || ''),
      kind: String(server.kind || ''),
      framework: String(server.framework || ''),
      outputLast: typeof server.outputLast === 'string' ? server.outputLast : '',
      external: server.external === true,
      startedAt: Number(server.startedAt) || 0,
      exit: server.exit ?? null,
    })),
    jobs: jobs.slice(0, MAX_JOBS).map((job) => ({
      id: String(job.id || ''),
      projectId: String(job.projectId || ''),
      name: String(job.name || ''),
      kind: String(job.kind || ''),
      status: String(job.status || ''),
      phase: String(job.phase || ''),
      startedAt: Number(job.startedAt) || 0,
      finishedAt: Number(job.finishedAt) || 0,
      duration: Number(job.duration) || 0,
      exitCode: job.exitCode ?? null,
      output: clip(job.output),
      artifacts: Array.isArray(job.artifacts)
        ? job.artifacts.slice(0, 20).map((item) => ({
            name: String(item.name || ''),
            files: Number(item.files) || 0,
          }))
        : [],
    })),
  }
}

export function validateWorkbenchAction(input) {
  const body = input && typeof input === 'object' ? input : {}
  const action = String(body.action || '')
  const id = String(body.id || '').trim()
  if (!ALLOWED_ACTIONS.has(action)) throw workbenchError('不支持的设备操作', 400, 'bad_action')
  if (id === '') throw workbenchError('缺少项目 id', 400, 'bad_request')
  return { action, id }
}

export async function readWorkbenchState(proxy) {
  return compactWorkbenchState(await proxy.call('/state'))
}

export async function runWorkbenchAction(proxy, input) {
  const { action, id } = validateWorkbenchAction(input)
  if (action === 'build') {
    return proxy.call('/build', { method: 'POST', body: { id } })
  }
  if (action === 'start') {
    return proxy.call('/server', { method: 'POST', body: { action: 'start', id } })
  }
  if (action === 'stop') {
    return proxy.call('/server', { method: 'POST', body: { action: 'stop', id } })
  }
  // restart：先停再起；两步之间留一点时间让端口释放。
  await proxy.call('/server', { method: 'POST', body: { action: 'stop', id } })
  await new Promise((resolve) => setTimeout(resolve, 400))
  return proxy.call('/server', { method: 'POST', body: { action: 'start', id } })
}

export function readWorkbenchLogs(proxy, query = {}) {
  const params = new URLSearchParams()
  params.set('id', String(query.id || ''))
  if (query.from !== undefined && query.from !== '') params.set('from', String(query.from))
  if (query.generation !== undefined && query.generation !== '') params.set('generation', String(query.generation))
  if (query.cursor !== undefined && query.cursor !== '') params.set('cursor', String(query.cursor))
  return proxy.call(`/logs?${params.toString()}`)
}
