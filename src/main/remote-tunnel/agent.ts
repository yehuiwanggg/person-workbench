/**
 * 反向 SSH 隧道守护：把本机网关通过公网服务器的 127.0.0.1:8791 暴露给
 * workbench-guard（8792），手机配对拿到隧道地址后直连网关走 SSE 推送，
 * 不再按秒轮询控制面中继。
 *
 * 用 OpenSSH 而不是内置 ssh2：长连接保活、断线重连、ExitOnForwardFailure
 * 这些语义 ssh 客户端已经做对了，这里只负责进程生命周期和健康探测。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface TunnelConfig {
  host: string
  port: number
  user: string
  keyPath: string
  /** 隧道在公网服务器上监听的端口（guard 转发到这里）。 */
  remotePort: number
  /** 本机网关端口。 */
  localPort: number
}

interface StoredSshServer {
  host?: string
  port?: number
  username?: string
  keyPath?: string
}

interface StoredSshServers {
  servers?: StoredSshServer[]
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function positiveInteger(raw: unknown, fallback: number): number {
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/**
 * 从控制面地址、已保存的 SSH 服务器和网关端口推导隧道参数。
 * 缺少主机或找不到可用私钥时返回 null（不启动隧道，让 App 走中继兜底）。
 */
export function resolveTunnelConfig(input: {
  serverUrl: string
  gatewayPort: number
  userDataDir: string
  env?: NodeJS.ProcessEnv
}): TunnelConfig | null {
  const env = input.env ?? process.env
  let host = ''
  try {
    host = new URL(input.serverUrl).hostname
  } catch {
    host = ''
  }
  host = (env.PERSON_WORKBENCH_TUNNEL_HOST ?? host).trim()
  if (host === '') return null

  const stored = readJson<StoredSshServers>(join(input.userDataDir, 'ssh-servers.json'))
  const matched = stored?.servers?.find((item) => item.host?.trim() === host)
  const port = positiveInteger(env.PERSON_WORKBENCH_TUNNEL_PORT ?? matched?.port, 22)
  const user = (env.PERSON_WORKBENCH_TUNNEL_USER ?? matched?.username ?? 'root').trim()
  const keyCandidates = [
    env.PERSON_WORKBENCH_TUNNEL_KEY ?? '',
    matched?.keyPath ?? '',
    join(homedir(), '.ssh', 'wb_ecs'),
    join(homedir(), '.ssh', 'id_ed25519'),
    join(homedir(), '.ssh', 'id_rsa'),
  ].filter((path) => path !== '')
  const keyPath = keyCandidates.find((path) => existsSync(path)) ?? ''

  return {
    host,
    port,
    user,
    keyPath,
    remotePort: positiveInteger(env.PERSON_WORKBENCH_TUNNEL_REMOTE_PORT, 8791),
    localPort: positiveInteger(input.gatewayPort, 8791),
  }
}

interface TunnelOptions {
  /** 控制面地址，用于推导 SSH 主机。 */
  serverUrl: () => string
  /** 本机网关监听端口。 */
  gatewayPort: () => number
  /** guard 的公网入口（http(s)://host:8792/remote-gateway）。 */
  guardBaseUrl: () => string
  /** 桌面端 remote 目录，读 gateway-access.json 里的静态令牌做健康探测。 */
  remoteDir: string
  log?: (message: string) => void
  sshPath?: string
}

const PROBE_TIMEOUT_MS = 5_000
const PROBE_INTERVAL_MS = 20_000
const RETRY_MIN_MS = 3_000
const RETRY_MAX_MS = 30_000

/**
 * 维护一条到公网服务器的反向 SSH 隧道。
 *
 * 启动前先探测 guard 是否已经可达（可能用户手动开着隧道），可达就不再起进程；
 * 起进程后由 ssh 自己保活，进程退出则按指数退避重连。
 */
export class RemoteTunnelAgent {
  private child: ChildProcess | null = null
  private timer: NodeJS.Timeout | null = null
  private stopped = false
  private retryDelay = RETRY_MIN_MS
  private lastLog = ''
  private state: 'off' | 'probing' | 'up' | 'retrying' = 'off'

  constructor(private readonly options: TunnelOptions) {}

  start(): void {
    if (this.stopped) return
    if (process.env.PERSON_WORKBENCH_TUNNEL_DISABLE === '1') {
      this.log('已通过 PERSON_WORKBENCH_TUNNEL_DISABLE 关闭')
      return
    }
    this.schedule(0)
  }

  dispose(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.child?.kill()
    this.child = null
    this.state = 'off'
  }

  status(): string {
    return this.state
  }

  private log(message: string): void {
    if (message === this.lastLog) return
    this.lastLog = message
    this.options.log?.(message)
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, delayMs)
  }

  private async tick(): Promise<void> {
    if (this.stopped) return
    if (this.child !== null) {
      // 进程还在，靠 ssh 自己的保活；只做一次兜底探测，隧道断了就主动重启。
      if (await this.probe()) {
        this.state = 'up'
        this.retryDelay = RETRY_MIN_MS
        this.schedule(PROBE_INTERVAL_MS)
        return
      }
      this.log('隧道无响应，重启 ssh 进程')
      this.child.kill()
      this.child = null
    }

    if (await this.probe()) {
      // 已经有一条可用的隧道（可能是用户手动开的），不重复起进程。
      this.state = 'up'
      this.retryDelay = RETRY_MIN_MS
      this.schedule(PROBE_INTERVAL_MS)
      return
    }

    if (this.spawnTunnel()) {
      this.schedule(PROBE_INTERVAL_MS)
      return
    }
    this.schedule(this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS)
  }

  private async probe(): Promise<boolean> {
    const base = this.options.guardBaseUrl().replace(/\/+$/, '')
    if (base === '') return false
    const token = readJson<{ token?: string }>(join(this.options.remoteDir, 'gateway-access.json'))?.token ?? ''
    try {
      const response = await fetch(`${base}/health`, {
        headers: token === '' ? {} : { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      })
      // 401 表示 guard 已连到网关、只是令牌不对；隧道本身是通的。
      return response.status < 500
    } catch {
      return false
    }
  }

  private spawnTunnel(): boolean {
    const config = resolveTunnelConfig({
      serverUrl: this.options.serverUrl(),
      gatewayPort: this.options.gatewayPort(),
      userDataDir: this.userDataDir(),
    })
    if (config === null) {
      this.log('控制面地址无效，跳过隧道（App 会回退中继）')
      return false
    }
    if (config.keyPath === '') {
      this.log('没有找到可用的 SSH 私钥，跳过隧道（App 会回退中继）')
      return false
    }

    // ClearAllForwardings=yes 让这里成为唯一的转发起源：屏蔽用户 ~/.ssh/config
    // 或 ssh-servers.json 里和本应用无关的 LocalForward/RemoteForward，
    // 避免它们抢先绑定服务器上的转发端口，导致 -R 报
    // "remote port forwarding failed for listen port"。`-o` 之后的 `-R -i` 显式参数不受影响。
    const ssh = this.options.sshPath ?? (existsSync('C:\\Windows\\System32\\OpenSSH\\ssh.exe')
      ? 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
      : 'ssh')
    const args = [
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ClearAllForwardings=yes',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-R', `127.0.0.1:${config.remotePort}:127.0.0.1:${config.localPort}`,
      '-i', config.keyPath,
      config.user === '' ? config.host : `${config.user}@${config.host}`,
    ]
    if (config.port !== 22) args.splice(args.length - 2, 0, '-p', String(config.port))

    this.log(`启动隧道 ${config.user}@${config.host}:${config.port} (${config.remotePort} -> ${config.localPort})`)
    const child = spawn(ssh, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    this.child = child
    this.state = 'probing'
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim()
      if (text !== '') this.log(`ssh: ${text.slice(0, 300)}`)
    })
    child.on('error', (error) => {
      this.log(`ssh 启动失败：${error.message}`)
      this.child = null
      this.state = 'retrying'
    })
    child.on('exit', (code, signal) => {
      if (this.stopped) return

      if (this.child === child) {
        // 隧道自己断的：按指数退避重连。
        this.child = null
        this.state = 'retrying'
        this.log(`ssh 退出 (${code ?? signal ?? 'unknown'})，${this.retryDelay}ms 后重连`)
        this.schedule(this.retryDelay)
        this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS)
        return
      }

      // 不是本 agent 起的进程退出了（上一个实例正常关闭时 kill 掉的子进程，
      // 退出时 this.child 已经被置空）：再调 schedule 会把 this.child 上的
      // 隧道路径判断搅乱，这里只做一次探测，可达就复用，不可达让主循环重启。
      void this.probe().then((ok) => {
        if (this.stopped) return
        if (ok) {
          this.state = 'up'
          this.retryDelay = RETRY_MIN_MS
          this.schedule(PROBE_INTERVAL_MS)
          return
        }
        this.state = 'retrying'
        this.schedule(RETRY_MIN_MS)
      })
    })
    return true
  }

  private userDataDir(): string {
    // remoteDir 是 userData/remote；ssh-servers.json 在 userData 根目录。
    return dirname(this.options.remoteDir)
  }
}