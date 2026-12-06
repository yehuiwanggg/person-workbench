import { existsSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import * as pty from 'node-pty'
import type {
  LocalTerminalCreateInput,
  LocalTerminalData,
  LocalTerminalExit,
  LocalTerminalSession,
} from '../../shared/terminal'

type TerminalEvent =
  | { channel: 'terminal:data'; payload: LocalTerminalData }
  | { channel: 'terminal:exit'; payload: LocalTerminalExit }

interface LocalSession {
  id: string
  path: string
  process: pty.IPty
}

export type SpawnPty = typeof pty.spawn

function shellSpec(): { command: string; args: string[] } {
  if (process.platform !== 'win32') {
    return { command: process.env.SHELL || '/bin/bash', args: ['-l'] }
  }
  // 优先 PowerShell 7；没装时回退系统自带的 Windows PowerShell。
  // 终端只是用户自己的交互 shell，不在这里解析项目脚本。
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const pwsh = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return { command: existsSync(pwsh) ? pwsh : 'powershell.exe', args: ['-NoLogo'] }
}

function terminalEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  // Electron 会把 ELECTRON_RUN_AS_NODE 传给子进程；带进 shell 会让 node 命令
  // 以 Electron 的 Node 模式启动，表现为交互 shell 里所有 node 行为异常。
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  return env
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

export class LocalTerminalService {
  private readonly sessions = new Map<string, LocalSession>()

  constructor(
    private readonly emit: (event: TerminalEvent) => void,
    private readonly spawnPty: SpawnPty = pty.spawn,
  ) {}

  private resolveDirectory(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error('终端目录不能为空')
    const input = value.trim()
    let stat
    try {
      stat = statSync(input)
    } catch {
      throw new Error('终端目录不存在')
    }
    if (!stat.isDirectory()) throw new Error('终端只能在工作目录中打开')
    // 统一成真实路径，避免同一目录因 junction/大小写生成多个看似不同的会话。
    try {
      return realpathSync.native(input)
    } catch {
      return input
    }
  }

  create(input: LocalTerminalCreateInput): LocalTerminalSession {
    const path = this.resolveDirectory(input?.path)
    const cols = boundedInteger(input?.cols, 100, 20, 400)
    const rows = boundedInteger(input?.rows, 24, 5, 200)
    const shell = shellSpec()
    const id = randomUUID()
    const child = this.spawnPty(shell.command, shell.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: path,
      env: terminalEnv(),
    })
    const session: LocalSession = { id, path, process: child }
    this.sessions.set(id, session)
    child.onData((data) => {
      if (this.sessions.get(id) === session) {
        this.emit({ channel: 'terminal:data', payload: { id, data } })
      }
    })
    child.onExit(({ exitCode, signal }) => {
      if (this.sessions.get(id) !== session) return
      this.sessions.delete(id)
      this.emit({ channel: 'terminal:exit', payload: { id, exitCode, signal } })
    })
    return { id, path }
  }

  write(id: string, data: string): void {
    if (typeof data !== 'string' || !data) return
    const session = this.sessions.get(id)
    if (!session) return
    // 单次粘贴上限，防止一次 IPC 把整份文件塞进终端缓冲。
    session.process.write(data.slice(0, 64 * 1024))
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id)
    if (!session) return
    session.process.resize(
      boundedInteger(cols, 100, 20, 400),
      boundedInteger(rows, 24, 5, 200),
    )
  }

  close(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    try {
      session.process.kill()
    } catch {
      // 进程可能已经退出；关闭是幂等的，不让 IPC 抛错。
    }
  }

  dispose(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }
}