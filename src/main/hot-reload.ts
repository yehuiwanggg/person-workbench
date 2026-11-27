import { spawn, type ChildProcess } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  addDevtoolsDependency,
  hasDevtoolsDependency,
  isReloadableFile,
  type HotReloadAddResult,
  type HotReloadInspection,
  type HotReloadPhase,
  type HotReloadStatus,
} from '../shared/hot-reload'
import type { EnvironmentService } from './environment'
import type { ResolvedEnvironment } from '../shared/environment'

interface HotSession {
  path: string
  key: string
  inspection: HotReloadInspection
  env: ResolvedEnvironment
  stagingDir: string
  watchers: FSWatcher[]
  timer: NodeJS.Timeout | null
  child: ChildProcess | null
  pending: boolean
  compiles: number
  phase: HotReloadPhase
  message: string
  disposed: boolean
}

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const DEBOUNCE_MS = 400
const COMPILE_TIMEOUT_MS = 180_000
const COMPILE_ARGS = ['-q', '-DskipTests', 'compile']

function keyOf(path: string): string {
  return resolve(path).replace(/[\\/]+$/, '').toLowerCase()
}

function isDirectory(path: string): Promise<boolean> {
  return stat(path)
    .then((info) => info.isDirectory())
    .catch(() => false)
}

function isFile(path: string): Promise<boolean> {
  return stat(path)
    .then((info) => info.isFile())
    .catch(() => false)
}

function compactOutput(text: string): string {
  const clean = text.replace(ANSI_PATTERN, '').replace(/\r/g, '').trim()
  if (!clean) return ''
  const lines = clean.split('\n').filter((line) => line.trim())
  return lines.slice(-8).join(' ').slice(0, 800)
}

export class HotReloadService {
  private readonly sessions = new Map<string, HotSession>()

  constructor(
    private readonly environment: EnvironmentService,
    private readonly emit: (status: HotReloadStatus) => void,
  ) {}

  private status(path: string, phase: HotReloadPhase, message: string, compiles = 0): HotReloadStatus {
    return { path, phase, message, at: Date.now(), compiles }
  }

  private publish(session: HotSession, phase: HotReloadPhase, message: string): void {
    session.phase = phase
    session.message = message
    this.emit(this.status(session.path, phase, message, session.compiles))
  }

  async inspect(path: string): Promise<HotReloadInspection> {
    const root = resolve(path)
    const pomPath = join(root, 'pom.xml')
    const pom = await readFile(pomPath, 'utf8').catch(() => null)
    if (pom === null) {
      return { supported: false, reason: '不是 Maven 项目（缺少 pom.xml）', devtools: false, wrapper: false }
    }
    if (!/spring-boot/i.test(pom)) {
      return { supported: false, reason: '不是 Spring Boot 项目', devtools: false, wrapper: false }
    }
    const [mvnw, mvnwCmd] = await Promise.all([isFile(join(root, 'mvnw')), isFile(join(root, 'mvnw.cmd'))])
    return {
      supported: true,
      reason: null,
      devtools: hasDevtoolsDependency(pom),
      wrapper: mvnw || mvnwCmd,
    }
  }

  async getStatus(path: string): Promise<HotReloadStatus | null> {
    const session = this.sessions.get(keyOf(path))
    return session ? this.status(session.path, session.phase, session.message, session.compiles) : null
  }

  async addDevtools(path: string): Promise<HotReloadAddResult> {
    const root = resolve(path)
    const pomPath = join(root, 'pom.xml')
    const pom = await readFile(pomPath, 'utf8').catch(() => null)
    if (pom === null) throw new Error('缺少 pom.xml，无法添加 spring-boot-devtools')
    if (hasDevtoolsDependency(pom)) {
      return {
        ok: true,
        needsRestart: false,
        inspection: await this.inspect(root),
        message: '项目已经包含 spring-boot-devtools',
      }
    }
    const next = addDevtoolsDependency(pom)
    // 先写临时文件再替换，避免编辑到一半留下损坏的 pom.xml。
    const temp = `${pomPath}.hot-reload.tmp`
    await writeFile(temp, next, 'utf8')
    try {
      await rename(temp, pomPath)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
    return {
      ok: true,
      needsRestart: true,
      inspection: await this.inspect(root),
      message: '已添加 spring-boot-devtools，重启应用后生效',
    }
  }

  async start(path: string): Promise<HotReloadStatus> {
    const root = resolve(path)
    const inspection = await this.inspect(root)
    if (!inspection.supported) {
      const status = this.status(root, 'unsupported', inspection.reason ?? '项目不支持热更新')
      this.emit(status)
      return status
    }
    if (!inspection.devtools) {
      const status = this.status(
        root,
        'needs-devtools',
        '需要先添加 spring-boot-devtools，重启应用后启用',
      )
      this.emit(status)
      return status
    }

    await this.stop(root)
    let env: ResolvedEnvironment
    try {
      env = await this.environment.resolveFor(root)
    } catch (error) {
      const status = this.status(
        root,
        'error',
        `环境解析失败：${error instanceof Error ? error.message : String(error)}`,
      )
      this.emit(status)
      return status
    }
    if (env.blocking) {
      const status = this.status(root, 'error', env.blocking)
      this.emit(status)
      return status
    }

    const session: HotSession = {
      path: root,
      key: keyOf(root),
      inspection,
      env,
      stagingDir: join(root, 'target', '.hot-reload-classes'),
      watchers: [],
      timer: null,
      child: null,
      pending: false,
      compiles: 0,
      phase: 'watching',
      message: '监听源码变更',
      disposed: false,
    }
    this.sessions.set(session.key, session)

    const sourceRoots = [join(root, 'src', 'main', 'java'), join(root, 'src', 'main', 'resources')]
    for (const sourceRoot of sourceRoots) {
      if (!(await isDirectory(sourceRoot))) continue
      try {
        // Windows 支持递归监听；这里只监听源码和资源，避开 target 的写回。
        const watcher = watch(sourceRoot, { recursive: true, persistent: true }, (_event, filename) => {
          if (!filename || session.disposed) return
          if (!isReloadableFile(filename.toString())) return
          this.queue(session)
        })
        watcher.on('error', (error) => {
          if (!session.disposed) this.publish(session, 'error', `监听失败：${error.message}`)
        })
        session.watchers.push(watcher)
      } catch (error) {
        this.publish(session, 'error', `监听失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (!session.watchers.length) {
      this.publish(session, 'error', '找不到 src/main/java 或 src/main/resources')
      await this.stop(root)
      return this.status(root, 'error', '找不到 src/main/java 或 src/main/resources')
    }

    this.publish(session, 'watching', '监听源码变更')
    return this.status(root, 'watching', '监听源码变更')
  }

  async stop(path: string): Promise<void> {
    const key = keyOf(path)
    const session = this.sessions.get(key)
    if (!session) return
    session.disposed = true
    if (session.timer) clearTimeout(session.timer)
    for (const watcher of session.watchers) watcher.close()
    if (session.child) this.killTree(session.child)
    this.sessions.delete(key)
    this.emit(this.status(session.path, 'off', '热更新已关闭', session.compiles))
  }

  dispose(): void {
    for (const session of [...this.sessions.values()]) {
      session.disposed = true
      if (session.timer) clearTimeout(session.timer)
      for (const watcher of session.watchers) watcher.close()
      if (session.child) this.killTree(session.child)
    }
    this.sessions.clear()
  }

  private queue(session: HotSession): void {
    if (session.disposed) return
    if (session.child) {
      // 编译期间又保存：只记一个待办，避免同时跑多个 Maven。
      session.pending = true
      return
    }
    if (session.timer) clearTimeout(session.timer)
    session.timer = setTimeout(() => {
      session.timer = null
      void this.compile(session)
    }, DEBOUNCE_MS)
  }

  private async compile(session: HotSession): Promise<void> {
    if (session.disposed || session.child) return
    this.publish(session, 'compiling', '正在编译…')
    // 先清空临时输出目录：编译成功后才同步到 target/classes。
    // 这样编译失败时 DevTools 看不到半成品 class，旧进程不会被带坏（否则会出现服务 running 但接口 404）。
    await rm(session.stagingDir, { recursive: true, force: true }).catch(() => {})
    await mkdir(session.stagingDir, { recursive: true }).catch(() => {})
    const command = await this.compileCommand(session)
    if (!command) {
      this.publish(session, 'error', '没有找到 Maven 可执行文件')
      return
    }
    const outputArg = `-Dmaven.compiler.outputDirectory=${session.stagingDir.replace(/\\/g, '/')}`
    command.args.push(outputArg)
    const env = { ...process.env, ...session.env.vars, NO_COLOR: '1' }
    const child = spawn(command.file, command.args, {
      cwd: session.path,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    session.child = child
    let output = ''
    const collect = (chunk: Buffer): void => {
      output += chunk.toString('utf8')
      if (output.length > 64_000) output = output.slice(-64_000)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    const timer = setTimeout(() => {
      this.killTree(child)
      output += '\n编译超时'
    }, COMPILE_TIMEOUT_MS)

    child.once('error', (error) => {
      clearTimeout(timer)
      if (session.child === child) session.child = null
      if (session.disposed) return
      this.publish(session, 'error', `编译启动失败：${error.message}`)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (session.child === child) session.child = null
      if (session.disposed) return
      if (code === 0) {
        void this.finishSuccess(session)
      } else {
        const detail = compactOutput(output)
        this.publish(session, 'error', detail ? `编译失败：${detail}` : `编译失败（退出码 ${code ?? '未知'}）`)
        if (session.pending) {
          session.pending = false
          this.queue(session)
        }
      }
    })
  }

  private async finishSuccess(session: HotSession): Promise<void> {
    if (session.disposed) return
    try {
      await this.syncClasses(session)
    } catch (error) {
      if (session.disposed) return
      this.publish(
        session,
        'error',
        `编译成功但同步 class 失败：${error instanceof Error ? error.message : String(error)}`,
      )
      if (session.pending) {
        session.pending = false
        this.queue(session)
      }
      return
    }
    if (session.disposed) return
    session.compiles += 1
    this.publish(session, 'compiled', '编译完成，等待 DevTools 重启')
    // DevTools 的重启日志会稍晚出现；给 UI 一个短暂的成功状态。
    setTimeout(() => {
      if (!session.disposed && session.phase === 'compiled') this.publish(session, 'watching', '监听源码变更')
    }, 2500)
    if (session.pending) {
      session.pending = false
      this.queue(session)
    }
  }

  private async syncClasses(session: HotSession): Promise<void> {
    if (!(await isDirectory(session.stagingDir))) return
    const classesDir = join(session.path, 'target', 'classes')
    await mkdir(classesDir, { recursive: true })
    // 只把编译成功的 .class 覆盖进 target/classes；失败时不会走到这里。
    await cp(session.stagingDir, classesDir, { recursive: true, force: true })
  }

  private async compileCommand(session: HotSession): Promise<{ file: string; args: string[] } | null> {
    const root = session.path
    const mvnwCmd = join(root, 'mvnw.cmd')
    const mvnw = join(root, 'mvnw')
    let file: string
    if (session.inspection.wrapper && (await isFile(mvnwCmd))) {
      file = mvnwCmd
    } else if (session.inspection.wrapper && (await isFile(mvnw))) {
      file = mvnw
    } else if (session.env.maven?.path) {
      file = join(session.env.maven.path, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
    } else {
      file = process.platform === 'win32' ? 'mvn.cmd' : 'mvn'
    }
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
      return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', file, ...COMPILE_ARGS] }
    }
    if (process.platform === 'win32' && !/\.exe$/i.test(file) && !file.includes('\\') && !file.includes('/')) {
      // PATH 里的 mvn 只有 shell 包装时，必须让 cmd 解析。
      return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', file, ...COMPILE_ARGS] }
    }
    return { file, args: COMPILE_ARGS }
  }

  private killTree(child: ChildProcess): void {
    if (!child.pid) return
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  }
}