import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodeFlowItem, DevWorkbenchEvent } from '../../../shared/dev-workbench'
import { api } from '../lib/dev-workbench-ui'

/** 面板里最多留几条：够看出「刚才连着改了哪几个文件」，再多就是噪音。 */
const MAX_ITEMS = 12

/**
 * 代码编辑流：订阅插件推来的 edit 事件，维护最近若干次文件写入/修改。
 *
 * 插件在 tool/call 时就算好了加了哪些行（参数里带着新内容），所以这里在文件真正
 * 落盘之前就能显示「正在写入」；tool/result 回来后同一条 item 会再推一次，
 * 只把 status 改成 done/failed。按 id 合并，避免同一次编辑出现两张卡。
 */
export function useCodeFlow(port: number | null, scopeKey: string) {
  const [items, setItems] = useState<CodeFlowItem[]>([])
  const [dismissed, setDismissed] = useState(false)
  const itemsRef = useRef<CodeFlowItem[]>([])
  itemsRef.current = items

  const merge = useCallback((incoming: CodeFlowItem, isNew: boolean) => {
    setItems((prev) => {
      const index = prev.findIndex((item) => item.id === incoming.id)
      const next = index >= 0 ? prev.map((item) => (item.id === incoming.id ? incoming : item)) : [...prev, incoming]
      return next.length > MAX_ITEMS ? next.slice(next.length - MAX_ITEMS) : next
    })
    // 新的编辑开始就把面板打开：用户让它在 AI 动文件时自动出现，收起只针对当前这一批。
    if (isNew) setDismissed(false)
  }, [])

  // 面板可能比事件晚挂载，先用插件环形缓冲补最近的记录。
  useEffect(() => {
    if (!port) return
    let alive = true
    void api()
      .request<{ items: CodeFlowItem[] }>('/edit-flow?limit=8')
      .then((result) => {
        if (!alive || !Array.isArray(result.items)) return
        setItems(result.items.slice(-MAX_ITEMS))
      })
      .catch(() => {
        // 宿主还没起来时静默跳过，下一次 SSE 事件会补上。
      })
    return () => {
      alive = false
    }
  }, [port])

  useEffect(() => {
    if (!port) return
    const off = window.personWorkbench.devWorkbench.onEvent((event: DevWorkbenchEvent) => {
      if (event.type !== 'edit') return
      const item = (event as { item?: CodeFlowItem }).item
      if (!item || typeof item.id !== 'string') return
      const exists = itemsRef.current.some((prev) => prev.id === item.id)
      merge(item, !exists)
    })
    return off
  }, [port, merge])

  // 切项目就清空：上一轮项目的编辑记录留在面板里只会误导「这个文件在哪改的」。
  useEffect(() => {
    setItems([])
    setDismissed(false)
  }, [scopeKey])

  const dismiss = useCallback(() => setDismissed(true), [])
  const show = useCallback(() => setDismissed(false), [])
  const clear = useCallback(() => {
    setItems([])
    setDismissed(true)
  }, [])

  return { items, visible: items.length > 0 && !dismissed, dismiss, show, clear }
}