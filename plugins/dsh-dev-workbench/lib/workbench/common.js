import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { connect } from 'node:net'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { copyArtifact, restoreArtifacts } from './../artifacts.js'
import {  } from './../port-claim.js'
import { clip, SKIP_DIRS, str } from './../shared.js'
import {  } from './../detect.js'
/** 本插件占用的路由前缀；客户端与宿主共用同一份路径约定。 */
const PREFIX = '/dsh-dev-workbench'
/** POST 请求体上限：项目配置与通知文本都不该超过这个量级。 */
/** 单个项目保留的日志行数。 */
const LOG_RING = 500
/** 活动流保留条数（客户端还会再截断一次）。 */
const ACTIVITY_RING = 400
/** 单条活动文本的展示上限。 */
/** 子进程终止时的宽限期。 */
const GRACE_MS = 3000
/** 一次性发布命令的最长等待时间。 */
const COMMAND_TIMEOUT_MS = 5 * 60 * 1000
/** Jenkins 单次 HTTP 请求的超时：内网慢，但也不能无限等。 */
const JENKINS_TIMEOUT_MS = 15000
/** 排队最多等多久：80 x 1.5s = 2 分钟。 */
const JENKINS_QUEUE_TRIES = 80
/** 构建最多等多久：200 x 3s = 10 分钟。 */
const JENKINS_BUILD_TRIES = 200
/** 保留最近多少次构建结果。 */
const BUILD_RING = 20
/** 本地构建记录保留几条（和 Jenkins 的分开：一个是本机跑，一个是远端排队）。 */
const JOB_RING = 20
/** 部署记录保留几条。 */
const DEPLOY_RING = 20

const MODES = new Set(['normal', 'dev'])
/**
 * 把子进程吐出来的东西变成字符串。
 *
 * Windows 上 java / maven fork 出来的进程往往无视 chcp，照样按 GBK 写 stdout；
 * 一律按 UTF-8 解就会得到「ע붨ʱ」这种乱码。这里先严格试 UTF-8，
 * 解不开再按 GBK 解一次——GBK 字节几乎不可能同时是合法 UTF-8，所以判断很稳。
 */
function decodeText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value.toString !== 'function') return String(value == null ? '' : value)
  if (!Buffer.isBuffer(value)) return String(value)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  } catch {
    try {
      return new TextDecoder('gbk').decode(value)
    } catch {
      return value.toString('utf8')
    }
  }
}

/** 端口上有没有人在收连接：比解析日志、比按 pid 查 netstat 都可靠。 */
// 注意：probePort 在下面声明，函数声明会提升，这里调用是安全的。
/**
 * 起一个用完就走的短命令（比如 taskkill），不等它、不接管输出。
 * 用 node:child_process 直连，不经过宿主的 subprocess 服务：
 * 这里要的不是被托管的进程，而是一次性副作用。
 */
const ARTIFACT_DIRS = ['dist', 'build', 'out', 'target', '.next', '.output', 'release', 'coverage']

/**
 * 概览构建产物：目录里有多少文件、一共多大、最后一次改动是什么时候。
 *
 * 只用于“有没有东西、多新”的判断，所以限制深度与文件数（4000 个封顶），
 * 不遍历 node_modules 之类；返回按体积排序的前三项。
 */
async function artifactSummary(dir) {
  const found = []
  // 先认项目根下的产物目录，再看一层子目录（frontend/dist、web/build、backend/target 这类）。
  // 只看根目录的话，monorepo 风格的工程会“构建成功但没有产物”，快照与回滚就跟着失效。
  const bases = [dir]
  const top = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const item of top) {
    if (!item.isDirectory()) continue
    if (item.name.startsWith('.') || SKIP_DIRS.has(item.name)) continue
    bases.push(join(dir, item.name))
  }
  for (const base of bases) {
  for (const name of ARTIFACT_DIRS) {
    const target = join(base, name)
    const info = await stat(target).catch(() => null)
    if (!info) continue
    if (!info.isDirectory()) {
      found.push({ name, path: target, rel: relative(dir, target), files: 1, bytes: info.size, newest: info.mtimeMs })
      continue
    }
    let files = 0
    let bytes = 0
    let newest = info.mtimeMs
    const walk = async (current, depth) => {
      if (depth > 3 || files > 4000) return
      const list = await readdir(current, { withFileTypes: true }).catch(() => [])
      for (const item of list) {
        if (item.name.startsWith('.')) continue
        const full = join(current, item.name)
        if (item.isDirectory()) {
          await walk(full, depth + 1)
          continue
        }
        const meta = await stat(full).catch(() => null)
        if (!meta) continue
        files += 1
        bytes += meta.size
        if (meta.mtimeMs > newest) newest = meta.mtimeMs
      }
    }
    await walk(target, 1)
    found.push({ name, path: target, rel: relative(dir, target), files, bytes, newest })
  }
  }
  return found.sort((a, b) => b.bytes - a.bytes).slice(0, 3)
}

async function probeAnyHost(port) {
  // 同一个端口可能只挂在 127.0.0.1、::1 或 localhost 其中之一（vite 默认只监听 ::1）。
  // 只看一种地址会把“其实活着”的服务判成死了，所以三个都试。
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    if (await probePort(port, host)) return true
  }
  return false
}

async function probePort(port, host = '127.0.0.1') {
  return await new Promise((resolve) => {
    const socket = connect({ host, port })
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      try {
        socket.destroy()
      } catch {
        /* ignore */
      }
      resolve(value)
    }
    socket.setTimeout(800)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

// ---------------------------------------------------------------- 基础工具

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim()
  return join(homedir(), '.dsh')
}

function stateFile() {
  return join(dshHome(), 'dev-workbench', 'state.json')
}

function newProjectId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}



/**
 * 壳层可以给启动/构建注入项目环境，但只接受工作台自己会生成的那几项。
 * 这不是“信任边界”问题（渲染层本来就可信），而是防止一次误传把
 * NODE_OPTIONS 之类能执行代码的变量带进所有子进程。
 */
const INJECTABLE_ENV = new Set([
  'JAVA_HOME',
  'MAVEN_HOME',
  'MAVEN_OPTS',
  'MAVEN_ARGS',
  'GRADLE_USER_HOME',
  'NODE_HOME',
  'PATH',
])

function sanitizeEnv(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!INJECTABLE_ENV.has(key)) continue
    // PATH 天生比其它变量长（Windows 上限 32767），不能套用 8K 的正文上限。
    const limit = key === 'PATH' ? 32767 : 8192
    if (typeof raw !== 'string' || raw.length > limit || /[\0\r\n]/.test(raw)) continue
    result[key] = raw
  }
  return result
}

function num(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}


/**
 * 把一条宿主事件里的对象安全地压成一行可读文本。
 * 事件结构会随宿主版本演进，这里不假设字段一定存在。
 */
function describePayload(payload, keys) {
  if (!payload || typeof payload !== 'object') return ''
  for (const key of keys) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim()) return clip(value.trim(), 300)
  }
  return ''
}

// ---------------------------------------------------------------- 持久化

function blankState() {
  return {
    version: 2,
    mode: 'normal',
    activeProjectId: null,
    notify: { webhook: '', enabled: true },
    projects: [],
  }
}

/**
 * 工作项 = 一个文件夹（工作区）。
 *
 * 只有 path 是必填的：名字、启动命令、端口、git 远端、分支全部由 detectWorkspace()
 * 从磁盘上现读。用户手动填的字段一律当作「覆盖值」，留空就走自动探测——
 * 这样「选了文件夹就能用」，而不是先填一张表。
 */
/** 等一小会儿。轮询 Jenkins 用，避免把几十个请求瞬间打出去。 */
function delay(ms) {
  return new Promise((done) => setTimeout(done, ms))
}

/**
 * 发一个很小的 HTTP 请求，专门用来跟 Jenkins 说话。
 *
 * 不用全局 fetch 的原因有两条：
 *   1. 内网 Jenkins 常用自签证书，需要「只对这一类请求」关掉证书校验，而不是动进程级开关；
 *   2. fetch 不能可靠地设置超时，VPN 掉线时请求会一直挂着。
 */
function httpJson(target, options = {}) {
  const settings = options || {}
  return new Promise((resolvePromise, rejectPromise) => {
    let parsed
    try {
      parsed = new URL(String(target))
    } catch {
      rejectPromise(new Error(`地址不合法：${target}`))
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      rejectPromise(new Error(`只支持 http/https：${target}`))
      return
    }
    const send = parsed.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(
      {
        method: settings.method || 'GET',
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        headers: settings.headers || {},
        // 只对这一个请求生效：关掉证书校验是用户对内网 Jenkins 的显式选择。
        rejectUnauthorized: settings.insecure !== true,
        timeout: settings.timeoutMs || JENKINS_TIMEOUT_MS,
      },
      (response) => {
        const chunks = []
        let size = 0
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > 2 * 1024 * 1024) {
            response.destroy()
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          let json = null
          if (body) {
            try {
              json = JSON.parse(body)
            } catch {
              json = null
            }
          }
          resolvePromise({ status: response.statusCode || 0, headers: response.headers, body, json })
        })
      },
    )
    const seconds = Math.round((settings.timeoutMs || JENKINS_TIMEOUT_MS) / 1000)
    request.on('timeout', () => request.destroy(new Error(`Jenkins 没有在 ${seconds} 秒内响应`)))
    request.on('error', (error) => rejectPromise(error))
    request.end(settings.body || undefined)
  })
}

function jenkinsAuth(project) {
  if (!project.jenkinsUser || !project.jenkinsToken) return {}
  return {
    authorization: 'Basic ' + Buffer.from(`${project.jenkinsUser}:${project.jenkinsToken}`, 'utf8').toString('base64'),
  }
}

/** Jenkins 开了 CSRF 防护时要带 crumb；拿不到就照常发，让服务端自己报 403。 */
async function jenkinsCrumb(base, project, insecure) {
  try {
    const response = await httpJson(`${base}/crumbIssuer/api/json`, {
      headers: { accept: 'application/json', ...jenkinsAuth(project) },
      insecure,
    })
    const field = response.json && response.json.crumbRequestField
    const value = response.json && response.json.crumb
    if (response.status === 200 && field && value) return { [field]: value }
  } catch {
    // 没有 crumb 端点是正常的（很多实例直接放行 API Token）
  }
  return {}
}

function absoluteUrl(value, base) {
  const text = String(value || '').trim()
  if (!text) return ''
  try {
    return new URL(text, base).toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

/** 发布目标的类型白名单：与 /publish 的 target 取值一致。 */
const TARGET_TYPES = new Set(['jenkins', 'ssh-deploy', 'wsl-deploy', 'hbuilder'])

/**
 * 一个部署目标：同一项目可以有多套（dev/staging/prod），各自带自己的参数。
 * 字段留空就回落到项目级配置，所以旧项目不配目标也照常能部署。
 */
function normalizeTarget(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    id: str(source.id) || 'tg-' + Math.random().toString(36).slice(2, 8),
    name: str(source.name).trim(),
    env: str(source.env).trim() || 'dev',
    type: TARGET_TYPES.has(str(source.type)) ? str(source.type) : 'wsl-deploy',
    jenkinsUrl: str(source.jenkinsUrl).trim(),
    jenkinsJob: str(source.jenkinsJob).trim(),
    insecure: source.insecure === true,
    sshHost: str(source.sshHost).trim(),
    sshUser: str(source.sshUser).trim(),
    sshPort: num(source.sshPort, 0),
    sshKeyPath: str(source.sshKeyPath).trim(),
    command: str(source.command).trim(),
  }
}

/** 目标的参数优先，留空的回落到项目级字段；返回一份可以直接交给 runPublish 的 project。 */
function mergeTarget(project, target) {
  const merged = { ...project }
  for (const key of ['jenkinsUrl', 'jenkinsJob', 'sshHost', 'sshUser', 'sshKeyPath']) {
    if (target[key]) merged[key] = target[key]
  }
  if (target.sshPort) merged.sshPort = target.sshPort
  if (target.insecure === true) merged.jenkinsInsecure = true
  if (target.command) {
    if (target.type === 'hbuilder') merged.hbuilderCommand = target.command
    else if (target.type === 'ssh-deploy') merged.sshCommand = target.command
    else merged.deployCommand = target.command
  }
  return merged
}

// ---------------------------------------------------------------- 产物快照（回滚用）

/** 每个项目最多留几份产物快照：多了会把磁盘吃满。 */
const ARTIFACT_RING = 3

function artifactRoot() {
  return join(dshHome(), 'dev-workbench', 'artifacts')
}

/** 快照按项目路径分目录：删掉项目记录再点回来，旧快照还能用。 */
function artifactKey(projectPath) {
  return String(projectPath || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(-80)
}

/** 构建成功后把产物目录复制进快照区并写 manifest；超过保留数就删最旧的一份。 */
async function saveArtifactSnapshot(projectPath, artifacts) {
  const key = artifactKey(projectPath)
  if (!key || !artifacts.length) return null
  const root = join(artifactRoot(), key)
  const id = 'snap-' + randomUUID()
  const dir = join(root, id)
  await mkdir(dir, { recursive: true })
  const saved = []
  for (const item of artifacts) {
    try {
      const rel = item.rel || item.name
      await mkdir(dirname(join(dir, rel)), { recursive: true })
      const counts = await copyArtifact(join(projectPath, rel), join(dir, rel))
      saved.push({ name: item.name, rel, verified: true, ...counts })
    } catch {
      // 某个产物目录复制失败不该挡住构建，跳过这一项
    }
  }
  if (!saved.length) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return null
  }
  const manifest = {
    id,
    at: Date.now(),
    dirs: saved,
    files: saved.reduce((sum, item) => sum + item.files, 0),
    bytes: saved.reduce((sum, item) => sum + item.bytes, 0),
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  const list = await listArtifactSnapshots(projectPath)
  for (const extra of list.slice(ARTIFACT_RING)) {
    await rm(join(root, extra.id), { recursive: true, force: true }).catch(() => {})
  }
  return manifest
}

async function listArtifactSnapshots(projectPath) {
  const key = artifactKey(projectPath)
  if (!key) return []
  const root = join(artifactRoot(), key)
  let names = []
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const list = []
  for (const name of names) {
    try {
      const manifest = JSON.parse(await readFile(join(root, name, 'manifest.json'), 'utf8'))
      manifest.id = name
      list.push(manifest)
    } catch {
      // 没有 manifest 的目录是半成品，忽略
    }
  }
  return list.sort((left, right) => right.at - left.at)
}

/** 把快照里的产物目录盖回项目；回滚时先做这一步，再用产物去部署。 */
async function restoreArtifactSnapshot(projectPath, manifest) {
  const dir = join(artifactRoot(), artifactKey(projectPath), manifest.id)
  await restoreArtifacts(projectPath, dir, manifest.dirs, ARTIFACT_DIRS)
}

function normalizeProject(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    id: str(source.id) || newProjectId(),
    path: str(source.path).trim(),
    name: str(source.name).trim(),
    shell: ['cmd', 'powershell', 'wsl'].includes(source.shell) ? source.shell : 'cmd',
    devCommand: str(source.devCommand).trim(),
    buildCommand: str(source.buildCommand).trim(),
    testCommand: str(source.testCommand).trim(),
    // 运行配置：命令留空就走自动识别；安装命令留空就用包管理器默认的 install。
    installCommand: str(source.installCommand).trim(),
    // 只对 node 项目有意义：node_modules 不在时先装依赖再启动。默认打开。
    autoInstall: source.autoInstall === false ? false : true,
    envText: str(source.envText),
    port: num(source.port, 0),
    previewUrl: str(source.previewUrl).trim(),
    jenkinsUrl: str(source.jenkinsUrl).trim(),
    jenkinsJob: str(source.jenkinsJob).trim(),
    jenkinsUser: str(source.jenkinsUser).trim(),
    jenkinsToken: str(source.jenkinsToken).trim(),
    deployCommand: str(source.deployCommand).trim(),
    hbuilderCommand: str(source.hbuilderCommand).trim(),
    // 远程 Jenkins：自签证书常见，允许按项目忽略校验（只影响这一条请求）
    jenkinsInsecure: source.jenkinsInsecure === true,
    // 远程部署（SSH）：密钥路径留空就用 ssh-agent / 默认密钥
    sshHost: str(source.sshHost).trim(),
    sshUser: str(source.sshUser).trim(),
    sshPort: num(source.sshPort, 0),
    sshKeyPath: str(source.sshKeyPath).trim(),
    sshCommand: str(source.sshCommand).trim(),
    targets: Array.isArray(source.targets) ? source.targets.map(normalizeTarget) : [],
    createdAt: num(source.createdAt, Date.now()),
    updatedAt: num(source.updatedAt, Date.now()),
  }
}

function normalizeState(raw) {
  const base = blankState()
  if (!raw || typeof raw !== 'object') return base
  const projects = Array.isArray(raw.projects) ? raw.projects.map(normalizeProject).filter((item) => item.path) : []
  // 旧版本没有 activeProjectId 指向的第一项时，界面会自己回退到第一项，这里不用补。
  return {
    version: 2,
    mode: MODES.has(raw.mode) ? raw.mode : 'normal',
    activeProjectId: str(raw.activeProjectId) || null,
    notify: {
      webhook: str(raw.notify && raw.notify.webhook).trim(),
      enabled: raw.notify && raw.notify.enabled === false ? false : true,
    },
    projects,
  }
}


// ---------------------------------------------------------------- 工作台

function previewUrlOf(project) {
  if (project.previewUrl) return project.previewUrl
  if (project.port) return `http://127.0.0.1:${project.port}/`
  return ''
}

function publishLabel(target) {
  switch (target) {
    case 'git-push':
      return 'Gitee 推送'
    case 'jenkins':
      return 'Jenkins 构建'
    case 'wsl-deploy':
      return 'WSL 部署'
    case 'ssh-deploy':
      return '远程部署（SSH）'
    case 'hbuilder':
      return 'HBuilderX 打包'
    default:
      return String(target)
  }
}

/**
 * 把用户填的一行命令交给对应 shell。
 * 之所以不自己拆 argv：项目里的启动命令常常带管道、环境变量前缀，只有 shell 才认；
 * 而 argv 直传会让 `pnpm dev` 在 Windows 上找不到 .cmd 包装器。
 */
/**
 * 端口真的在收连接之后，决定 iframe 里该填哪个地址。
 *
 * 为什么要挑：vite / next 默认只绑 localhost（在 Windows 上通常是 ::1），
 * 这时 `http://127.0.0.1:PORT/` 是连不上的——面板里就是一个白框。
 * 先试 IPv4，再试 IPv6，最后回退 localhost（交给系统解析）。
 */
async function urlForPort(port, fallback) {
  if (!port) return fallback || ''
  if (await probePort(port, '127.0.0.1')) return `http://127.0.0.1:${port}/`
  if (await probePort(port, '::1')) return `http://localhost:${port}/`
  if (await probePort(port, 'localhost')) return `http://localhost:${port}/`
  return fallback || `http://127.0.0.1:${port}/`
}

/**
 * 把一条简单命令拆成 argv 数组（支持引号包起来的路径）。
 *
 * 为什么要拆：Windows 上 `"C:\…\python.exe" -m uvicorn …` 交给 `cmd /c`
 * 时，cmd 会把整段当成程序名，报“不是内部或外部命令”。而 npm/pnpm 是 .cmd，
 * 必须经过 shell，所以这里只对“第一个词是真实存在的 .exe”时才直接起进程。
 */
function splitCommand(command) {
  const parts = []
  let current = ''
  let quote = ''
  for (const ch of String(command)) {
    if (quote) {
      if (ch === quote) quote = ''
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (current) parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current) parts.push(current)
  return parts
}

function shellArgv(command, shell, cwd) {
  if (process.platform === 'win32') {
    if (shell === 'wsl') return ['wsl.exe', '--cd', cwd, '--', 'bash', '-lc', command]
    if (shell === 'powershell') return ['powershell.exe', '-NoLogo', '-NoProfile', '-Command', command]
    // cmd 默认用系统代码页（中文机器是 GBK），子进程按它编码输出，面板按 UTF-8 解就是乱码。
    // 先切到 65001 再跑真正的命令：python、java、npm 都会跟着输出 UTF-8。
    return ['cmd.exe', '/d', '/s', '/c', `chcp 65001 >nul & ${command}`]
  }
  return ['/bin/sh', '-lc', command]
}

function hostOf(url) {
  try {
    return new URL(String(url)).host
  } catch {
    return ''
  }
}

/** 事件时间：不同宿主版本字段名不同，统一成毫秒。 */
function eventTime(event) {
  const raw = event && (event.at ?? event.time ?? event.timestamp)
  if (typeof raw === 'number') return raw < 1e12 ? raw * 1000 : raw
  if (typeof raw === 'string') return Date.parse(raw) || 0
  return 0
}

function userMessageText(data) {
  const source = data && typeof data === 'object' ? data : {}
  const message = source.message && typeof source.message === 'object' ? source.message : {}
  const blocks = Array.isArray(message.content)
    ? message.content
    : Array.isArray(source.content)
      ? source.content
      : []
  const text = blocks
    .filter((block) => block && block.type === 'text')
    .map((block) => str(block.text))
    .join('\n')
    .trim()
  const fallback = str(source.text) || str(message.text) || (typeof source.content === 'string' ? str(source.content) : '') || str(source.prompt)
  const detail = text || fallback
  // 宿主会在两轮之间塞入时间采样、记忆页面、审批策略变更等系统提示，它们也走 user/message；
  // 过程流是给用户看「我说了什么」的，这类内部提示不进去（否则一轮里会冒出整页记忆索引）。
  if (
    !detail ||
    /^Time sampled while preparing turn\b/.test(detail) ||
    /^The working directory changed from\b/.test(detail) ||
    /^<system-reminder>/.test(detail) ||
    /^<hindsight_(?:pages|page_refresh)>/.test(detail) ||
    /^The user changed the approval policy\b/.test(detail)
  ) {
    return ''
  }
  return detail
}

/** 会话摘要只取对话正文；工具/推理/系统事件不参与，避免标题下面是一串命令。 */
function eventText(event) {
  if (!event || typeof event !== 'object') return ''
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  if (event.type === 'user/message') return userMessageText(data)
  if (event.type !== 'assistant/message') return ''
  const message = data.message && typeof data.message === 'object' ? data.message : {}
  const blocks = Array.isArray(message.content) ? message.content : []
  return blocks
    .filter((block) => block && block.type === 'text')
    .map((block) => str(block.text))
    .join('\n')
    .trim()
}

/** 压成单行并截到列表能显示的长度；调用方只拿它做摘要。 */
function cleanSummary(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

function previewArgs(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return clip(raw, 500)
  }
  if (!parsed || typeof parsed !== 'object') return clip(raw, 500)
  for (const key of ['file_path', 'path', 'command', 'pattern', 'description', 'prompt', 'query', 'url', 'cmd']) {
    const value = parsed[key]
    if (typeof value === 'string' && value.trim()) return clip(value.trim(), 600)
  }
  for (const value of Object.values(parsed)) {
    if (typeof value === 'string' && value.trim()) return clip(value.trim(), 600)
  }
  return clip(raw, 300)
}

function lastLines(text, count) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.slice(-count).join('\n')
}

function safeJson(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}


async function listDirectories(target) {
  const entries = await readdir(target, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, path: join(target, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 400)
}

/** 盘符只在 Windows 有意义；缓存 10 秒，避免每次点开选择器都去探 26 个根。 */
let rootsCache = { at: 0, value: [] }
async function listRoots() {
  if (process.platform !== 'win32') return [{ name: '/', path: '/' }]
  if (Date.now() - rootsCache.at < 10_000) return rootsCache.value
  const roots = []
  // 顺序按常见程度排，C/D 打头，剩下的按字母走。
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZAB') {
    const target = `${letter}:\\`
    const info = await stat(target).catch(() => null)
    if (info && info.isDirectory()) roots.push({ name: `${letter}:`, path: target })
  }
  rootsCache = { at: Date.now(), value: roots }
  return roots
}

/**
 * 面包屑：从根一路到当前目录。
 * 只给 parent 的话，用户在 C:\ 就回不去了，也换不到 D:\ —— 那正是选不到别的盘的原因。
 */
function crumbsOf(target) {
  const crumbs = []
  let current = resolve(target)
  for (;;) {
    const parent = dirname(current)
    const name = parent === current ? current : basename(current) || current
    crumbs.unshift({ name, path: current })
    if (parent === current) break
    current = parent
  }
  return crumbs
}

/**
 * 项目地图：把目录读成一棵浅树。
 * 只做「看得懂」这一件事——跳过依赖/构建产物目录，每层限条数，
 * 探不到权限就当成空目录（用户的某些文件夹会有 ACL 限制）。
 */

// 纯函数导出给插件测试用；运行时不依赖这些名字。
export { decodeText, artifactSummary, probeAnyHost, probePort, dshHome, stateFile, newProjectId, sanitizeEnv, num, describePayload, blankState, delay, httpJson, jenkinsAuth, jenkinsCrumb, absoluteUrl, normalizeTarget, mergeTarget, artifactRoot, artifactKey, saveArtifactSnapshot, listArtifactSnapshots, restoreArtifactSnapshot, normalizeProject, normalizeState, previewUrlOf, publishLabel, urlForPort, splitCommand, shellArgv, hostOf, eventTime, userMessageText, eventText, cleanSummary, previewArgs, lastLines, safeJson, listDirectories, listRoots, crumbsOf, PREFIX, LOG_RING, ACTIVITY_RING, GRACE_MS, COMMAND_TIMEOUT_MS, JENKINS_TIMEOUT_MS, JENKINS_QUEUE_TRIES, JENKINS_BUILD_TRIES, BUILD_RING, JOB_RING, DEPLOY_RING, MODES, ARTIFACT_DIRS, INJECTABLE_ENV, TARGET_TYPES, ARTIFACT_RING }
