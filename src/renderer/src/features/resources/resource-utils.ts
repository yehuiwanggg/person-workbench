import type {
  ResourceConnectionSummary,
  ResourceKind,
  ResourceRuntime,
  ResourceRuntimeStatus,
  ResourcesSnapshot,
} from '../../../../shared/resources'

export const KIND_LABELS: Record<ResourceKind, string> = {
  sqlite: 'SQLite',
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
}

export const DEFAULT_PORTS: Record<'mysql' | 'postgres' | 'redis', number> = {
  mysql: 3306,
  postgres: 5432,
  redis: 6379,
}

const STATUS_LABELS: Record<ResourceRuntimeStatus, string> = {
  stopped: '未连接',
  starting: '连接中',
  running: '已连接',
  failed: '连接失败',
}

const STATUS_RANK: Record<ResourceRuntimeStatus, number> = {
  stopped: 0,
  failed: 1,
  starting: 2,
  running: 3,
}

export function kindLabel(kind: ResourceKind): string {
  return KIND_LABELS[kind]
}

export function isRedisConnection(connection: ResourceConnectionSummary): boolean {
  return connection.kind === 'redis'
}

export function connectionTarget(connection: ResourceConnectionSummary): string {
  if (connection.kind === 'sqlite') {
    const parts = (connection.file ?? '').split(/[\\/]/)
    return parts[parts.length - 1] || connection.file || ''
  }
  const auth = connection.username ? `${connection.username}@` : ''
  if (connection.kind === 'redis') {
    return `${auth}${connection.host ?? ''}:${connection.port ?? DEFAULT_PORTS.redis}`
  }
  return `${auth}${connection.host ?? ''}:${connection.port ?? ''}/${connection.database ?? ''}`
}

/**
 * 一个连接下可能有多个库同时在线：优先展示 running，其次 starting/failed。
 * Redis 和 SQL 的会话 key 都是「连接 id + 库」，可以共用这段聚合。
 */
export function aggregateRuntime(
  snapshot: ResourcesSnapshot | null | undefined,
  connectionId: string,
): ResourceRuntime | undefined {
  const prefix = `${connectionId}\u0000`
  let picked: ResourceRuntime | undefined
  for (const [key, runtime] of Object.entries(snapshot?.runtimes ?? {})) {
    if (!key.startsWith(prefix)) continue
    if (!picked || STATUS_RANK[runtime.status] > STATUS_RANK[picked.status]) {
      picked = runtime
    }
  }
  return picked
}

export function runtimeLabel(runtime: ResourceRuntime | undefined): string {
  return STATUS_LABELS[runtime?.status ?? 'stopped']
}

export function isBusy(runtime: ResourceRuntime | undefined): boolean {
  return runtime?.status === 'starting'
}

export function isOpen(runtime: ResourceRuntime | undefined): boolean {
  return runtime?.status === 'running' && Boolean(runtime.url)
}