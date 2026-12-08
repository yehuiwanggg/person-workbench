/**
 * Redis 浏览会话：读操作 + 单键删除。
 *
 * 这里不嵌入任何第三方页面：Redis 没有 sql-studio 这种可无头托管的查看器，
 * 所以主进程直接用 ioredis 连接，提供「库 → 键 → 类型/TTL/值」的读操作和单键 DEL。
 * 会话按 resourceSessionKey(连接 id, 库号) 区分，同一个连接可以同时开多个库。
 */

import Redis from 'ioredis'
import type { RedisOptions } from 'ioredis'
import {
  decodeRedisText,
  isRedisKeyType,
  normalizeRedisDb,
  normalizeRedisPattern,
  REDIS_KEY_PAGE_SIZE,
  REDIS_SCAN_COUNT,
  REDIS_VALUE_MAX_BYTES,
  REDIS_VALUE_PAGE_SIZE,
  type RedisKeyList,
  type RedisKeySummary,
  type RedisKeyValue,
  type RedisStreamEntry,
} from '../../shared/redis'
import { resourceSessionKey, type ResourceRuntime } from '../../shared/resources'

/** 建立连接需要的凭据；由 SqlStudioManager 从加密连接配置里解出来。 */
export interface RedisAuth {
  host: string
  port: number
  username: string | null
  password: string | null
  /** 连接配置里保存的默认库号。 */
  database: string
}

export interface RedisManagerOptions {
  resolve: (connectionId: string) => Promise<RedisAuth> | RedisAuth
  onChange: () => void
}

interface RedisClientEntry {
  client: Redis
  connectionId: string
  database: string
  port: number
}

export type RedisRuntimeSnapshot = Record<string, ResourceRuntime>

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

export function redisDbKey(connectionId: string, database: string): string {
  return resourceSessionKey(connectionId, database)
}

export class RedisManager {
  private readonly clients = new Map<string, RedisClientEntry>()
  private readonly pending = new Map<string, Promise<void>>()
  private readonly runtimes = new Map<string, ResourceRuntime>()
  private disposed = false

  constructor(private readonly options: RedisManagerOptions) {}

  runtimeSnapshot(): RedisRuntimeSnapshot {
    return Object.fromEntries(this.runtimes.entries())
  }

  async connect(connectionId: string, database?: string | null): Promise<void> {
    if (this.disposed) throw new Error('Redis 管理器已释放')
    const db = normalizeRedisDb(database ?? undefined)
    const key = redisDbKey(connectionId, db)
    if (this.clients.has(key)) return
    const running = this.pending.get(key)
    if (running) return running
    const task = this.open(connectionId, db, key)
    this.pending.set(key, task)
    try {
      await task
    } finally {
      this.pending.delete(key)
    }
  }

  private async open(connectionId: string, db: string, key: string): Promise<void> {
    let auth: RedisAuth
    try {
      auth = await this.options.resolve(connectionId)
    } catch (error) {
      this.setRuntime(key, {
        status: 'failed',
        url: null,
        port: null,
        error: messageOf(error),
      })
      throw error
    }
    this.setRuntime(key, { status: 'starting', url: null, port: auth.port, error: null })
    const client = this.createClient(auth, db)
    try {
      await client.connect()
      await client.ping()
    } catch (error) {
      client.disconnect()
      const message = messageOf(error)
      this.setRuntime(key, {
        status: 'failed',
        url: null,
        port: auth.port,
        error: /NOAUTH|WRONGPASS|invalid username-password/i.test(message)
          ? 'Redis 认证失败，请检查用户名和密码'
          : /ECONNREFUSED/.test(message)
            ? `无法连接到 ${auth.host}:${auth.port}（连接被拒绝）`
            : message,
      })
      throw new Error(message)
    }
    // 连接失败时 ioredis 会 emit error；不挂监听会让 Electron 主进程抛未捕获异常。
    this.clients.set(key, {
      client,
      connectionId,
      database: db,
      port: auth.port,
    })
    this.setRuntime(key, { status: 'running', url: null, port: auth.port, error: null })
  }

  /** 用临时连接试连并立即释放，不进入运行状态，也不落盘。 */
  async test(auth: RedisAuth): Promise<void> {
    const db = normalizeRedisDb(auth.database)
    const client = this.createClient(auth, db)
    try {
      await client.connect()
      await client.ping()
    } finally {
      client.disconnect()
    }
  }

  private createClient(auth: RedisAuth, database: string): Redis {
    const options: RedisOptions = {
      host: auth.host,
      port: auth.port,
      db: Number(database),
      lazyConnect: true,
      connectTimeout: 4000,
      commandTimeout: 8000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    }
    // 空用户名/密码不传，避免 Redis 5 及更早版本把空串当成 ACL 用户。
    if (auth.username) options.username = auth.username
    if (auth.password) options.password = auth.password
    const client = new Redis(options)
    client.on('error', () => {
      // 连接/命令错误由具体调用的 promise 反映，这里只阻止 ioredis 抛出未处理的 error 事件。
    })
    return client
  }

  async keys(
    connectionId: string,
    database: string | null,
    pattern: string,
    cursor: string,
  ): Promise<RedisKeyList> {
    const { client } = await this.ensureClient(connectionId, database)
    const match = normalizeRedisPattern(pattern)
    let current = /^\d+$/.test(cursor) ? cursor : '0'
    let scanned = 0
    let iterations = 0
    const seen = new Set<string>()
    const batch: string[] = []
    // SCAN 一次可能只给很少甚至 0 个键；攒够一页再返回，避免前端频繁空翻页。
    do {
      const [next, keys] = await client.scan(
        current,
        'MATCH',
        match,
        'COUNT',
        REDIS_SCAN_COUNT,
      )
      current = String(next)
      scanned += keys.length
      for (const key of keys) {
        if (seen.has(key)) continue
        seen.add(key)
        batch.push(key)
      }
      iterations += 1
    } while (current !== '0' && batch.length < REDIS_KEY_PAGE_SIZE && iterations < 10)

    const summaries: RedisKeySummary[] = []
    if (batch.length > 0) {
      // 类型和 TTL 用 pipeline 一次取回，避免 500 个键变成 1000 次往返。
      const pipeline = client.pipeline()
      for (const key of batch) {
        pipeline.type(key)
        pipeline.ttl(key)
      }
      const results = await pipeline.exec()
      batch.forEach((key, index) => {
        const typeReply = results?.[index * 2]
        const ttlReply = results?.[index * 2 + 1]
        const typeValue = String(typeReply?.[1] ?? 'none')
        if (!isRedisKeyType(typeValue)) return
        summaries.push({ key, type: typeValue, ttl: Number(ttlReply?.[1] ?? -2) })
      })
    }
    return { cursor: current, keys: summaries, scanned }
  }

  async value(connectionId: string, database: string | null, key: string): Promise<RedisKeyValue> {
    const name = key.trim()
    if (!name) throw new Error('键名不能为空')
    const { client } = await this.ensureClient(connectionId, database)
    const typeValue = String(await client.type(name))
    if (!isRedisKeyType(typeValue)) {
      throw new Error('键不存在或已过期（可能刚被其他客户端删除）')
    }
    const ttl = await client.ttl(name)
    const size = await this.memoryUsage(client, name)
    const value: RedisKeyValue = {
      key: name,
      type: typeValue,
      ttl,
      size,
      total: 0,
      truncated: false,
      text: null,
      binary: false,
      items: [],
      fields: [],
      entries: [],
      streams: [],
    }

    switch (typeValue) {
      case 'string': {
        const buffer = await client.getBuffer(name)
        if (!buffer) throw new Error('键不存在或已过期（可能刚被其他客户端删除）')
        const shown = buffer.subarray(0, REDIS_VALUE_MAX_BYTES)
        const decoded = decodeRedisText(shown)
        value.text = decoded.text
        value.binary = decoded.binary
        value.total = buffer.length
        value.truncated = buffer.length > REDIS_VALUE_MAX_BYTES
        break
      }
      case 'list': {
        value.total = await client.llen(name)
        value.items = await client.lrange(name, 0, REDIS_VALUE_PAGE_SIZE - 1)
        value.truncated = value.total > value.items.length
        break
      }
      case 'set': {
        value.total = await client.scard(name)
        // 不用 SMEMBERS：大集合会一次拉全量，SCAN 只取一页。
        const [, members] = await client.sscan(name, '0', 'COUNT', REDIS_VALUE_PAGE_SIZE)
        value.items = members.slice(0, REDIS_VALUE_PAGE_SIZE)
        value.truncated = value.total > value.items.length
        break
      }
      case 'hash': {
        value.total = await client.hlen(name)
        const [, flat] = await client.hscan(name, '0', 'COUNT', REDIS_VALUE_PAGE_SIZE)
        value.fields = pairs(flat).map(([field, fieldValue]) => ({
          field,
          value: fieldValue,
        }))
        value.truncated = value.total > value.fields.length
        break
      }
      case 'zset': {
        value.total = await client.zcard(name)
        const rows = await client.zrange(name, 0, REDIS_VALUE_PAGE_SIZE - 1, 'WITHSCORES')
        value.entries = pairs(rows).map(([member, score]) => ({ member, score }))
        value.truncated = value.total > value.entries.length
        break
      }
      case 'stream': {
        value.total = await client.xlen(name)
        const rows = (await client.xrange(name, '-', '+', 'COUNT', REDIS_VALUE_PAGE_SIZE)) as Array<
          [string, string[]]
        >
        value.streams = rows.map(([id, fields]): RedisStreamEntry => ({
          id,
          fields: pairs(fields).map(([field, fieldValue]) => ({ field, value: fieldValue })),
        }))
        value.truncated = value.total > value.streams.length
        break
      }
    }
    return value
  }

  async dbSize(connectionId: string, database: string | null): Promise<number> {
    const { client } = await this.ensureClient(connectionId, database)
    return client.dbsize()
  }

  /**
   * 删除单个键，返回实际删除数量（0 表示键已不存在）。
   *
   * 只提供单键删除：按模式批量删除没有事务和回收站，模式写错会连带删掉
   * 正在被业务使用的键，所以界面上不做批量入口。
   */
  async deleteKey(connectionId: string, database: string | null, key: string): Promise<number> {
    const name = key.trim()
    if (!name) throw new Error('键名不能为空')
    const { client } = await this.ensureClient(connectionId, database)
    return client.del(name)
  }

  async close(connectionId: string, database?: string | null): Promise<void> {
    const prefix = `${connectionId}\u0000`
    const targetKeys =
      database === undefined || database === null
        ? [...new Set([...this.clients.keys(), ...this.runtimes.keys()])].filter((key) =>
            key.startsWith(prefix),
          )
        : [redisDbKey(connectionId, normalizeRedisDb(database))]
    let changed = false
    for (const key of targetKeys) {
      const entry = this.clients.get(key)
      if (entry) {
        entry.client.disconnect()
        this.clients.delete(key)
      }
      const runtime = this.runtimes.get(key)
      if (runtime && runtime.status !== 'stopped') {
        // setRuntime 会触发 onChange，一次断开只发一次快照即可。
        this.setRuntime(key, { status: 'stopped', url: null, port: runtime.port, error: null })
        changed = true
      }
    }
    if (!changed) this.options.onChange()
  }

  /** 连接被删除或改配置时清掉它留下的会话和状态，不再推送快照。 */
  forget(connectionId: string): void {
    const prefix = `${connectionId}\u0000`
    for (const [key, entry] of [...this.clients.entries()]) {
      if (!key.startsWith(prefix)) continue
      entry.client.disconnect()
      this.clients.delete(key)
    }
    for (const key of [...this.runtimes.keys()]) {
      if (key.startsWith(prefix)) this.runtimes.delete(key)
    }
  }

  async closeAll(): Promise<void> {
    for (const entry of this.clients.values()) entry.client.disconnect()
    this.clients.clear()
    for (const key of [...this.runtimes.keys()]) {
      this.setRuntime(key, { status: 'stopped', url: null, port: null, error: null })
    }
  }

  dispose(): void {
    this.disposed = true
    for (const entry of this.clients.values()) entry.client.disconnect()
    this.clients.clear()
    this.pending.clear()
    this.runtimes.clear()
  }

  private async ensureClient(
    connectionId: string,
    database: string | null,
  ): Promise<RedisClientEntry> {
    const db = normalizeRedisDb(database ?? undefined)
    const key = redisDbKey(connectionId, db)
    const existing = this.clients.get(key)
    if (existing) return existing
    await this.connect(connectionId, db)
    const entry = this.clients.get(key)
    if (!entry) throw new Error('Redis 未连接，请先连接该库')
    return entry
  }

  private async memoryUsage(client: Redis, key: string): Promise<number | null> {
    try {
      // MEMORY USAGE 是 Redis 4+ 命令；托管服务可能禁用，失败不影响浏览其他字段。
      const reply = await client.call('MEMORY', 'USAGE', key)
      return typeof reply === 'number' ? reply : null
    } catch {
      return null
    }
  }

  private setRuntime(key: string, runtime: ResourceRuntime): void {
    this.runtimes.set(key, runtime)
    this.options.onChange()
  }
}

/** Redis 的 *SCAN 返回扁平数组 [field1, value1, field2, value2...]，转成二维。 */
function pairs(flat: string[]): Array<[string, string]> {
  const result: Array<[string, string]> = []
  for (let index = 0; index + 1 < flat.length; index += 2) {
    result.push([flat[index], flat[index + 1]])
  }
  return result
}