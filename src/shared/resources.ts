/**
 * 资源页的数据库连接模型。
 *
 * 渲染层只拿到连接摘要和运行状态，密码永不出现在这里；主进程负责
 * safeStorage 加密和连接会话的生命周期（SQL 是 sql-studio 进程，Redis 是 ioredis 连接）。
 */

import type { RedisKeyList, RedisKeyValue } from './redis'

export type ResourceKind = 'sqlite' | 'mysql' | 'postgres' | 'redis'

export interface ResourceConnectionInput {
  id?: string
  name: string
  kind: ResourceKind
  /** SQLite 文件绝对路径。 */
  file?: string
  host?: string
  port?: number
  database?: string
  username?: string
  /**
   * 新建或修改密码。编辑时省略表示保持原密码；空字符串表示清除。
   * 该字段只出现在 IPC 请求里，不会随摘要返回。
   */
  password?: string
}

export interface ResourceConnectionSummary {
  id: string
  name: string
  kind: ResourceKind
  file: string | null
  host: string | null
  port: number | null
  database: string | null
  username: string | null
  hasPassword: boolean
  updatedAt: number
}

export type ResourceRuntimeStatus = 'stopped' | 'starting' | 'running' | 'failed'

export interface ResourceRuntime {
  status: ResourceRuntimeStatus
  url: string | null
  port: number | null
  error: string | null
}

export interface ResourcesSnapshot {
  connections: ResourceConnectionSummary[]
  /** key = resourceSessionKey(connectionId, database)，同一个连接可以同时开着多个库。 */
  runtimes: Record<string, ResourceRuntime>
}

/**
 * 运行实例的 key：sql-studio 一个进程只连一个库，所以「连接 + 库」才是一次会话。
 * 用 NUL 分隔，库名里出现 : 或 :: 也不会和连接 id 混在一起。
 */
export function resourceSessionKey(connectionId: string, database: string | null): string {
  return `${connectionId}\u0000${database ?? ''}`
}

export interface ResourceDatabase {
  name: string
  /** information_schema、mysql 这类系统库：默认弱化显示，不和业务库混排。 */
  system: boolean
}

export interface ResourceSaveResult {
  id: string
  snapshot: ResourcesSnapshot
}

export type ResourceCell = string | number | boolean | null

export interface ResourceDatabaseOverview {
  name: string
  size: string
  tables: number
  indexes: number
  triggers: number
  views: number
}

export interface ResourceTableSummary {
  name: string
  rows: number
}

export interface ResourceTables {
  tables: ResourceTableSummary[]
  views: string[]
}

export interface ResourceTableInfo {
  name: string
  sql: string
  rowCount: number
  indexCount: number
  columnCount: number
  tableSize: string
}

export interface ResourceTableData {
  columns: string[]
  rows: ResourceCell[][]
}

export interface ResourceColumnInfo {
  name: string
  dataType: string
  nullable: boolean
  primaryKey: boolean
}

export interface ResourceErdTable {
  name: string
  columns: ResourceColumnInfo[]
}

export interface ResourceErd {
  tables: ResourceErdTable[]
}

/**
 * 「测试连接」的结果。测试会临时拉起 sql-studio 做一次真实握手，失败原因直接回给表单，
 * 因此这里用普通结果对象而不是抛异常，避免 IPC 把错误消息包成 "Error invoking remote method"。
 */
export interface ResourceTestResult {
  ok: boolean
  error: string | null
}

export interface ResourcesApi {
  list: () => Promise<ResourcesSnapshot>
  save: (input: ResourceConnectionInput) => Promise<ResourceSaveResult>
  /** 用尚未保存的表单值试连：不会落盘，也不会进入连接列表或运行状态。 */
  test: (input: ResourceConnectionInput) => Promise<ResourceTestResult>
  remove: (id: string) => Promise<ResourcesSnapshot>
  /** database 省略/null = 连接配置里的默认库；SQLite 只有单文件，忽略该参数。 */
  start: (id: string, database?: string | null) => Promise<ResourcesSnapshot>
  /** database 省略/null = 停掉这个连接下的所有库；传库名只停单个库。 */
  stop: (id: string, database?: string | null) => Promise<ResourcesSnapshot>
  databases: (id: string) => Promise<ResourceDatabase[]>
  /** Redis：按 SCAN 游标翻页读键；pattern 为空等于匹配全部键。 */
  redisKeys: (id: string, database: string | null, pattern: string, cursor: string) => Promise<RedisKeyList>
  /** Redis：读一个键的类型、过期时间和值（各集合类型只带一页元素）。 */
  redisKey: (id: string, database: string | null, key: string) => Promise<RedisKeyValue>
  /** Redis：DBSIZE，用来在工具栏显示当前库的键总数。 */
  redisDbSize: (id: string, database: string | null) => Promise<number>
  /** Redis：删除单个键，返回实际删除数量（0 表示键已不存在）。 */
  redisDeleteKey: (id: string, database: string | null, key: string) => Promise<number>
  pickSqliteFile: () => Promise<string | null>
  openExternal: (url: string) => Promise<void>
  overview: (id: string, database: string | null) => Promise<ResourceDatabaseOverview>
  tables: (id: string, database: string | null) => Promise<ResourceTables>
  table: (id: string, database: string | null, name: string) => Promise<ResourceTableInfo>
  tableData: (
    id: string,
    database: string | null,
    name: string,
    page: number,
  ) => Promise<ResourceTableData>
  tableColumns: (id: string, database: string | null, name: string) => Promise<ResourceColumnInfo[]>
  query: (id: string, database: string | null, sql: string) => Promise<ResourceTableData>
  onChanged: (callback: (snapshot: ResourcesSnapshot) => void) => () => void
}

/**
 * 资源页是只读客户端：SQL 框只放行查询语句，写操作留给后续版本。
 * 这里先剥掉注释和字符串，避免列名/字面量里的 delete 等单词误报。
 */
export function isReadOnlyQuery(sql: string): boolean {
  let text = ''
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]
    const next = sql[index + 1]
    if (char === '-' && next === '-') {
      index += 1
      while (index + 1 < sql.length && sql[index + 1] !== '\n') index += 1
      text += ' '
      continue
    }
    if (char === '/' && next === '*') {
      index += 1
      while (index + 1 < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) index += 1
      index += 1
      text += ' '
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      const quote = char
      index += 1
      while (index < sql.length) {
        if (sql[index] === '\\') {
          index += 1
        } else if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            index += 1
          } else {
            break
          }
        }
        index += 1
      }
      text += ' '
      continue
    }
    text += char
  }

  let statement = text.trim()
  if (!statement) return false
  if (statement.endsWith(';')) statement = statement.slice(0, -1).trimEnd()
  if (statement.includes(';')) return false
  if (!/^(select|with|show|describe|desc|explain|values|table)\b/i.test(statement)) return false
  if (
    /\b(insert|update|delete|merge|replace|create|alter|drop|truncate|grant|revoke|call|do|copy|load|attach|detach|vacuum|pragma|set|use)\b/i.test(
      statement,
    )
  ) {
    return false
  }
  return !/\binto\s+(outfile|dumpfile)\b|\bfor\s+update\b|\block\s+in\s+share\s+mode\b/i.test(statement)
}

/**
 * sql-studio 接收标准数据库 URL；用户名/密码里的 @ : / 必须先编码，
 * 否则会被 URL 解析成主机/端口的一部分。
 */
export function buildResourceUrl(
  kind: 'mysql' | 'postgres',
  username: string,
  password: string,
  host: string,
  port: number,
  database: string,
): string {
  const auth = password
    ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}`
    : encodeURIComponent(username)
  return `${kind}://${auth}@${host}:${port}/${encodeURIComponent(database)}`
}