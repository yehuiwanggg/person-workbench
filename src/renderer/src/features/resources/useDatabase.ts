import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ResourceColumnInfo,
  ResourceTableData,
  ResourceTableInfo,
} from '../../../../shared/resources'
import { resourceSessionKey } from '../../../../shared/resources'
import { errorText } from './database-utils'

export interface DatabaseTab {
  id: string
  kind: 'table' | 'query'
  title: string
  connectionId: string
  database: string | null
  table?: string
}

interface QueryState {
  text: string
  result: ResourceTableData | null
  error: string | null
  running: boolean
}

const EMPTY_QUERY: QueryState = { text: '', result: null, error: null, running: false }

function tabIdFor(
  connectionId: string,
  database: string | null,
  kind: 'table' | 'query',
  table?: string,
): string {
  const base = resourceSessionKey(connectionId, database)
  return kind === 'table' ? `${base}\u0001t:${encodeURIComponent(table ?? '')}` : `${base}\u0001q`
}

export interface ActiveTable {
  connectionId: string
  database: string | null
  table: string
}

export interface DatabaseController {
  tabs: DatabaseTab[]
  activeId: string | null
  activeTab: DatabaseTab | null
  activeTable: ActiveTable | null
  tableInfo: ResourceTableInfo | null
  tableColumns: ResourceColumnInfo[]
  tableData: ResourceTableData | null
  tablePage: number
  tableLoading: boolean
  tableError: string | null
  queryText: string
  queryResult: ResourceTableData | null
  queryError: string | null
  querying: boolean
  openTable: (connectionId: string, database: string | null, name: string) => void
  openQuery: (connectionId: string, database: string | null) => void
  selectTab: (id: string) => void
  closeTab: (id: string) => void
  dropConnection: (connectionId: string) => void
  setTablePage: (page: number) => void
  setQueryText: (text: string) => void
  runQuery: () => Promise<void>
  refresh: () => Promise<void>
}

/**
 * 工作区的页签集合。页签自带连接和库，切换页签时只重载该会话的数据，
 * 不同库的同名表不会互相覆盖。
 */
export function useDatabase(): DatabaseController {
  const [tabs, setTabs] = useState<DatabaseTab[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [tableInfo, setTableInfo] = useState<ResourceTableInfo | null>(null)
  const [tableColumns, setTableColumns] = useState<ResourceColumnInfo[]>([])
  const [tableData, setTableData] = useState<ResourceTableData | null>(null)
  const [tablePage, setTablePageState] = useState(0)
  const [tableLoading, setTableLoading] = useState(false)
  const [tableError, setTableError] = useState<string | null>(null)
  const [queries, setQueries] = useState<Record<string, QueryState>>({})
  const requestRef = useRef(0)

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeId) ?? null,
    [tabs, activeId],
  )
  const activeTabRef = useRef<DatabaseTab | null>(activeTab)
  activeTabRef.current = activeTab
  const queriesRef = useRef(queries)
  queriesRef.current = queries

  const activeTable = useMemo<ActiveTable | null>(() => {
    if (activeTab?.kind !== 'table' || !activeTab.table) return null
    return {
      connectionId: activeTab.connectionId,
      database: activeTab.database,
      table: activeTab.table,
    }
  }, [activeTab])

  const activeQuery = activeTab?.kind === 'query' ? (queries[activeTab.id] ?? EMPTY_QUERY) : EMPTY_QUERY

  const loadTable = useCallback(async (tab: DatabaseTab, page: number): Promise<void> => {
    if (!tab.table) return
    const token = ++requestRef.current
    setTableLoading(true)
    setTableError(null)
    setTablePageState(page)
    try {
      const [info, columns, data] = await Promise.all([
        window.personWorkbench.resources.table(tab.connectionId, tab.database, tab.table),
        window.personWorkbench.resources.tableColumns(tab.connectionId, tab.database, tab.table),
        window.personWorkbench.resources.tableData(tab.connectionId, tab.database, tab.table, page),
      ])
      if (token !== requestRef.current) return
      setTableInfo(info)
      setTableColumns(columns)
      setTableData(data)
    } catch (cause) {
      if (token !== requestRef.current) return
      setTableError(errorText(cause))
    } finally {
      if (token === requestRef.current) setTableLoading(false)
    }
  }, [])

  useEffect(() => {
    const tab = activeTabRef.current
    if (!tab || tab.kind !== 'table' || !tab.table) {
      requestRef.current += 1
      setTableInfo(null)
      setTableColumns([])
      setTableData(null)
      setTableError(null)
      setTableLoading(false)
      setTablePageState(0)
      return
    }
    void loadTable(tab, 0)
  }, [activeId, loadTable])

  const openTable = useCallback(
    (connectionId: string, database: string | null, name: string): void => {
      const id = tabIdFor(connectionId, database, 'table', name)
      setTabs((current) =>
        current.some((tab) => tab.id === id)
          ? current
          : [...current, { id, kind: 'table', title: name, connectionId, database, table: name }],
      )
      setActiveId(id)
    },
    [],
  )

  const openQuery = useCallback((connectionId: string, database: string | null): void => {
    const id = tabIdFor(connectionId, database, 'query')
    setTabs((current) =>
      current.some((tab) => tab.id === id)
        ? current
        : [...current, { id, kind: 'query', title: '查询', connectionId, database }],
    )
    setQueries((current) =>
      current[id] ? current : { ...current, [id]: { ...EMPTY_QUERY, text: 'select 1' } },
    )
    setActiveId(id)
  }, [])

  const selectTab = useCallback((id: string): void => {
    setActiveId(id)
  }, [])

  const closeTab = useCallback(
    (id: string): void => {
      const index = tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return
      const next = tabs.filter((tab) => tab.id !== id)
      setTabs(next)
      if (activeId === id) setActiveId(next[Math.min(index, next.length - 1)]?.id ?? null)
      setQueries((current) => {
        if (!current[id]) return current
        const rest = { ...current }
        delete rest[id]
        return rest
      })
    },
    [tabs, activeId],
  )

  const dropConnection = useCallback(
    (connectionId: string): void => {
      const prefix = `${connectionId}\u0000`
      const remaining = tabs.filter((tab) => tab.connectionId !== connectionId)
      setTabs(remaining)
      if (activeId && !remaining.some((tab) => tab.id === activeId)) {
        setActiveId(remaining[remaining.length - 1]?.id ?? null)
      }
      setQueries((current) => {
        const next: Record<string, QueryState> = {}
        for (const [key, value] of Object.entries(current)) {
          if (!key.startsWith(prefix)) next[key] = value
        }
        return next
      })
    },
    [tabs, activeId],
  )

  const setTablePage = useCallback(
    (page: number): void => {
      const tab = activeTabRef.current
      if (!tab || tab.kind !== 'table') return
      void loadTable(tab, Math.max(0, page))
    },
    [loadTable],
  )

  const setQueryText = useCallback(
    (text: string): void => {
      const tab = activeTabRef.current
      if (!tab || tab.kind !== 'query') return
      setQueries((current) => ({
        ...current,
        [tab.id]: { ...(current[tab.id] ?? EMPTY_QUERY), text },
      }))
    },
    [],
  )

  const runQuery = useCallback(async (): Promise<void> => {
    const tab = activeTabRef.current
    if (!tab || tab.kind !== 'query') return
    const statement = (queriesRef.current[tab.id] ?? EMPTY_QUERY).text.trim()
    if (!statement) return
    setQueries((current) => ({
      ...current,
      [tab.id]: { ...(current[tab.id] ?? EMPTY_QUERY), running: true, error: null },
    }))
    try {
      const result = await window.personWorkbench.resources.query(
        tab.connectionId,
        tab.database,
        statement,
      )
      setQueries((current) => ({
        ...current,
        [tab.id]: {
          ...(current[tab.id] ?? EMPTY_QUERY),
          result,
          error: null,
          running: false,
        },
      }))
    } catch (cause) {
      setQueries((current) => ({
        ...current,
        [tab.id]: {
          ...(current[tab.id] ?? EMPTY_QUERY),
          result: null,
          error: errorText(cause),
          running: false,
        },
      }))
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const tab = activeTabRef.current
    if (!tab || tab.kind !== 'table') return
    await loadTable(tab, tablePage)
  }, [loadTable, tablePage])

  return {
    tabs,
    activeId,
    activeTab,
    activeTable,
    tableInfo,
    tableColumns,
    tableData,
    tablePage,
    tableLoading,
    tableError,
    queryText: activeQuery.text,
    queryResult: activeQuery.result,
    queryError: activeQuery.error,
    querying: activeQuery.running,
    openTable,
    openQuery,
    selectTab,
    closeTab,
    dropConnection,
    setTablePage,
    setQueryText,
    runQuery,
    refresh,
  }
}