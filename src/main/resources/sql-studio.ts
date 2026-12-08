import { app, dialog, ipcMain, safeStorage, shell } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { buildResourceUrl, isReadOnlyQuery, resourceSessionKey } from '../../shared/resources'
import { normalizeRedisDb, REDIS_DEFAULT_PORT } from '../../shared/redis'
import type { RedisKeyList, RedisKeyValue } from '../../shared/redis'
import { RedisManager } from './redis'
import type { RedisAuth } from './redis'
import type {
  ResourceCell,
  ResourceColumnInfo,
  ResourceConnectionInput,
  ResourceConnectionSummary,
  ResourceDatabase,
  ResourceDatabaseOverview,
  ResourceErdTable,
  ResourceKind,
  ResourceRuntime,
  ResourceSaveResult,
  ResourceTableData,
  ResourceTableInfo,
  ResourceTables,
  ResourceTestResult,
  ResourcesSnapshot,
} from '../../shared/resources'

/**
 * sql-studio 的官方二进制是「一进程一数据库」模型；Redis 没有可托管页面，
 * 由 RedisManager 在主进程直连。两者共用「连接 + 库」的会话 key。
 */

interface StoredConnection {
  id: string
  name: string
  kind: ResourceKind
  file: string | null
  host: string | null
  port: number | null
  database: string | null
  username: string | null
  passwordCipher: string | null
  createdAt: number
  updatedAt: number
}

interface StoredFile {
  version: 1
  connections: StoredConnection[]
}

interface RunningEntry {
  key: string
  connectionId: string
  database: string | null
  child: ChildProcess
  port: number
  url: string
  tail: string[]
  stopping: boolean
  exited: { code: number | null; signal: NodeJS.Signals | null } | null
}

const MAX_TAIL_LINES = 40
const START_TIMEOUT_MS = 20_000
const STOP_TIMEOUT_MS = 4_000
const SQL_STUDIO_VERSION = '0.1.54'
const ERD_CACHE_MS = 30_000
const DATABASES_CACHE_MS = 5_000

/** 系统库单独标记，渲染层弱化显示，避免和业务库混排。 */
const SYSTEM_DATABASES: Record<'mysql' | 'postgres', Set<string>> = {
  mysql: new Set(['information_schema', 'mysql', 'performance_schema', 'sys']),
  postgres: new Set<string>(),
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function textOf(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberOf(value: unknown, fallback = 0): number {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : fallback
}

function cellOf(value: unknown): ResourceCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function plainText(value: string): string {
  // sql-studio 的 stderr 带 ANSI 色码，直接放进错误条会变成乱码；匹配 ESC 控制符需要关闭该规则。
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;]*m/g, '').trim()
}

function errorMessage(data: unknown, fallback: string): string {
  const record = recordOf(data)
  return plainText(textOf(record.error)) || plainText(textOf(record.message)) || fallback
}

function binaryName(): string {
  return process.platform === 'win32' ? 'sql-studio.exe' : 'sql-studio'
}

/** 开发版在仓库 resources/；便携版在 resources/app 外的 process.resourcesPath。 */
function resolveBinary(): string {
  const name = binaryName()
  const platform = `${process.platform}-${process.arch}`
  const candidates = [
    join(process.resourcesPath, 'sql-studio', platform, name),
    join(app.getAppPath(), 'resources', 'sql-studio', platform, name),
    join(app.getAppPath(), '..', 'resources', 'sql-studio', platform, name),
    join(__dirname, '..', '..', 'resources', 'sql-studio', platform, name),
  ]
  const found = candidates.find((path) => existsSync(path))
  if (!found) {
    throw new Error('未找到 sql-studio，可运行 npm run fetch:sql-studio 下载到 resources/sql-studio')
  }
  return found
}

function positivePort(value: unknown, fallback: number): number {
  const port = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback
  return port
}

function trimText(value: unknown, max = 120): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function normalizeKind(value: unknown): ResourceKind {
  if (
    value === 'sqlite' ||
    value === 'mysql' ||
    value === 'postgres' ||
    value === 'redis'
  ) {
    return value
  }
  throw new Error('不支持的数据库类型')
}

function ensureAbsoluteFile(value: unknown): string {
  const file = trimText(value, 4096)
  if (!file || !isAbsolute(file)) throw new Error('请选择 SQLite 数据库文件')
  const parent = dirname(file)
  if (!existsSync(parent) || !statSync(parent).isDirectory()) throw new Error('数据库文件所在目录不存在')
  if (existsSync(file) && !statSync(file).isFile()) throw new Error('SQLite 文件路径不是文件')
  return file
}

function validateNetworkInput(input: ResourceConnectionInput, kind: 'mysql' | 'postgres'): {
  host: string
  port: number
  database: string
  username: string
} {
  const host = trimText(input.host, 255)
  const database = trimText(input.database, 120)
  const username = trimText(input.username, 120)
  if (!host) throw new Error('请填写数据库主机')
  if (!database) throw new Error('请填写数据库名')
  if (!username) throw new Error('请填写数据库用户名')
  return {
    host,
    database,
    username,
    port: positivePort(input.port, kind === 'mysql' ? 3306 : 5432),
  }
}

function dsnFor(connection: StoredConnection, password: string, database: string): string {
  // sql-studio 直接接收数据库 URL；用户名/密码里的 @ : / 等字符必须先编码。
  if (!connection.host || !connection.port || !connection.username) {
    throw new Error('数据库连接信息不完整')
  }
  if (connection.kind !== 'mysql' && connection.kind !== 'postgres') {
    throw new Error('该连接不需要数据库 URL')
  }
  return buildResourceUrl(
    connection.kind,
    connection.username,
    password,
    connection.host,
    connection.port,
    database,
  )
}

function isSystemDatabase(kind: 'mysql' | 'postgres', name: string): boolean {
  return SYSTEM_DATABASES[kind].has(name.toLowerCase())
}

/** Redis 的用户名可选（ACL），库号留空时用 0 号库。 */
function validateRedisInput(input: ResourceConnectionInput): {
  host: string
  port: number
  database: string
  username: string | null
} {
  const host = trimText(input.host, 255)
  if (!host) throw new Error('请填写 Redis 主机')
  return {
    host,
    port: positivePort(input.port, REDIS_DEFAULT_PORT),
    database: normalizeRedisDb(input.database),
    username: trimText(input.username, 120) || null,
  }
}

/** 渲染层传库名：空串/省略表示用连接配置的默认库。 */
function databaseArg(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error('数据库名无效')
  const text = value.trim()
  if (text.length > 120) throw new Error('数据库名无效')
  return text || null
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('无法分配数据库端口')))
        return
      }
      const port = address.port
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(url: string, entry: RunningEntry): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (entry.exited) {
      const tail = entry.tail.slice(-6).join('\n')
      throw new Error(`sql-studio 提前退出：${tail || `exit ${entry.exited.code ?? 'unknown'}`}`)
    }
    try {
      const response = await fetch(`${url}/api/metadata`, { signal: AbortSignal.timeout(1_200) })
      if (response.ok) return
    } catch {
      // 进程刚启动时连接会被拒绝；继续等，退出状态由 entry.exited 判断。
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('sql-studio 启动超时，请检查数据库地址和凭据')
}

function pushTail(entry: RunningEntry, chunk: Buffer): void {
  for (const line of chunk.toString('utf8').split(/\r?\n/)) {
    const text = plainText(line)
    if (!text) continue
    entry.tail.push(text.slice(0, 400))
    if (entry.tail.length > MAX_TAIL_LINES) entry.tail.splice(0, entry.tail.length - MAX_TAIL_LINES)
  }
}

export class SqlStudioManager {
  private readonly storeFile: string
  private readonly onChange: ((snapshot: ResourcesSnapshot) => void) | null
  private connections: StoredConnection[] = []
  private readonly running = new Map<string, RunningEntry>()
  private readonly runtimes = new Map<string, ResourceRuntime>()
  private readonly erdCache = new Map<string, { at: number; tables: ResourceErdTable[] }>()
  private readonly databasesCache = new Map<string, { at: number; list: ResourceDatabase[] }>()
  /** Redis 会话不占子进程，但仍按「连接 + 库」的 key 保存运行状态。 */
  private readonly redis: RedisManager
  private disposed = false

  constructor(userDataDir: string, onChange?: (snapshot: ResourcesSnapshot) => void) {
    this.storeFile = join(userDataDir, 'resources', 'connections.json')
    this.onChange = onChange ?? null
    this.load()
    // RedisManager 通过同一个 onChange 推快照，树和页面不用区分两种引擎的状态来源。
    this.redis = new RedisManager({
      resolve: (id) => this.redisAuth(id),
      onChange: () => this.publish(),
    })
  }

  private load(): void {
    try {
      if (!existsSync(this.storeFile)) return
      const parsed = JSON.parse(readFileSync(this.storeFile, 'utf8')) as Partial<StoredFile>
      if (!Array.isArray(parsed.connections)) return
      this.connections = parsed.connections.filter((item): item is StoredConnection => {
        return Boolean(
          item &&
            typeof item.id === 'string' &&
            typeof item.name === 'string' &&
            (item.kind === 'sqlite' ||
              item.kind === 'mysql' ||
              item.kind === 'postgres' ||
              item.kind === 'redis'),
        )
      })
    } catch {
      // 配置损坏时不要静默覆盖用户文件；让页面显示为空，下次保存前会先写临时文件。
      this.connections = []
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.storeFile), { recursive: true })
    const file: StoredFile = { version: 1, connections: this.connections }
    const temp = `${this.storeFile}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, this.storeFile)
  }

  private summary(connection: StoredConnection): ResourceConnectionSummary {
    return {
      id: connection.id,
      name: connection.name,
      kind: connection.kind,
      file: connection.file,
      host: connection.host,
      port: connection.port,
      database: connection.database,
      username: connection.username,
      hasPassword: Boolean(connection.passwordCipher),
      updatedAt: connection.updatedAt,
    }
  }

  private runtimeFor(id: string): ResourceRuntime {
    return this.runtimes.get(id) ?? { status: 'stopped', url: null, port: null, error: null }
  }

  snapshot(): ResourcesSnapshot {
    const connections = this.connections
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((connection) => this.summary(connection))
    const runtimes: Record<string, ResourceRuntime> = {}
    // 运行状态按会话 key（连接 + 库）保存：同一连接下展开多个库时各自有独立进程。
    for (const [key, runtime] of this.runtimes) runtimes[key] = runtime
    for (const [key, runtime] of Object.entries(this.redis.runtimeSnapshot())) {
      runtimes[key] = runtime
    }
    return { connections, runtimes }
  }

  private publish(): void {
    if (this.disposed) return
    this.onChange?.(this.snapshot())
  }

  private setRuntime(key: string, runtime: ResourceRuntime): void {
    this.runtimes.set(key, runtime)
    this.publish()
  }

  private find(id: string): StoredConnection {
    const connection = this.connections.find((item) => item.id === id)
    if (!connection) throw new Error('连接不存在，可能已被删除')
    return connection
  }

  /**
   * 解析这次操作针对哪个库：SQLite 只有一个文件（null）；
   * 网络库传空时回落到连接配置里的默认库。
   */
  private sessionTarget(connection: StoredConnection, database?: string | null): string | null {
    // Redis 的「库」是编号，不是数据库名；编号同样参与会话 key。
    if (connection.kind === 'redis') {
      return normalizeRedisDb(database ?? connection.database ?? '0')
    }
    if (connection.kind === 'sqlite') return null
    const requested = typeof database === 'string' ? database.trim() : ''
    const target = requested || connection.database
    if (!target) throw new Error('数据库连接信息不完整')
    return target
  }

  private keyOf(id: string, database?: string | null): string {
    return resourceSessionKey(id, this.sessionTarget(this.find(id), database))
  }

  private encrypt(password: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('系统凭据加密不可用，无法保存数据库密码')
    }
    return safeStorage.encryptString(password).toString('base64')
  }

  private decrypt(connection: StoredConnection): string {
    if (!connection.passwordCipher) return ''
    try {
      return safeStorage.decryptString(Buffer.from(connection.passwordCipher, 'base64'))
    } catch {
      throw new Error('数据库密码无法解密，请重新填写密码')
    }
  }

  /**
   * Redis 每次建立新会话时从加密配置里取凭据：密码只在主进程内使用，
   * 不进入任何快照或日志。
   */
  private redisAuth(id: string): RedisAuth {
    const connection = this.find(id)
    if (connection.kind !== 'redis') throw new Error('连接不是 Redis 类型')
    if (!connection.host) throw new Error('Redis 主机不能为空')
    return {
      host: connection.host,
      port: connection.port ?? REDIS_DEFAULT_PORT,
      username: connection.username || null,
      password: connection.passwordCipher ? this.decrypt(connection) : null,
      database: normalizeRedisDb(connection.database ?? '0'),
    }
  }

  async save(input: ResourceConnectionInput): Promise<ResourceSaveResult> {
    if (!input || typeof input !== 'object') throw new Error('连接信息不完整')
    const kind = normalizeKind(input.kind)
    const name = trimText(input.name, 80)
    if (!name) throw new Error('请填写连接名称')

    const existing = input.id ? this.find(input.id) : null
    let file: string | null = null
    let host: string | null = null
    let port: number | null = null
    let database: string | null = null
    let username: string | null = null

    if (kind === 'sqlite') {
      file = ensureAbsoluteFile(input.file)
    } else if (kind === 'redis') {
      const redis = validateRedisInput(input)
      host = redis.host
      port = redis.port
      database = redis.database
      username = redis.username
    } else {
      const network = validateNetworkInput(input, kind)
      host = network.host
      port = network.port
      database = network.database
      username = network.username
    }

    // password 省略 = 保持原密码；空串 = 清除；非空 = 重新加密保存。
    let passwordCipher = existing?.passwordCipher ?? null
    if (kind === 'sqlite') {
      passwordCipher = null
    } else if (typeof input.password === 'string') {
      passwordCipher = input.password ? this.encrypt(input.password) : null
    }

    const now = Date.now()
    const connection: StoredConnection = {
      id: existing?.id ?? randomUUID(),
      name,
      kind,
      file,
      host,
      port,
      database,
      username,
      passwordCipher,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }

    if (existing) {
      const index = this.connections.findIndex((item) => item.id === existing.id)
      this.connections[index] = connection
    } else {
      this.connections.push(connection)
    }
    this.persist()
    this.databasesCache.delete(connection.id)
    // 连接参数变了，旧进程/旧连接不能继续复用，否则页面还在显示上一个数据库。
    if (existing) {
      await this.stop(existing.id)
      // Redis 没有子进程，stop 只把运行状态标成 stopped；改配置后旧会话表也要清掉。
      if (existing.kind === 'redis') this.redis.forget(existing.id)
    }
    this.publish()
    return { id: connection.id, snapshot: this.snapshot() }
  }

  async remove(id: string): Promise<ResourcesSnapshot> {
    this.find(id)
    await this.stop(id)
    this.redis.forget(id)
    this.connections = this.connections.filter((item) => item.id !== id)
    // 会话 key 形如 `${id}\u0000${库名}`：按前缀清掉该连接留下的所有运行状态和缓存。
    const prefix = `${id}\u0000`
    for (const key of [...this.runtimes.keys()]) if (key.startsWith(prefix)) this.runtimes.delete(key)
    for (const key of [...this.erdCache.keys()]) if (key.startsWith(prefix)) this.erdCache.delete(key)
    this.databasesCache.delete(id)
    this.persist()
    this.publish()
    return this.snapshot()
  }

  /**
   * 拉起一个 sql-studio 进程并挂上日志/退出监听。
   * 是否登记进 running 由调用方决定：测试连接用的临时进程不能出现在连接状态里。
   */
  private async spawnEntry(
    connection: StoredConnection,
    target: string | null,
    password: string,
    key: string,
  ): Promise<RunningEntry> {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const args = ['--no-browser', '--no-shutdown', `--address=127.0.0.1:${port}`, connection.kind]
    if (connection.kind === 'sqlite') {
      args.push(connection.file ?? '')
    } else {
      if (!target) throw new Error('数据库连接信息不完整')
      args.push(dsnFor(connection, password, target))
    }
    const child = spawn(resolveBinary(), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const entry: RunningEntry = {
      key,
      connectionId: connection.id,
      database: target,
      child,
      port,
      url,
      tail: [],
      stopping: false,
      exited: null,
    }
    child.stdout?.on('data', (chunk: Buffer) => pushTail(entry, chunk))
    child.stderr?.on('data', (chunk: Buffer) => pushTail(entry, chunk))
    child.on('exit', (code, signal) => {
      entry.exited = { code, signal }
    })
    child.on('error', (error) => {
      entry.exited = entry.exited ?? { code: null, signal: null }
      entry.tail.push(error.message)
    })
    return entry
  }

  async start(id: string, database?: string | null): Promise<ResourcesSnapshot> {
    const connection = this.find(id)
    // Redis 会话由 ioredis 管理，成功/失败都写进同一份 runtimes 快照。
    if (connection.kind === 'redis') {
      const target = normalizeRedisDb(database ?? connection.database ?? '0')
      await this.redis.connect(id, target)
      return this.snapshot()
    }
    const target = this.sessionTarget(connection, database)
    const key = resourceSessionKey(id, target)
    const active = this.running.get(key)
    if (active) {
      this.setRuntime(key, {
        status: 'running',
        url: active.url,
        port: active.port,
        error: null,
      })
      return this.snapshot()
    }

    this.setRuntime(key, { status: 'starting', url: null, port: null, error: null })
    let entry: RunningEntry | null = null
    try {
      const spawned = await this.spawnEntry(connection, target, this.decrypt(connection), key)
      entry = spawned
      this.running.set(key, spawned)
      spawned.child.once('exit', () => {
        if (this.running.get(key) !== spawned) return
        this.running.delete(key)
        if (spawned.stopping) {
          this.setRuntime(key, { status: 'stopped', url: null, port: null, error: null })
        } else {
          const detail = spawned.tail.slice(-4).join(' · ')
          this.setRuntime(key, {
            status: 'failed',
            url: null,
            port: null,
            error:
              detail ||
              `数据库进程已退出（${spawned.exited?.code ?? spawned.exited?.signal ?? 'unknown'}）`,
          })
        }
      })
      await waitForHealth(spawned.url, spawned)
      spawned.exited = null
      this.setRuntime(key, { status: 'running', url: spawned.url, port: spawned.port, error: null })
      return this.snapshot()
    } catch (error) {
      if (entry) {
        entry.stopping = true
        await this.kill(entry)
        this.running.delete(key)
      }
      const message = error instanceof Error ? error.message : '数据库启动失败'
      this.setRuntime(key, { status: 'failed', url: null, port: null, error: message })
      return this.snapshot()
    }
  }

  /**
   * 用表单里还没保存的值试连一次：临时起一个 sql-studio，握手成功就杀掉。
   * 不落盘、不登记运行状态，失败原因原样带回表单。
   */
  async test(input: ResourceConnectionInput): Promise<ResourceTestResult> {
    if (input && typeof input === 'object' && input.kind === 'redis') {
      return this.testRedis(input)
    }
    let entry: RunningEntry | null = null
    try {
      const prepared = this.prepareTest(input)
      entry = await this.spawnEntry(
        prepared.connection,
        prepared.target,
        prepared.password,
        `test\u0000${randomUUID()}`,
      )
      await waitForHealth(entry.url, entry)
      return { ok: true, error: null }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '连接失败' }
    } finally {
      if (entry) {
        entry.stopping = true
        await this.kill(entry)
      }
    }
  }

  private async testRedis(input: ResourceConnectionInput): Promise<ResourceTestResult> {
    try {
      const config = validateRedisInput(input)
      const existing = input.id ? this.find(input.id) : null
      const password =
        typeof input.password === 'string'
          ? input.password
          : existing?.passwordCipher
            ? this.decrypt(existing)
            : ''
      await this.redis.test({
        host: config.host,
        port: config.port,
        username: config.username,
        password,
        database: config.database,
      })
      return { ok: true, error: null }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Redis 连接失败',
      }
    }
  }

  /**
   * 把表单值整理成临时连接；密码规则和保存一致：
   * 填了就用本次输入，留空且是编辑中的连接就沿用已保存的密码。
   */
  private prepareTest(input: ResourceConnectionInput): {
    connection: StoredConnection
    target: string | null
    password: string
  } {
    if (!input || typeof input !== 'object') throw new Error('连接信息不完整')
    const kind = normalizeKind(input.kind)
    if (kind === 'redis') throw new Error('Redis 连接不经过 sql-studio 测试')
    const existing = input.id ? this.find(input.id) : null
    const base = {
      id: existing?.id ?? 'test',
      name: trimText(input.name, 80) || '测试连接',
      kind,
      createdAt: existing?.createdAt ?? 0,
      updatedAt: 0,
    }

    if (kind === 'sqlite') {
      const file = ensureAbsoluteFile(input.file)
      // 文件不存在时 sql-studio 会新建一个空库，测试连接不能悄悄造文件。
      if (!existsSync(file)) throw new Error('SQLite 数据库文件不存在')
      return {
        connection: {
          ...base,
          file,
          host: null,
          port: null,
          database: null,
          username: null,
          passwordCipher: null,
        },
        target: null,
        password: '',
      }
    }

    const network = validateNetworkInput(input, kind)
    let password = ''
    if (typeof input.password === 'string') password = input.password
    else if (existing?.passwordCipher) password = this.decrypt(existing)
    return {
      connection: {
        ...base,
        file: null,
        host: network.host,
        port: network.port,
        database: network.database,
        username: network.username,
        passwordCipher: null,
      },
      target: network.database,
      password,
    }
  }

  private async kill(entry: RunningEntry): Promise<void> {
    if (!entry.child.pid || entry.exited) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        resolve()
      }
      entry.child.once('exit', finish)
      try {
        if (process.platform === 'win32') {
          // sql-studio 是独立进程；/T 防止它再派生的子进程留在后台。
          spawn('taskkill', ['/pid', String(entry.child.pid), '/T', '/F'], { windowsHide: true })
        } else {
          entry.child.kill('SIGTERM')
        }
      } catch {
        finish()
        return
      }
      setTimeout(finish, STOP_TIMEOUT_MS)
    })
    entry.exited = entry.exited ?? { code: null, signal: null }
  }

  async stop(id: string, database?: string | null): Promise<ResourcesSnapshot> {
    const connection = this.find(id)
    if (connection.kind === 'redis') {
      await this.redis.close(id, database ?? null)
      return this.snapshot()
    }
    // 不传库 = 停掉该连接下所有会话（包括启动中/失败的），避免残留状态。
    const keys =
      database === undefined || database === null
        ? [...this.runtimes.keys()].filter((key) => key.startsWith(`${id}\u0000`))
        : [this.keyOf(id, database)]
    await Promise.all(keys.map((key) => this.stopSession(key)))
    if (database === undefined || database === null) {
      const prefix = `${id}\u0000`
      for (const key of [...this.erdCache.keys()]) if (key.startsWith(prefix)) this.erdCache.delete(key)
    }
    return this.snapshot()
  }

  private async stopSession(key: string): Promise<void> {
    const entry = this.running.get(key)
    if (entry) {
      entry.stopping = true
      await this.kill(entry)
      this.running.delete(key)
    }
    this.erdCache.delete(key)
    this.setRuntime(key, { status: 'stopped', url: null, port: null, error: null })
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((key) => this.stopSession(key)))
  }

  async pickSqliteFile(window: BrowserWindow | null): Promise<string | null> {
    const result = window
      ? await dialog.showOpenDialog(window, {
          title: '选择 SQLite 数据库',
          properties: ['openFile'],
          filters: [
            { name: 'SQLite 数据库', extensions: ['db', 'sqlite', 'sqlite3'] },
            { name: '所有文件', extensions: ['*'] },
          ],
        })
      : await dialog.showOpenDialog({
          title: '选择 SQLite 数据库',
          properties: ['openFile'],
          filters: [
            { name: 'SQLite 数据库', extensions: ['db', 'sqlite', 'sqlite3'] },
            { name: '所有文件', extensions: ['*'] },
          ],
        })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }

  async openExternal(url: string): Promise<void> {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('地址无效')
    }
    const allowed = [...this.running.values()].some((entry) => entry.url === `${parsed.protocol}//${parsed.host}`)
    if (!allowed || parsed.protocol !== 'http:') throw new Error('只能打开正在运行的数据库页面')
    await shell.openExternal(url)
  }

  private async request(
    key: string,
    route: string,
    init?: { method?: 'GET' | 'POST'; body?: string },
  ): Promise<unknown> {
    const entry = this.running.get(key)
    if (!entry) throw new Error('数据库未连接，请先展开该库')
    let response: Response
    try {
      response = await fetch(`${entry.url}/api${route}`, {
        method: init?.method ?? 'GET',
        headers: init?.body ? { 'content-type': 'application/json' } : undefined,
        body: init?.body,
        signal: AbortSignal.timeout(30_000),
      })
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '数据库请求失败'
      throw new Error(`数据库请求失败：${plainText(message)}`)
    }
    const text = await response.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!response.ok) {
      throw new Error(errorMessage(data, plainText(text) || `数据库请求失败（HTTP ${response.status}）`))
    }
    return data
  }

  async databases(id: string): Promise<ResourceDatabase[]> {
    const connection = this.find(id)
    if (connection.kind === 'sqlite') {
      // SQLite 一个文件就是一个库，树里仍保留一层，和网络库的结构保持一致。
      return [{ name: basename(connection.file ?? '') || '数据库', system: false }]
    }

    const cached = this.databasesCache.get(id)
    if (cached && Date.now() - cached.at < DATABASES_CACHE_MS) return cached.list

    const key = await this.ensureSession(id)
    const kind = connection.kind as 'mysql' | 'postgres'
    let names: string[]
    try {
      names =
        kind === 'mysql'
          ? await this.rawQuery(key, 'show databases')
          : await this.rawQuery(
              key,
              'select datname from pg_database where datistemplate = false order by datname',
            )
    } catch (error) {
      // MySQL 账号没有 SHOW DATABASES 权限时退回 information_schema（只列有权限的库）。
      if (kind !== 'mysql') throw error
      names = await this.rawQuery(key, 'select schema_name from information_schema.schemata')
    }

    const list = names
      .map((name) => ({ name, system: isSystemDatabase(kind, name) }))
      .sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name))
    this.databasesCache.set(id, { at: Date.now(), list })
    return list
  }

  /** 列库只需要该连接下任意一个已运行实例；一个都没有就先把默认库连上。 */
  private async ensureSession(id: string): Promise<string> {
    const existing = [...this.running.values()].find((entry) => entry.connectionId === id)
    if (existing) return existing.key
    const connection = this.find(id)
    const key = resourceSessionKey(id, this.sessionTarget(connection, null))
    await this.start(id)
    if (!this.running.has(key)) throw new Error(this.runtimeFor(key).error || '数据库连接未启动')
    return key
  }

  private async rawQuery(key: string, sql: string): Promise<string[]> {
    const data = recordOf(
      await this.request(key, '/query', { method: 'POST', body: JSON.stringify({ query: sql }) }),
    )
    return arrayOf(data.rows)
      .map((row) => textOf(arrayOf(row)[0]))
      .filter(Boolean)
  }

  async overview(id: string, database: string | null): Promise<ResourceDatabaseOverview> {
    const data = recordOf(await this.request(this.keyOf(id, database), '/'))
    return {
      name: textOf(data.file_name, 'database'),
      size: textOf(data.db_size, '—'),
      tables: numberOf(data.tables),
      indexes: numberOf(data.indexes),
      triggers: numberOf(data.triggers),
      views: numberOf(data.views),
    }
  }

  async tables(id: string, database: string | null): Promise<ResourceTables> {
    const data = recordOf(await this.request(this.keyOf(id, database), '/tables'))
    const tables = arrayOf(data.tables).map((item) => {
      const table = recordOf(item)
      return { name: textOf(table.name), rows: numberOf(table.count) }
    })
    return {
      tables: tables.filter((table) => table.name).sort((a, b) => a.name.localeCompare(b.name)),
      views: arrayOf(data.views).map((view) => textOf(view)).filter(Boolean).sort(),
    }
  }

  async table(id: string, database: string | null, name: string): Promise<ResourceTableInfo> {
    if (!name.trim()) throw new Error('表名不能为空')
    const data = recordOf(
      await this.request(this.keyOf(id, database), `/tables/${encodeURIComponent(name)}`),
    )
    return {
      name: textOf(data.name, name),
      sql: textOf(data.sql),
      rowCount: numberOf(data.row_count),
      indexCount: numberOf(data.index_count),
      columnCount: numberOf(data.column_count),
      tableSize: textOf(data.table_size, '—'),
    }
  }

  async tableData(
    id: string,
    database: string | null,
    name: string,
    page: number,
  ): Promise<ResourceTableData> {
    if (!name.trim()) throw new Error('表名不能为空')
    const pageNumber = Number.isInteger(page) && page >= 0 ? page : 0
    const data = recordOf(
      await this.request(
        this.keyOf(id, database),
        `/tables/${encodeURIComponent(name)}/data?page=${pageNumber}`,
      ),
    )
    const columns = arrayOf(data.columns).map((column) => textOf(column)).filter(Boolean)
    const rows = arrayOf(data.rows).map((row) => {
      const values = arrayOf(row)
      return columns.map((_, index) => cellOf(values[index]))
    })
    return { columns, rows }
  }

  async tableColumns(
    id: string,
    database: string | null,
    name: string,
  ): Promise<ResourceColumnInfo[]> {
    const key = this.keyOf(id, database)
    const cached = this.erdCache.get(key)
    if (!cached || Date.now() - cached.at > ERD_CACHE_MS) {
      const data = recordOf(await this.request(key, '/erd'))
      const tables = arrayOf(data.tables).map((item) => {
        const table = recordOf(item)
        return {
          name: textOf(table.name),
          columns: arrayOf(table.columns).map((column) => {
            const value = recordOf(column)
            return {
              name: textOf(value.name),
              dataType: textOf(value.data_type),
              nullable: value.nullable === true,
              primaryKey: value.is_primary_key === true,
            }
          }),
        }
      })
      this.erdCache.set(key, { at: Date.now(), tables })
    }
    return this.erdCache.get(key)?.tables.find((table) => table.name === name)?.columns ?? []
  }

  async query(id: string, database: string | null, sql: string): Promise<ResourceTableData> {
    const statement = typeof sql === 'string' ? sql.trim() : ''
    if (!statement) throw new Error('请输入 SQL')
    if (statement.length > 200_000) throw new Error('SQL 过长')
    if (!isReadOnlyQuery(statement)) throw new Error('当前版本只允许查询语句（SELECT / WITH / SHOW / EXPLAIN 等）')
    const data = recordOf(
      await this.request(this.keyOf(id, database), '/query', {
        method: 'POST',
        body: JSON.stringify({ query: statement }),
      }),
    )
    const columns = arrayOf(data.columns).map((column) => textOf(column)).filter(Boolean)
    const rows = arrayOf(data.rows).map((row) => {
      const values = arrayOf(row)
      return columns.map((_, index) => cellOf(values[index]))
    })
    return { columns, rows }
  }

  async redisKeys(
    id: string,
    database: string | null,
    pattern: string,
    cursor: string,
  ): Promise<RedisKeyList> {
    this.find(id)
    return this.redis.keys(id, database, pattern, cursor)
  }

  async redisKey(id: string, database: string | null, key: string): Promise<RedisKeyValue> {
    this.find(id)
    return this.redis.value(id, database, key)
  }

  async redisDbSize(id: string, database: string | null): Promise<number> {
    this.find(id)
    return this.redis.dbSize(id, database)
  }

  async redisDeleteKey(id: string, database: string | null, key: string): Promise<number> {
    this.find(id)
    return this.redis.deleteKey(id, database, key)
  }

  version(): string {
    return SQL_STUDIO_VERSION
  }

  dispose(): void {
    this.disposed = true
    this.redis.dispose()
    void this.stopAll()
  }
}

export function registerResourcesIpc(manager: SqlStudioManager, getWindow: () => BrowserWindow | null): () => void {
  ipcMain.handle('resources:list', () => manager.snapshot())
  ipcMain.handle('resources:save', (_event, input: ResourceConnectionInput) => manager.save(input))
  ipcMain.handle('resources:test', (_event, input: unknown) =>
    manager.test(input as ResourceConnectionInput),
  )
  ipcMain.handle('resources:remove', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.remove(id)
  })
  ipcMain.handle('resources:start', (_event, id: unknown, database: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.start(id, databaseArg(database))
  })
  ipcMain.handle('resources:stop', (_event, id: unknown, database: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.stop(id, databaseArg(database))
  })
  ipcMain.handle('resources:databases', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.databases(id)
  })
  ipcMain.handle('resources:pick-file', () => manager.pickSqliteFile(getWindow()))
  ipcMain.handle('resources:open-external', (_event, url: unknown) => {
    if (typeof url !== 'string') throw new Error('地址无效')
    return manager.openExternal(url)
  })
  ipcMain.handle('resources:overview', (_event, id: unknown, database: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.overview(id, databaseArg(database))
  })
  ipcMain.handle('resources:tables', (_event, id: unknown, database: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.tables(id, databaseArg(database))
  })
  ipcMain.handle('resources:table', (_event, id: unknown, database: unknown, name: unknown) => {
    if (typeof id !== 'string' || typeof name !== 'string') throw new Error('表名无效')
    return manager.table(id, databaseArg(database), name)
  })
  ipcMain.handle(
    'resources:table-data',
    (_event, id: unknown, database: unknown, name: unknown, page: unknown) => {
      if (typeof id !== 'string' || typeof name !== 'string') throw new Error('表名无效')
      return manager.tableData(id, databaseArg(database), name, Number(page))
    },
  )
  ipcMain.handle(
    'resources:table-columns',
    (_event, id: unknown, database: unknown, name: unknown) => {
      if (typeof id !== 'string' || typeof name !== 'string') throw new Error('表名无效')
      return manager.tableColumns(id, databaseArg(database), name)
    },
  )
  ipcMain.handle('resources:query', (_event, id: unknown, database: unknown, sql: unknown) => {
    if (typeof id !== 'string' || typeof sql !== 'string') throw new Error('查询无效')
    return manager.query(id, databaseArg(database), sql)
  })
  ipcMain.handle(
    'resources:redis-keys',
    (_event, id: unknown, database: unknown, pattern: unknown, cursor: unknown) => {
      if (typeof id !== 'string') throw new Error('连接 id 无效')
      if (typeof pattern !== 'string') throw new Error('匹配模式无效')
      if (typeof cursor !== 'string') throw new Error('游标无效')
      return manager.redisKeys(id, databaseArg(database), pattern, cursor)
    },
  )
  ipcMain.handle('resources:redis-key', (_event, id: unknown, database: unknown, key: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    if (typeof key !== 'string' || !key.trim()) throw new Error('键名无效')
    if (key.length > 1024) throw new Error('键名过长')
    return manager.redisKey(id, databaseArg(database), key)
  })
  ipcMain.handle('resources:redis-dbsize', (_event, id: unknown, database: unknown) => {
    if (typeof id !== 'string') throw new Error('连接 id 无效')
    return manager.redisDbSize(id, databaseArg(database))
  })
  ipcMain.handle(
    'resources:redis-delete-key',
    (_event, id: unknown, database: unknown, key: unknown) => {
      if (typeof id !== 'string') throw new Error('连接 id 无效')
      if (typeof key !== 'string' || !key.trim()) throw new Error('键名无效')
      if (key.length > 1024) throw new Error('键名过长')
      return manager.redisDeleteKey(id, databaseArg(database), key)
    },
  )
  return () => {
    for (const channel of [
      'resources:list',
      'resources:save',
      'resources:test',
      'resources:remove',
      'resources:start',
      'resources:stop',
      'resources:databases',
      'resources:pick-file',
      'resources:open-external',
      'resources:overview',
      'resources:tables',
      'resources:table',
      'resources:table-data',
      'resources:table-columns',
      'resources:query',
      'resources:redis-keys',
      'resources:redis-key',
      'resources:redis-dbsize',
      'resources:redis-delete-key',
    ]) {
      ipcMain.removeHandler(channel)
    }
  }
}