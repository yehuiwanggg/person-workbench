import { useEffect, useState } from 'react'
import type { DevFindItem, DevFindResponse, DevGrepItem, DevGrepResponse } from '../../../shared/dev-workbench'
import { api } from '../lib/dev-workbench-ui'

// 文件搜索：220ms 防抖，根目录/端口变化时取消上一轮结果。
// 同时跑两路：/grep 按内容命中（文件+行号），/find 按文件名兜底；
// 内容命中为空时界面回退成文件名列表，保证「输入文件名也能找到文件」。
export function useWorkbenchSearch(root: string | null, port: number | null) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DevFindItem[] | null>(null)
  const [hits, setHits] = useState<DevGrepItem[] | null>(null)
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    const text = query.trim()
    if (!root || !text) {
      setResults(null)
      setHits(null)
      setSearching(false)
      return
    }
    let alive = true
    setSearching(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        const [grep, find] = await Promise.allSettled([
          api().request<DevGrepResponse>(
            `/grep?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}&limit=60`,
          ),
          api().request<DevFindResponse>(
            `/find?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}&limit=40`,
          ),
        ])
        if (!alive) return
        setHits(grep.status === 'fulfilled' ? grep.value.items : [])
        setResults(find.status === 'fulfilled' ? find.value.items : [])
        setSearching(false)
      })()
    }, 220)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [query, root, port])

  return { query, setQuery, results, setResults, hits, searching }
}
