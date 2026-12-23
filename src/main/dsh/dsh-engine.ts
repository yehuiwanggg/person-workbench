import { app } from 'electron'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DshModelSync } from './dsh-model-sync'
import { parseDshUrl } from '../../shared/dsh-url'
import { dshTempEnvironment, sanitizeGitEnvironment } from '../../shared/environment'
import type { BootEvent } from '../../shared/boot'
import type { DshState, DshStatus } from '../../shared/types'

const DEFAULT_PORT = 3180
const PORT_TRIES = 20
const START_TIMEOUT_MS = 45_000

interface EngineRecord {
  pid: number
  port: number
  url: string
  signature?: string
}

export class DshEngine {
  private child: ChildProcess | null = null
  private status: DshStatus = 'stopped'
  private port: number | null = null
  private url: string | null = null
  private error: string | null = null
  private nodePath: string | null = null
  private reused = false
  private reusedPid: number | null = null
  private starting: Promise<DshState> | null = null
  private stopping = false
  private readonly dshHome: string
  private readonly recordPath: string
  private readonly modelSync: DshModelSync
  private readonly onState: (state: DshState) => void
  private readonly onBoot: (event: BootEvent) => void

  constructor(
    onState: (state: DshState) => void,
    onBoot: (event: BootEvent) => void = () => {},
    onModelConflict?: (id: string) => Promise<'desktop' | 'workbench' | undefined>,
  ) {
    this.onState = onState
    this.onBoot = onBoot
    this.dshHome = process.env.PERSON_WORKBENCH_DSH_HOME || join(app.getPath('userData'), 'dsh')
    this.recordPath = join(app.getPath('userData'), 'dsh-engine.json')
    const desktopHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
    this.modelSync = new DshModelSync(desktopHome, this.dshHome, onModelConflict)
  }

  state(): DshState {
    return {
      status: this.status,
      port: this.port,
      url: this.url,
      error: this.error,
      nodePath: this.nodePath,
      dshHome: this.dshHome,
      reused: this.reused
    }
  }

  start(): Promise<DshState> {
    if (this.starting) return this.starting
    this.starting = this.startInternal().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  async restart(): Promise<DshState> {
    // 等当前启动流程落地再停，避免旧进程的 stdout 回调把新状态覆盖掉。
    if (this.starting) {
      try {
        await this.starting
      } catch {
        // 启动失败也要继续重启
      }
    }
    this.stopping = true
    this.stop(true)
    this.stopping = false
    return this.start()
  }

  /**
   * 开发时主进程会因热重启而退出，此时不能杀掉引擎，否则每次改 main 都要重新登录。
   * 正常退出或手动重启时传 killReused=true，确保不留下后台进程。
   */
  stop(killReused = false): void {
    this.stopping = true
    this.modelSync.dispose()
    const child = this.child
    this.child = null
    if (child?.pid) killTree(child.pid)
    if (this.reused && killReused && this.reusedPid) killTree(this.reusedPid)
    this.reused = false
    this.reusedPid = null
    this.url = null
    this.port = null
    this.clearRecord()
    this.setStatus('stopped')
  }

  private async startInternal(): Promise<DshState> {
    if (this.status === 'running' && this.url) return this.state()

    this.stopping = false
    this.error = null
    this.reused = false
    this.reusedPid = null

    this.onBoot({
      phase: 'engine-spawn',
      progress: 8,
      label: '检查本地引擎',
      detail: '正在查找可复用的 DSH 进程',
    })
    await this.modelSync.start()
    if (this.stopping) return this.state()
    if (await this.tryReuse()) return this.state()

    this.setStatus('starting')
    try {
      this.nodePath = resolveDshNode()
      const bin = resolveDshBin()
      mkdirSync(this.dshHome, { recursive: true })
      // 解析数据目录的 junction，让长任务的输出、变更记录和工具子进程使用数据盘。
      let inherited = process.env
      if (process.platform === 'win32') {
        const temp = join(realpathSync.native(app.getPath('userData')), 'engine-temp')
        mkdirSync(temp, { recursive: true })
        inherited = dshTempEnvironment(process.env, temp)
      }
      // 启动器注入的 GIT_CONFIG_* 可能不完整；原样继承会让引擎里所有 git 调用
      // 在读取配置阶段就失败（工作台 Git、终端、agent 的 shell 都受影响）。
      inherited = sanitizeGitEnvironment(inherited)
      const port = await findFreePort(DEFAULT_PORT)
      const child = spawn(this.nodePath, [bin, 'web', '--no-open', '--port', String(port)], {
        cwd: process.env.PERSON_WORKBENCH_DSH_CWD || app.getAppPath(),
        env: {
          ...inherited,
          DSH_HOME: this.dshHome,
          NO_COLOR: '1',
          // 网关和桥都靠这个目录发现彼此；放在 userData 下，不随工作区变化。
          PERSON_WORKBENCH_REMOTE_DIR: join(app.getPath('userData'), 'remote'),
          // 网关常驻监听所有网卡，但远端请求还要通过 gateway-access.json 的
          // 局域网开关和令牌校验；这样设置页切换不需要重启 DSH。
          PERSON_WORKBENCH_GATEWAY_HOST: process.env.PERSON_WORKBENCH_GATEWAY_HOST || '0.0.0.0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      this.child = child
      this.port = port
      this.onBoot({
        phase: 'engine-spawn',
        progress: 18,
        label: '启动本地引擎',
        detail: `引擎进程已拉起，等待端口 ${port}`,
      })

      const url = await waitForUrl(child)

      // 启动期间用户可能点了“重启”或关了窗口，此时这个子进程已经不该留下。
      if (this.stopping || this.child !== child) {
        if (child.pid) killTree(child.pid)
        return this.state()
      }

      this.url = url
      this.onBoot({
        phase: 'engine-url',
        progress: 45,
        label: '连接本地引擎',
        detail: '已拿到本次启动令牌',
      })
      if (child.pid) this.writeRecord({ pid: child.pid, port, url })
      child.on('error', (error) => {
        if (this.child !== child) return
        this.error = error.message
        this.setStatus('error')
        this.onBoot({
          phase: 'error',
          progress: 18,
          label: '引擎启动失败',
          detail: error.message,
          error: error.message,
        })
      })
      child.once('exit', (code) => {
        if (this.child !== child) return
        this.child = null
        this.url = null
        this.port = null
        this.clearRecord()
        this.error = `DSH 引擎退出（code ${code ?? 'null'}）`
        this.setStatus('error')
        this.onBoot({
          phase: 'error',
          progress: 18,
          label: '引擎已退出',
          detail: this.error,
          error: this.error,
        })
      })
      this.setStatus('running')
      this.onBoot({
        phase: 'engine-ready',
        progress: 60,
        label: '引擎已就绪',
        detail: '正在加载 DSH 界面',
      })
      return this.state()
    } catch (error) {
      if (this.stopping) return this.state()
      this.error = error instanceof Error ? error.message : String(error)
      this.clearRecord()
      this.setStatus('error')
      this.onBoot({
        phase: 'error',
        progress: 8,
        label: '引擎启动失败',
        detail: this.error,
        error: this.error,
      })
      return this.state()
    }
  }

  private async tryReuse(): Promise<boolean> {
    if (!existsSync(this.recordPath)) return false
    try {
      const record = JSON.parse(readFileSync(this.recordPath, 'utf8')) as EngineRecord
      if (!record.pid || !record.port || !record.url) return false
      // DSH 或随包插件升级后，不能复用旧进程：旧进程里加载的还是旧插件和旧 API。
      if (record.signature !== engineSignature()) return false
      process.kill(record.pid, 0)
      const response = await fetch(record.url, { signal: AbortSignal.timeout(1500) })
      if (response.status >= 500) return false
      this.writeRecord(record)
      this.reused = true
      this.reusedPid = record.pid
      this.port = record.port
      this.url = record.url
      this.nodePath = null
      this.error = null
      this.setStatus('running')
      this.onBoot({
        phase: 'engine-ready',
        progress: 60,
        label: '连接本地引擎',
        detail: '已复用上次启动的 DSH',
      })
      return true
    } catch {
      return false
    }
  }

  private writeRecord(record: EngineRecord): void {
    try {
      writeFileSync(
        this.recordPath,
        JSON.stringify({
          ...record,
          signature: engineSignature(),
          owner: process.env.PERSON_WORKBENCH_ENGINE_OWNER,
        }),
        'utf8',
      )
    } catch {
      // 记录失败不影响本次启动，只是下次无法复用。
    }
  }

  private clearRecord(): void {
    try {
      rmSync(this.recordPath, { force: true })
    } catch {
      // ignore
    }
  }

  private setStatus(status: DshStatus): void {
    this.status = status
    this.onState(this.state())
  }
}

function waitForUrl(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    let settled = false
    const timer = setTimeout(() => {
      finish(new Error(`DSH 引擎启动超时（${START_TIMEOUT_MS / 1000}s）`))
    }, START_TIMEOUT_MS)

    const onData = (chunk: Buffer): void => {
      buffer = (buffer + chunk.toString('utf8')).slice(-16_384)
      const url = parseDshUrl(buffer)
      if (url) finish(null, url)
    }
    const onExit = (code: number | null): void => {
      finish(new Error(`DSH 引擎启动失败（exit ${code ?? 'null'}）`))
    }
    const onError = (error: Error): void => {
      finish(error)
    }

    function finish(error: Error | null, url?: string): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      child.stderr?.off('data', onData)
      child.off('exit', onExit)
      child.off('error', onError)
      if (error) reject(error)
      else resolve(url as string)
    }

    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', onExit)
    child.once('error', onError)
  })
}

function resolveDshNode(): string {
  const candidates = [
    process.env.PERSON_WORKBENCH_DSH_NODE,
    process.env.PERSON_WORKBENCH_NODE,
    process.env.DSH_NODE,
    process.resourcesPath ? join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'nodejs', 'node.exe') : null,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe') : null,
    // 本机 DSH Desktop 自带的 Node；换机器时由上面的环境变量/标准安装路径兜底。
    'D:\\deepseek-harness-0.3.0\\resources\\runtime\\primary-runtime\\dependencies\\node\\bin\\node.exe',
    '/usr/local/bin/node',
    '/opt/homebrew/bin/node'
  ].filter((value): value is string => Boolean(value))

  for (const candidate of candidates) {
    if (existsSync(candidate) && nodeVersionOk(candidate)) return candidate
  }

  const fromPath = findNodeOnPath()
  if (fromPath && nodeVersionOk(fromPath)) return fromPath

  throw new Error('找不到 Node 24.22.3+ 或 26.13.1+，请设置 PERSON_WORKBENCH_DSH_NODE 指向满足要求的 Node 可执行文件。')
}

function findNodeOnPath(): string | null {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('where', ['node.exe'], { encoding: 'utf8', windowsHide: true })
      return out.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null
    }
    const out = execFileSync('which', ['node'], { encoding: 'utf8' })
    return out.trim() || null
  } catch {
    return null
  }
}

function nodeVersionOk(executable: string): boolean {
  try {
    const out = execFileSync(executable, ['-v'], { encoding: 'utf8', windowsHide: true }).trim()
    return nodeVersionStringOk(out)
  } catch {
    return false
  }
}

function nodeVersionStringOk(value: string): boolean {
  const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/)
  if (!match) return false
  const [major, minor, patch] = match.slice(1).map(Number)
  // 与 @deepseek-ai/dsh 的 engines.node `^24.22.3 || >=26.13.1` 保持一致。
  if (major === 24) return minor > 22 || (minor === 22 && patch >= 3)
  if (major === 26) return minor > 13 || (minor === 13 && patch >= 1)
  return major > 26
}

function engineSignature(): string {
  const appRoot = app.getAppPath()
  const files: Array<[string, string]> = [
    ['dsh', join(appRoot, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')],
    ['dsh-dev-workbench', join(appRoot, 'plugins', 'dsh-dev-workbench', 'package.json')],
    ['dsh-remote-bridge', join(appRoot, 'plugins', 'dsh-remote-bridge', 'package.json')],
    ['dsh-remote-gateway', join(appRoot, 'plugins', 'dsh-remote-gateway', 'package.json')],
  ]
  return files.map(([name, file]) => {
    try {
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
      return `${name}@${typeof pkg.version === 'string' ? pkg.version : ''}`
    } catch {
      return `${name}@missing`
    }
  }).join('|')
}

function resolveDshBin(): string {
  const candidate = join(app.getAppPath(), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const unpacked = candidate.replace('app.asar', 'app.asar.unpacked')
  if (existsSync(unpacked)) return unpacked
  if (existsSync(candidate)) return candidate
  throw new Error('未找到 @deepseek-ai/dsh，请先在项目里执行 npm install。')
}

async function findFreePort(start: number): Promise<number> {
  for (let port = start; port < start + PORT_TRIES; port += 1) {
    if (await isPortFree(port)) return port
  }
  throw new Error(`端口 ${start}-${start + PORT_TRIES - 1} 都被占用。`)
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, '127.0.0.1')
  })
}

function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
    } else {
      process.kill(-pid, 'SIGTERM')
    }
  } catch {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // 进程已经退出
    }
  }
}
