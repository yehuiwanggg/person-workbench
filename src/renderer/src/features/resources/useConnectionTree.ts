import { useCallback, useRef, useState } from 'react'
import type { ResourceDatabase, ResourceTables } from '../../../../shared/resources'
import { resourceSessionKey } from '../../../../shared/resources'
import { errorText } from './database-utils'
import type { ResourcesController } from './useResources'

export interface ConnectionNodeState {
  databases: ResourceDatabase[]
  loading: boolean
  error: string | null
}

export interface DatabaseNodeState {
  tables: ResourceTables | null
  loading: boolean
  error: string | null
}

export interface ConnectionTreeController {
  expandedConnections: Set<string>
  expandedDatabases: Set<string>
  connections: Record<string, ConnectionNodeState | undefined>
  databases: Record<string, DatabaseNodeState | undefined>
  toggleConnection: (id: string) => void
  toggleDatabase: (id: string, database: string | null) => void
  loadDatabases: (id: string) => Promise<void>
  loadTables: (id: string, database: string | null) => Promise<void>
  dropConnection: (id: string) => void
}

/**
 * 树的展开状态和懒加载数据。
 *
 * 展开连接只列库；展开库才为该库启动 sql-studio 会话并读表。
 * 折叠不会停进程，用户来回点同一棵树时不用反复等进程启动。
 */
export function useConnectionTree(resources: ResourcesController): ConnectionTreeController {
  const [expandedConnections, setExpandedConnections] = useState<Set<string>>(new Set())
  const [expandedDatabases, setExpandedDatabases] = useState<Set<string>>(new Set())
  const [connections, setConnections] = useState<Record<string, ConnectionNodeState | undefined>>({})
  const [databases, setDatabases] = useState<Record<string, DatabaseNodeState | undefined>>({})
  const pending = useRef(new Set<string>())

  const loadDatabases = useCallback(
    async (id: string): Promise<void> => {
      const guard = `c:${id}`
      if (pending.current.has(guard)) return
      pending.current.add(guard)
      setConnections((current) => ({
        ...current,
        [id]: { databases: current[id]?.databases ?? [], loading: true, error: null },
      }))
      try {
        const list = await resources.databases(id)
        setConnections((current) => ({
          ...current,
          [id]: { databases: list, loading: false, error: null },
        }))
      } catch (cause) {
        setConnections((current) => ({
          ...current,
          [id]: { databases: [], loading: false, error: errorText(cause) },
        }))
      } finally {
        pending.current.delete(guard)
      }
    },
    [resources],
  )

  const loadTables = useCallback(
    async (id: string, database: string | null): Promise<void> => {
      const key = resourceSessionKey(id, database)
      const guard = `d:${key}`
      if (pending.current.has(guard)) return
      pending.current.add(guard)
      setDatabases((current) => ({
        ...current,
        [key]: { tables: current[key]?.tables ?? null, loading: true, error: null },
      }))
      try {
        const snapshot = await resources.start(id, database)
        if (!snapshot) throw new Error('数据库连接失败')
        const runtime = snapshot.runtimes[key]
        if (runtime && runtime.status !== 'running') {
          throw new Error(runtime.error || '数据库连接失败')
        }
        const tables = await resources.tables(id, database)
        setDatabases((current) => ({ ...current, [key]: { tables, loading: false, error: null } }))
      } catch (cause) {
        setDatabases((current) => ({
          ...current,
          [key]: { tables: null, loading: false, error: errorText(cause) },
        }))
      } finally {
        pending.current.delete(guard)
      }
    },
    [resources],
  )

  const toggleConnection = useCallback(
    (id: string): void => {
      const next = new Set(expandedConnections)
      if (next.has(id)) {
        next.delete(id)
        setExpandedConnections(next)
        return
      }
      next.add(id)
      setExpandedConnections(next)
      void loadDatabases(id)
    },
    [expandedConnections, loadDatabases],
  )

  const toggleDatabase = useCallback(
    (id: string, database: string | null): void => {
      const key = resourceSessionKey(id, database)
      const next = new Set(expandedDatabases)
      if (next.has(key)) {
        next.delete(key)
        setExpandedDatabases(next)
        return
      }
      next.add(key)
      setExpandedDatabases(next)
      void loadTables(id, database)
    },
    [expandedDatabases, loadTables],
  )

  const dropConnection = useCallback((id: string): void => {
    const prefix = `${id}\u0000`
    setConnections((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setDatabases((current) => {
      const next: Record<string, DatabaseNodeState | undefined> = {}
      for (const [key, value] of Object.entries(current)) {
        if (!key.startsWith(prefix)) next[key] = value
      }
      return next
    })
    setExpandedConnections((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    })
    setExpandedDatabases((current) => {
      const next = new Set<string>()
      for (const key of current) if (!key.startsWith(prefix)) next.add(key)
      return next
    })
  }, [])

  return {
    expandedConnections,
    expandedDatabases,
    connections,
    databases,
    toggleConnection,
    toggleDatabase,
    loadDatabases,
    loadTables,
    dropConnection,
  }
}