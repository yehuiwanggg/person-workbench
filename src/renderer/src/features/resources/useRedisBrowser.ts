/**
 * Redis 浏览器的状态：库号、搜索模式、SCAN 翻页、键值加载。
 *
 * 所有读写都走主进程 IPC，组件只负责展示；连接状态来自 resources 快照，
 * 这样侧栏树和右侧工作区看到的是同一份 running/failed。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ResourceConnectionSummary, ResourcesSnapshot } from '../../../../shared/resources'
import { resourceSessionKey } from '../../../../shared/resources'
import type { RedisKeySummary, RedisKeyValue } from '../../../../shared/redis'
import { errorText } from './database-utils'

interface RedisBrowserOptions {
  connection: ResourceConnectionSummary
  snapshot: ResourcesSnapshot | null
  start: (id: string, database: string | null) => Promise<ResourcesSnapshot | null>
}

export interface RedisBrowserController {
  database: string
  setDatabase: (database: string) => void
  pattern: string
  setPattern: (pattern: string) => void
  keys: RedisKeySummary[]
  /** DBSIZE：当前库的键总数，不受搜索模式影响。 */
  total: number | null
  cursor: string
  loading: boolean
  loadingMore: boolean
  error: string | null
  connected: boolean
  selectedKey: string | null
  value: RedisKeyValue | null
  valueLoading: boolean
  valueError: string | null
  search: (pattern: string) => Promise<void>
  refresh: () => Promise<void>
  loadMore: () => Promise<void>
  selectKey: (key: string) => Promise<void>
  /** 删除单个键；成功后从列表与 DBSIZE 里扣掉，选中项同时清空。 */
  deleteKey: (key: string) => Promise<boolean>
}

function mergeKeys(current: RedisKeySummary[], incoming: RedisKeySummary[]): RedisKeySummary[] {
  const seen = new Set(current.map((item) => item.key))
  const merged = current.slice()
  for (const item of incoming) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    merged.push(item)
  }
  return merged
}

export function useRedisBrowser(options: RedisBrowserOptions): RedisBrowserController {
  const { connection, snapshot, start } = options
  const [database, setDatabaseState] = useState(connection.database ?? '0')
  const [pattern, setPatternState] = useState('')
  const [keys, setKeys] = useState<RedisKeySummary[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [cursor, setCursor] = useState('0')
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [value, setValue] = useState<RedisKeyValue | null>(null)
  const [valueLoading, setValueLoading] = useState(false)
  const [valueError, setValueError] = useState<string | null>(null)

  const patternRef = useRef('')
  const cursorRef = useRef('0')
  const loadToken = useRef(0)
  const detailToken = useRef(0)

  const runtime = snapshot?.runtimes[resourceSessionKey(connection.id, database)]

  const setPattern = useCallback((next: string): void => {
    setPatternState(next)
    patternRef.current = next
  }, [])

  const setDatabase = useCallback((next: string): void => {
    setDatabaseState(next)
  }, [])

  /** 连接失败时把原因留在页面上，不吞成空列表。 */
  const ensureConnection = useCallback(async (): Promise<void> => {
    const next = await start(connection.id, database)
    const key = resourceSessionKey(connection.id, database)
    const state = next?.runtimes[key]
    if (!next || state?.status !== 'running') {
      throw new Error(state?.error ?? 'Redis 连接未就绪')
    }
  }, [connection.id, database, start])

  const loadKeys = useCallback(
    async (
      mode: 'reset' | 'more',
      overrides?: { pattern?: string; cursor?: string },
    ): Promise<void> => {
      const token = ++loadToken.current
      const patternValue = overrides?.pattern ?? patternRef.current
      const cursorValue = overrides?.cursor ?? cursorRef.current
      if (mode === 'reset') {
        setLoading(true)
        setError(null)
        setKeys([])
        setCursor('0')
        cursorRef.current = '0'
        setTotal(null)
        setSelectedKey(null)
        setValue(null)
        setValueError(null)
      } else {
        setLoadingMore(true)
      }
      try {
        const page = await window.personWorkbench.resources.redisKeys(
          connection.id,
          database,
          patternValue.trim() || '*',
          mode === 'reset' ? '0' : cursorValue,
        )
        if (token !== loadToken.current) return
        setCursor(page.cursor)
        cursorRef.current = page.cursor
        setKeys((current) => (mode === 'reset' ? page.keys : mergeKeys(current, page.keys)))
        const size = await window.personWorkbench.resources.redisDbSize(connection.id, database)
        if (token !== loadToken.current) return
        setTotal(size)
      } catch (cause) {
        if (token === loadToken.current) setError(errorText(cause))
      } finally {
        if (token === loadToken.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [connection.id, database],
  )

  // 换库时重新连接并重新扫键；换连接时先回到该连接配置的默认库。
  useEffect(() => {
    setDatabaseState(connection.database ?? '0')
    setPattern('')
  }, [connection.id, connection.database, setPattern])

  useEffect(() => {
    let active = true
    const run = async (): Promise<void> => {
      try {
        await ensureConnection()
      } catch (cause) {
        if (active) setError(errorText(cause))
        return
      }
      if (!active) return
      await loadKeys('reset', { cursor: '0' })
    }
    void run()
    return () => {
      active = false
      loadToken.current += 1
    }
  }, [ensureConnection, loadKeys])

  const search = useCallback(
    async (nextPattern: string): Promise<void> => {
      setPattern(nextPattern)
      try {
        await ensureConnection()
      } catch (cause) {
        setError(errorText(cause))
        return
      }
      await loadKeys('reset', { pattern: nextPattern, cursor: '0' })
    },
    [ensureConnection, loadKeys, setPattern],
  )

  const refresh = useCallback(async (): Promise<void> => {
    try {
      await ensureConnection()
    } catch (cause) {
      setError(errorText(cause))
      return
    }
    await loadKeys('reset', { pattern: patternRef.current, cursor: '0' })
  }, [ensureConnection, loadKeys])

  const loadMore = useCallback(async (): Promise<void> => {
    if (cursorRef.current === '0') return
    await loadKeys('more', { cursor: cursorRef.current })
  }, [loadKeys])

  const selectKey = useCallback(
    async (key: string): Promise<void> => {
      const token = ++detailToken.current
      setSelectedKey(key)
      setValue(null)
      setValueError(null)
      setValueLoading(true)
      try {
        const detail = await window.personWorkbench.resources.redisKey(
          connection.id,
          database,
          key,
        )
        if (token === detailToken.current) setValue(detail)
      } catch (cause) {
        if (token === detailToken.current) setValueError(errorText(cause))
      } finally {
        if (token === detailToken.current) setValueLoading(false)
      }
    },
    [connection.id, database],
  )

  const deleteKey = useCallback(
    async (key: string): Promise<boolean> => {
      try {
        const deleted = await window.personWorkbench.resources.redisDeleteKey(
          connection.id,
          database,
          key,
        )
        if (deleted === 0) {
          // 别的客户端可能刚删掉它；提示一下并让用户刷新列表。
          setError('键已不存在（可能刚被其他客户端删除）')
          return false
        }
        setKeys((current) => current.filter((item) => item.key !== key))
        setTotal((current) => (current === null ? null : Math.max(0, current - deleted)))
        if (selectedKey === key) {
          setSelectedKey(null)
          setValue(null)
          setValueError(null)
        }
        return true
      } catch (cause) {
        setError(errorText(cause))
        return false
      }
    },
    [connection.id, database, selectedKey],
  )

  return {
    database,
    setDatabase,
    pattern,
    setPattern,
    keys,
    total,
    cursor,
    loading,
    loadingMore,
    error,
    connected: runtime?.status === 'running',
    selectedKey,
    value,
    valueLoading,
    valueError,
    search,
    refresh,
    loadMore,
    selectKey,
    deleteKey,
  }
}