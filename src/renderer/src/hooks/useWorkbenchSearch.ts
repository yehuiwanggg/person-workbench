import { useEffect, useState } from 'react'
import type { DevFindItem, DevFindResponse } from '../../../shared/dev-workbench'
import { api } from '../lib/dev-workbench-ui'

// 文件搜索：220ms 防抖，根目录/端口变化时取消上一轮结果。
export function useWorkbenchSearch(root: string | null, port: number | null) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DevFindItem[] | null>(null)
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    const text = query.trim()
    if (!root || !text) {
      setResults(null)
      setSearching(false)
      return
    }
    let alive = true
    setSearching(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await api().request<DevFindResponse>(
            `/find?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}&limit=40`,
          )
          if (alive) setResults(result.items)
        } catch {
          if (alive) setResults([])
        } finally {
          if (alive) setSearching(false)
        }
      })()
    }, 220)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [query, root, port])

  return { query, setQuery, results, setResults, searching }
}