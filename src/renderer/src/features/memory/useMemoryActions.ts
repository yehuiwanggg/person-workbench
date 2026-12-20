import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { MemoryOverview, ProjectMemory } from '../../../../shared/workbench'
import { errorText } from './memory-view'

type Message = string | ((next: ProjectMemory) => string)

export function useMemoryActions(data: ProjectMemory, apply: (next: MemoryOverview) => void) {
  const root = data.root
  const api = window.personWorkbench.memory
  const pending = useRef(new Set<string>())
  const [busy, setBusy] = useState(new Set<string>())
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [lastArchive, setLastArchive] = useState<{ id: string; rating: number | null } | null>(null)

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  // 同一条记忆的评分、编辑和删除互斥。提炼耗时长，不能阻塞其他条目的操作。
  async function run(key: string, action: () => Promise<MemoryOverview>, message: Message) {
    if (pending.current.has(key)) return false
    pending.current.add(key)
    setBusy(new Set(pending.current))
    setError('')
    setNotice('')
    try {
      const result = await action()
      apply(result)
      setNotice(typeof message === 'string' ? message : message(root ? result.project : result.global))
      return true
    } catch (reason) {
      setError(errorText(reason))
      return false
    } finally {
      pending.current.delete(key)
      setBusy(new Set(pending.current))
    }
  }

  function rate(id: string, rating: number | null) {
    return run(id, () => api.rate(root, id, rating), next => {
      if (rating === 1 && next.items.some(item => item.id === id && item.status === 'archived')) {
        setLastArchive({ id, rating: data.items.find(item => item.id === id)?.learning?.rating ?? null })
        return ''
      }
      return rating ? `已评 ${rating} 星` : '已取消评分'
    })
  }

  function restore(id: string, previousRating?: number | null) {
    return run(id, () => previousRating ? api.rate(root, id, previousRating) : api.restore(root, id), next => {
      setLastArchive(previous => previous?.id === id ? null : previous)
      return next.items.find(item => item.id === id)?.status === 'expired' ? '已恢复到历史记忆' : '已恢复记忆'
    })
  }

  const undo = lastArchive && data.items.some(item => item.id === lastArchive.id && item.status === 'archived')
    ? lastArchive : null

  return { data, api, root, busy, error, setError, notice, setNotice, undo, setLastArchive, run, rate, restore }
}

export const MemoryActions = createContext<ReturnType<typeof useMemoryActions> | null>(null)

export function useMemory() {
  const context = useContext(MemoryActions)
  if (!context) throw new Error('缺少记忆范围')
  return context
}
