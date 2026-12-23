// 多服务项目（Spring Cloud）的运行编排。
//
// 一个 RuoYi-Cloud 式工程 = 7 个 Spring Boot 模块 + Nacos/MySQL/Redis 等基础设施。
// 这些模块共用同一个工作区：不能简单沿用「一个项目一条命令」的模型——那只能启动
// 其中一个模块，而且「启动」按钮无法表达“现在到底起来了几个服务”。
//
// 这里的做法：
//   · 每个服务一条独立子进程，记录在 this.servers 里，key 为 `<projectId>::<serviceKey>`；
//     key 带项目前缀，既不污染 listServers（只遍历 projects），又能复用日志读取、
//     单条进程终止这些基础设施。
//   · 项目级状态由 serverState(id) 聚合：status/url/services/infra 一次返回给界面。
//   · 「全部启动」串行：基础设施不归工作台启动（Docker 可能没装/没开），
//     只探测端口；应用服务按 auth → 业务 → 监控 → 网关 的顺序逐个拉起，
//     前一个没 ready 就等，避免启动即失败的连锁报错。

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { clip, readTextSafe, stripAnsi } from '../shared.js'
import { canClaimPort, shouldAdoptExternalPort } from '../port-claim.js'
import { loggedPortOf } from '../log-port.js'
import { listeningPorts } from '../listen-ports.js'
import {
  clearBuildStamp,
  mavenRepoOf,
  parseModules,
  planSpringInstall,
  readBuildStamp,
  runModuleOf,
  writeBuildStamp,
} from '../maven-plan.js'
import { decodeText, probeAnyHost, urlForPort, LOG_RING, GRACE_MS } from './common.js'

/** 首次构建/启动一个 Spring Boot 服务可能很久；等待就绪的上限与单服务保持一致。 */
const SERVICE_READY_TIMEOUT_MS = 30 * 60_000
const SERVICE_PORT_DEADLINE_MS = 30 * 60_000
const STARTUP_LOG_RE = /Started\s+\S*Application|启动成功|Ready in \d|Listening on/i

/** 聚合状态里每个服务的展示字段。 */
function serviceState(entry) {
  return {
    key: entry.serviceKey,
    name: entry.serviceName,
    group: entry.serviceGroup || '',
    status: entry.status,
    port: entry.port || 0,
    url: entry.url || '',
    pid: entry.pid || 0,
    startedAt: entry.startedAt || 0,
    exit: entry.exit || null,
    outputLast: lastLineOf(entry),
  }
}

function lastLineOf(entry) {
  const logs = Array.isArray(entry.logs) ? entry.logs : []
  for (let index = logs.length - 1; index >= 0 && index > logs.length - 30; index -= 1) {
    const text = stripAnsi(String(logs[index]?.text || '')).replace(/\r/g, '').trim()
    if (!text || text.startsWith('[workbench]')) continue
    return clip(text, 160)
  }
  return null
}

function aggregateOf(id) {
  const ids = [...this.servers.keys()].filter((key) => key.startsWith(`${id}::`))
  if (!ids.length) return null
  const services = ids.map((key) => serviceState(this.servers.get(key))).filter(Boolean)
  const running = services.filter((item) => item.status === 'running')
  const starting = services.some((item) => item.status === 'starting')
  const status = starting ? 'starting' : running.length ? 'running' : 'exited'
  // 预览优先打开网关：Spring Cloud 下各业务服务只暴露 API，网关才是可用的入口。
  // 网关按服务分组找，不用 project.port——聚合工程的根端口在子模块加齐后可能是旧值。
  const gateway = services.find((item) => item.group === '网关')
  const primary =
    (gateway && running.find((item) => item.key === gateway.key)) ||
    running[0] ||
    gateway ||
    services[0]
  return {
    status,
    // 预览优先取已就绪且带 URL 的服务；没有就留空，界面回落到探测端口。
    url: primary ? primary.url : '',
    port: primary ? primary.port : 0,
    startedAt: Math.min(...services.map((item) => item.startedAt || Date.now())),
    services,
    infra: (this.serviceInfra && this.serviceInfra.get(id)) || [],
    outputLast: services.find((item) => item.outputLast)?.outputLast || null,
  }
}

function serviceRunId(projectId, serviceKey) {
  return `${projectId}::${serviceKey}`
}

function isActive(entry) {
  return Boolean(entry) && (entry.status === 'starting' || entry.status === 'running' || entry.status === 'installing')
}

async function catalogOf(id) {
  const project = this.project(id)
  if (!project) throw new Error('项目不存在')
  const resolved = await this.resolveProject(project)
  const services = (resolved.detected && resolved.detected.services) || []
  const infra = (resolved.detected && resolved.detected.infra) || []
  return { project, resolved, services, infra }
}

/**
 * 启动单个服务；返回它的运行 id（组合 key），失败直接抛给 HTTP 层。
 * 解析项目/依赖是异步的，这里同步占位并复用同一个启动 Promise，
 * 防止双击或「全部启动 + 手动点启动」同时通过 isActive 检查后 spawn 两次。
 */
export function startService(id, serviceKey, extraEnv = {}) {
  const runId = serviceRunId(id, serviceKey)
  const pending = this.serviceLaunches instanceof Map ? this.serviceLaunches.get(runId) : null
  if (pending) return pending
  const existing = this.servers.get(runId)
  if (isActive(existing)) return Promise.resolve(runId)
  if (!(this.serviceLaunches instanceof Map)) this.serviceLaunches = new Map()
  const task = launchService.call(this, id, serviceKey, extraEnv)
  const tracked = task.finally(() => {
    if (this.serviceLaunches instanceof Map && this.serviceLaunches.get(runId) === tracked) {
      this.serviceLaunches.delete(runId)
    }
  })
  this.serviceLaunches.set(runId, tracked)
  return tracked
}

async function launchService(id, serviceKey, extraEnv = {}) {
  const project = this.project(id)
  if (!project) throw new Error('项目不存在')
  if (this.buildLocks instanceof Set && this.buildLocks.has(project.path)) {
    throw new Error('这个项目正在构建或执行 Maven 任务，请等它结束再启动服务')
  }
  const resolved = await this.resolveProject(project)
  const services = (resolved.detected && resolved.detected.services) || []
  const service = services.find((item) => item.key === serviceKey)
  if (!service) throw new Error('没有找到这个服务')
  const runId = serviceRunId(id, serviceKey)
  const existing = this.servers.get(runId)
  if (isActive(existing)) return runId

  const subprocess = this.ctx.get('subprocess')
  if (!subprocess || typeof subprocess.spawn !== 'function') {
    throw new Error('宿主没有提供 subprocess 服务，无法启动本地服务')
  }
  // 多服务工程的单服务启动同样要先安装改动过的兄弟模块：`mvn -pl app spring-boot:run`
  // 只会编译 app，依赖模块仍从本地仓库取上一次的 jar；不先 install 就会加载旧功能。
  let launchCommand = service.command
  let mavenRoot = ''
  let mavenStamp = null
  const mavenRepo = mavenRepoOf(extraEnv)
  if (runModuleOf(service.command)) {
    const pom = await readTextSafe(resolve(project.path, 'pom.xml'))
    const plan = await planSpringInstall({
      root: project.path,
      command: service.command,
      modules: parseModules(pom),
      stamp: await readBuildStamp(project.path, { repo: mavenRepo }),
    })
    if (plan.needed) {
      launchCommand = [
        'echo [workbench] build',
        plan.command,
        'echo [workbench] run',
        service.command,
      ].join(' && ')
    }
    mavenRoot = project.path
    mavenStamp = plan.stamp
  }
  const spec = await this.argvOf(launchCommand, resolved.shell || project.shell || 'cmd', project.path)
  const env = { ...process.env, ...this.envOf(project), ...extraEnv }
  const wantedPort = service.port || 0
  const portOpenBefore = wantedPort ? await probeAnyHost(wantedPort) : false
  const listenBefore = await listeningPorts()
  const startedAt = Date.now()
  const handle = subprocess.spawn({
    argv: spec.argv,
    cwd: project.path,
    env,
    stdio: { stdin: spec.input ? { data: spec.input } : 'ignore', stdout: 'pipe', stderr: 'pipe' },
    graceMs: GRACE_MS,
  })
  const entry = {
    handle,
    projectId: id,
    serviceKey,
    serviceName: service.name,
    serviceGroup: service.group || '',
    path: project.path,
    status: 'starting',
    url: '',
    port: wantedPort,
    portHint: wantedPort,
    initialPortOpen: portOpenBefore,
    portReleased: false,
    external: false,
    startupSeen: false,
    listenBefore,
    startedAt,
    pid: handle.pid || 0,
    logs: [],
    logSequence: 0,
    logGeneration: randomUUID(),
    command: launchCommand,
    kind: 'java',
    framework: 'spring',
    mavenRoot,
    mavenStamp,
    phase: launchCommand === service.command ? 'run' : 'build',
    runStartedAt: launchCommand === service.command ? startedAt : 0,
    phases: launchCommand === service.command ? [] : ['build', 'run'],
    exit: null,
  }
  this.servers.set(runId, entry)
  if (mavenRoot && mavenStamp) void writeBuildStamp(mavenRoot, mavenStamp, { repo: mavenRepo })

  const collect = (chunk) => appendServiceLog.call(this, runId, chunk)
  if (handle.stdout && typeof handle.stdout.on === 'function') handle.stdout.on('data', collect)
  if (handle.stderr && typeof handle.stderr.on === 'function') handle.stderr.on('data', collect)
  void Promise.resolve(handle.done)
    .catch(() => ({ exitCode: null }))
    .then((outcome) => {
      const exitCode = outcome && typeof outcome.exitCode === 'number' ? outcome.exitCode : null
      if (entry.mavenRoot && exitCode !== 0) {
        void clearBuildStamp(entry.mavenRoot)
      }
      // 旧进程在新实例启动后迟到退出时，不要改掉新条目的状态。
      if (this.servers.get(runId) !== entry) return
      // 进程自己退出：只改状态，不删日志——面板还要让人看到失败原因。
      entry.handle = null
      entry.status = 'exited'
      entry.exit = {
        code: exitCode,
        signal: (outcome && outcome.signal) || '',
        at: Date.now(),
      }
      this.broadcastService(id)
    })

  // 端口/启动日志就绪探测：Spring Boot 没有统一的启动完成输出，端口与日志互为兜底。
  watchServicePort.call(this, id, runId, entry)
  this.pushActivity({ kind: 'process', projectId: id, title: `启动服务「${service.name}」`, detail: launchCommand })
  this.broadcastService(id)
  return runId
}

function appendServiceLog(runId, chunk) {
  const entry = this.servers.get(runId)
  if (!entry) return
  const text = decodeText(chunk)
  if (!text) return
  for (const line of stripAnsi(text).split(/\r?\n/)) {
    if (!line) continue
    entry.logSequence += 1
    entry.logs.push({ t: Date.now(), text: line.length > 2000 ? line.slice(0, 2000) : line })
    if (line.includes('[workbench] build')) entry.phase = 'build'
    else if (line.includes('[workbench] run')) {
      entry.phase = 'run'
      entry.runStartedAt = Date.now()
    }
    if (!entry.startupSeen && STARTUP_LOG_RE.test(line)) entry.startupSeen = true
    const claim = loggedPortOf(line)
    if (claim) void claimServicePort.call(this, entry.projectId, runId, entry, claim.port)
  }
  if (entry.logs.length > LOG_RING) entry.logs.splice(0, entry.logs.length - LOG_RING)
}

/** 日志里出现端口时认领本次启动的端口，避免端口配置猜错时永远停在启动中。 */
async function claimServicePort(id, runId, entry, port) {
  if (!(port > 0 && port < 65536)) return false
  if (this.servers.get(runId) !== entry) return false
  if (entry.status !== 'starting' && !(entry.status === 'running' && !entry.port)) return false
  const reachable = await probeAnyHost(port)
  if (!reachable || this.servers.get(runId) !== entry) return false
  if (entry.status !== 'starting' && !(entry.status === 'running' && !entry.port)) return false
  const claimable = canClaimPort({
    initialPortOpen: Boolean(entry.initialPortOpen),
    portReleased: Boolean(entry.portReleased),
    portHint: entry.portHint || 0,
    port,
    childAlive: Boolean(entry.handle),
    status: entry.status,
  })
  if (!claimable) return false
  const ownedByOther = Array.from(this.servers.entries()).some(
    ([otherId, other]) => otherId !== runId && other.port === port && isActive(other),
  )
  if (ownedByOther) return false
  entry.port = port
  entry.url = await urlForPort(port, entry.url)
  entry.status = 'running'
  this.broadcastService(id)
  return true
}

async function claimServiceDiscoveredPort(id, runId, entry) {
  const before = entry.listenBefore
  if (!before || !(before instanceof Set)) return false
  const current = await listeningPorts()
  if (!current) return false
  const candidates = Array.from(current)
    .filter((port) => !before.has(port) && port !== entry.portHint && port >= 1024)
    .sort((left, right) => left - right)
  for (const port of candidates) {
    if (this.servers.get(runId) !== entry || entry.status !== 'starting') return false
    if (!(await probeAnyHost(port))) continue
    const ownedByOther = Array.from(this.servers.entries()).some(
      ([otherId, other]) => otherId !== runId && other.port === port && isActive(other),
    )
    if (ownedByOther) continue
    entry.port = port
    entry.url = await urlForPort(port, entry.url)
    entry.status = 'running'
    entry.discovered = true
    this.broadcastService(id)
    return true
  }
  return false
}

function watchServicePort(id, runId, entry) {
  const wanted = entry.portHint || 0
  const deadline = Date.now() + SERVICE_PORT_DEADLINE_MS
  let attempt = 0
  const watch = async () => {
    while (true) {
      if (this.servers.get(runId) !== entry || entry.status !== 'starting') return
      if (Date.now() > deadline) return
      if (wanted) {
        const reachable = await probeAnyHost(wanted)
        if (this.servers.get(runId) !== entry || entry.status !== 'starting') return
        if (entry.initialPortOpen && !entry.portReleased) {
          if (!reachable) {
            entry.portReleased = true
          } else if (
            shouldAdoptExternalPort({
              initialPortOpen: entry.initialPortOpen,
              portReleased: entry.portReleased,
              reachable,
              childAlive: Boolean(entry.handle),
              waitedMs: Date.now() - entry.startedAt,
            })
          ) {
            entry.external = true
            entry.port = wanted
            entry.url = await urlForPort(wanted, entry.url)
            entry.status = 'running'
            this.broadcastService(id)
            return
          }
        } else if (reachable) {
          const claimable = canClaimPort({
            initialPortOpen: Boolean(entry.initialPortOpen),
            portReleased: Boolean(entry.portReleased),
            portHint: entry.portHint || wanted,
            port: wanted,
            childAlive: Boolean(entry.handle),
            status: entry.status,
          })
          const takenByOther = Array.from(this.servers.entries()).some(
            ([otherId, other]) => otherId !== runId && other.port === wanted && isActive(other),
          )
          if (claimable && !takenByOther) {
            entry.port = wanted
            entry.url = await urlForPort(wanted, entry.url)
            entry.status = 'running'
            this.broadcastService(id)
            return
          }
        }
      }
      // 端口没配置或被 profile / Nacos 配置覆盖时，用日志里的启动端口和新出现的监听端口兜底。
      if (entry.startupSeen && entry.listenBefore && attempt % 3 === 0) {
        if (await claimServiceDiscoveredPort.call(this, id, runId, entry)) return
      }
      if (!wanted && entry.handle && entry.status === 'starting') {
        if (entry.startupSeen) {
          entry.status = 'running'
          this.broadcastService(id)
          return
        }
        if (entry.runStartedAt && Date.now() - entry.runStartedAt >= 3000) {
          entry.status = 'running'
          this.broadcastService(id)
          return
        }
      }
      attempt += 1
      await new Promise((resolveSleep) => {
        const timer = setTimeout(resolveSleep, 1500)
        if (typeof timer.unref === 'function') timer.unref()
      })
    }
  }
  void watch()
}

/** 停止单个服务（组合 key 复用服务器的终止逻辑）。 */
export async function stopService(id, serviceKey) {
  const runId = serviceRunId(id, serviceKey)
  await this.stopServer(runId)
  this.broadcastService(id)
  return true
}

/**
 * 全部启动：立即返回当前聚合状态，真正的拉起在后台串行进行。
 * 不阻塞 HTTP 的原因：7 个 Spring Boot 服务逐个 ready 可能要几分钟，
 * 界面要看的是“谁起来了 / 谁在启动中”，而不是一个转圈到超时的请求。
 */
export function startAllServices(id, extraEnv = {}) {
  if (!this.serviceOps) this.serviceOps = new Map()
  if (!this.serviceOps.has(id)) {
    // 取消标记挂在 ops 上：stopAll 之后后台串行循环必须立刻停下，
    // 否则用户点了「停止全部」，循环还会继续把后面的服务拉起来。
    const op = { cancelled: false }
    this.serviceOps.set(id, op)
    void (async () => {
      const launched = []
      try {
        const { project, services, infra } = await catalogOf.call(this, id)
        if (this.buildLocks instanceof Set && this.buildLocks.has(project.path)) {
          throw new Error('这个项目正在构建或执行 Maven 任务，请等它结束再启动服务')
        }
        await probeInfra.call(this, id, infra)
        for (const service of services) {
          if (op.cancelled) return
          const runId = serviceRunId(id, service.key)
          if (isActive(this.servers.get(runId))) continue
          await this.startService(id, service.key, extraEnv)
          // 启动过程中用户点了停止/退出：刚起来的这个也要收掉，不能再被后台循环留下。
          if (op.cancelled) {
            if (typeof this.stopService === 'function') await this.stopService(id, service.key).catch(() => true)
            else await this.stopServer(runId).catch(() => true)
            return
          }
          launched.push(runId)
          const outcome = await waitServiceRun.call(this, runId, SERVICE_READY_TIMEOUT_MS)
          // 进程已经退出就是失败：继续往下拉只会得到一串同样的报错。
          if (outcome === 'exited' || outcome === 'missing') {
            throw new Error(`${service.name || service.key} 启动失败，已停止其余服务`)
          }
          // timeout 不算失败：有些服务不监听端口（消费者/定时任务），等满一轮就继续。
        }
      } catch (error) {
        if (!op.cancelled) {
          this.pushActivity({ kind: 'error', projectId: id, title: '多服务启动中断', detail: String(error && error.message ? error.message : error) })
          // 停掉本次拉起、但还没退出的其它服务；失败的那一个保留在列表里，
          // 用户才能在面板里看到「已退出 + 日志」。不碰之前就已经在运行的服务。
          const failed = launched[launched.length - 1]
          for (const runId of launched) {
            if (runId === failed) continue
            await this.stopServer(runId).catch(() => true)
          }
        }
      } finally {
        this.serviceOps.delete(id)
        this.broadcastService(id)
      }
    })()
  }
  return this.serverState(id)
}

export async function stopAllServices(id) {
  const op = this.serviceOps && this.serviceOps.get(id)
  if (op) op.cancelled = true
  const ids = [...this.servers.keys()].filter((key) => key.startsWith(`${id}::`))
  await Promise.all(ids.map((key) => this.stopServer(key).catch(() => true)))
  this.broadcastService(id)
  return true
}

/** 基础设施状态：只探测端口，不尝试启动 Docker。 */
export async function probeInfra(id, infra) {
  let list = infra
  if (!list) {
    const { infra: detected } = await catalogOf.call(this, id)
    list = detected
  }
  const result = []
  for (const item of list) {
    const running = item.port ? await probeAnyHost(item.port) : false
    result.push({ key: item.key, name: item.name, kind: item.kind, port: item.port, running })
  }
  if (!this.serviceInfra) this.serviceInfra = new Map()
  this.serviceInfra.set(id, result)
  return result
}

function waitServiceRun(runId, timeoutMs) {
  const started = Date.now()
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const entry = this.servers.get(runId)
      if (!entry) {
        clearInterval(timer)
        resolve('missing')
        return
      }
      if (entry.status === 'running' || entry.status === 'exited') {
        clearInterval(timer)
        resolve(entry.status)
        return
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        resolve('timeout')
      }
    }, 700)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

/** 聚合广播：界面只用项目 id 消费，不关心组合 key。 */
export function broadcastService(id) {
  this.broadcast({ type: 'server', server: this.serverState(id) })
}

export const serviceMethods = {
  startService,
  stopService,
  startAllServices,
  stopAllServices,
  probeInfra,
  broadcastService,
  serviceAggregateOf: aggregateOf,
  hasActiveServiceRuns(id) {
    if (this.serviceLaunches instanceof Map) {
      for (const key of this.serviceLaunches.keys()) {
        if (key.startsWith(`${id}::`)) return true
      }
    }
    if (isActive(this.servers.get(id))) return true
    for (const [key, entry] of this.servers) {
      if (key.startsWith(`${id}::`) && isActive(entry)) return true
    }
    return false
  },
  hasServiceRuns(id) {
    return [...this.servers.keys()].some((key) => key.startsWith(`${id}::`))
  },
}
