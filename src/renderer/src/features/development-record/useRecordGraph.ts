import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DevelopmentNode, RecordEvent } from '../../../../shared/development-record'
import { groupRecordEvents, type RecordTurn } from './record-events'

interface RecordGraph {
  nodes: DevelopmentNode[]
  selected: string
  node: DevelopmentNode | null
  parent: DevelopmentNode | null
  details: RecordEvent[]
  turns: RecordTurn[]
  loading: boolean
  loadingEarlier: boolean
  syncing: boolean
  error: string
  hasEarlier: boolean
  select: (id: string) => void
  loadEarlier: () => void
  syncNow: () => Promise<void>
  remove: (id: string) => Promise<boolean>
  reload: () => void
}

function cleanError(reason: unknown): string {
  return String(reason).replace(/^Error:\s*/, '')
}

/**
 * 开发记录的数据入口。所有写操作完成后统一走 reload，
 * 让 SSE 推送和本机操作共用同一条刷新路径，避免两份状态。
 */
export function useRecordGraph(root: string): RecordGraph {
  const api = window.personWorkbench.developmentRecord
  const [nodes, setNodes] = useState<DevelopmentNode[]>([])
  const [cursor, setCursor] = useState<number | null>(null)
  const [before, setBefore] = useState<number | undefined>()
  const [selected, setSelected] = useState('')
  const [details, setDetails] = useState<RecordEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const synced = useRef(false)

  const reload = useCallback(() => {
    setBefore(undefined)
    setRevision((value) => value + 1)
  }, [])

  useEffect(() => {
    synced.current = false
    setNodes([])
    setBefore(undefined)
    setSelected('')
    setDetails([])
    setError('')
    setCursor(null)
  }, [root])

  useEffect(() => api.onChanged((path) => {
    const key = (value: string): string => value.replace(/\\/g, '/').toLowerCase()
    if (key(root) === key(path)) reload()
  }), [api, root, reload])

  useEffect(() => {
    let active = true
    const firstPage = before === undefined
    if (firstPage) setLoading(true)
    else setLoadingEarlier(true)
    const load = async (): Promise<void> => {
      try {
        // 首次进入空项目时补录最近的用户会话；已有节点则立即返回，不扫描历史。
        if (firstPage && !synced.current) {
          synced.current = true
          await api.sync(root, 12).catch(() => undefined)
        }
        const page = await api.list(root, before)
        if (!active) return
        setNodes((current) => {
          if (firstPage) return page.nodes
          const seen = new Set(current.map((node) => node.id))
          return [...page.nodes.filter((node) => !seen.has(node.id)), ...current]
        })
        setCursor(page.cursor)
      } catch (reason) {
        if (active) setError(cleanError(reason))
      } finally {
        if (active) {
          setLoading(false)
          setLoadingEarlier(false)
        }
      }
    }
    void load()
    return () => { active = false }
  }, [api, root, before, revision])

  useEffect(() => {
    if (nodes.length === 0) {
      setSelected('')
      return
    }
    if (!nodes.some((node) => node.id === selected)) {
      setSelected(nodes[nodes.length - 1].id)
    }
  }, [nodes, selected])

  useEffect(() => {
    if (!selected) {
      setDetails([])
      return
    }
    let active = true
    void api.detail(root, selected).then((events) => {
      if (active) setDetails(events)
    }).catch((reason: unknown) => {
      if (active) setError(cleanError(reason))
    })
    return () => { active = false }
  }, [api, root, selected, revision])

  const node = useMemo(() => nodes.find((item) => item.id === selected) ?? null, [nodes, selected])
  const parent = useMemo(
    () => node?.parentId ? nodes.find((item) => item.id === node.parentId) ?? null : null,
    [node, nodes]
  )
  const turns = useMemo(() => groupRecordEvents(details), [details])

  const select = useCallback((id: string) => {
    setSelected(id)
    setDetails([])
  }, [])

  const loadEarlier = useCallback(() => {
    if (cursor === null || loadingEarlier) return
    setBefore(cursor)
  }, [cursor, loadingEarlier])

  const syncNow = useCallback(async () => {
    setSyncing(true)
    setError('')
    try {
      await api.sync(root, 30)
      synced.current = true
      reload()
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setSyncing(false)
    }
  }, [api, root, reload])

  const remove = useCallback(async (id: string) => {
    setError('')
    try {
      const removed = await api.remove(root, id)
      if (removed) reload()
      return removed
    } catch (reason) {
      setError(cleanError(reason))
      return false
    }
  }, [api, root, reload])

  return {
    nodes,
    selected,
    node,
    parent,
    details,
    turns,
    loading,
    loadingEarlier,
    syncing,
    error,
    hasEarlier: cursor !== null,
    select,
    loadEarlier,
    syncNow,
    remove,
    reload
  }
}