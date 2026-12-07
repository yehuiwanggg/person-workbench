import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DevelopmentNode } from '../../../../shared/development-record'
import type { CodeFlowItem, DevWorkbenchEvent } from '../../../../shared/dev-workbench'
import { bareSessionId } from './record-live-edits'

/** 只留最近这些编辑：够看清当前节点在动哪些文件，再多会盖住过程记录。 */
const MAX_ITEMS = 24

function mergeItems(prev: CodeFlowItem[], incoming: CodeFlowItem[]): CodeFlowItem[] {
  const byId = new Map(prev.map((item) => [item.id, item]))
  for (const item of incoming) byId.set(item.id, item)
  const next = [...byId.values()].sort((a, b) => a.at - b.at)
  return next.length > MAX_ITEMS ? next.slice(next.length - MAX_ITEMS) : next
}

/**
 * 开发节点的实时编辑流。
 *
 * 编辑事件本身只带 sessionId，所以按节点绑定的会话过滤：一个节点续接多次时，
 * 所有会话的编辑都会落在同一张气泡上。面板可能晚于 AI 开工才打开，因此除了 SSE
 * 之外还会从宿主环形缓冲补一次最近的编辑，避免“正在开发却看不到改了什么”。
 */
export function useRecordLiveEdits(nodes: DevelopmentNode[]): CodeFlowItem[] {
  const [items, setItems] = useState<CodeFlowItem[]>([])
  const sessionKey = useMemo(
    () => [...new Set(nodes.flatMap((node) => node.sessionIds))].sort().join('|'),
    [nodes]
  )
  const sessionIds = useMemo(
    () => new Set(sessionKey ? sessionKey.split('|') : []),
    [sessionKey]
  )
  const idsRef = useRef(sessionIds)
  idsRef.current = sessionIds

  const accept = useCallback((incoming: CodeFlowItem[]): void => {
    const normalized = incoming.map((item) => ({ ...item, sessionId: bareSessionId(item.sessionId) }))
    const wanted = normalized.filter((item) => idsRef.current.has(item.sessionId))
    if (wanted.length === 0) return
    setItems((prev) => mergeItems(prev, wanted))
  }, [])

  useEffect(() => {
    const off = window.personWorkbench.devWorkbench.onEvent((event: DevWorkbenchEvent) => {
      if (event.type !== 'edit') return
      const item = (event as { item?: CodeFlowItem }).item
      if (!item || typeof item.id !== 'string') return
      accept([item])
    })
    return off
  }, [accept])

  useEffect(() => {
    if (!sessionKey) {
      setItems([])
      return
    }
    let alive = true
    void window.personWorkbench.devWorkbench
      .request<{ items: CodeFlowItem[] }>('/edit-flow?limit=40')
      .then((result) => {
        if (!alive || !Array.isArray(result.items)) return
        accept(result.items)
      })
      .catch(() => {
        // 宿主还没起来时静默跳过，下一次 SSE 事件会补上。
      })
    // 节点绑定会话变化后，丢掉已经不相关项目的编辑，避免气泡计数串项目。
    setItems((prev) => prev.filter((item) => sessionIds.has(item.sessionId)))
    return () => {
      alive = false
    }
  }, [accept, sessionIds, sessionKey])

  return items
}