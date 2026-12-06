import { useEffect, useState } from 'react'
import type { DevFindItem, DevFindResponse, DevGrepItem, DevGrepResponse } from '../../../../../shared/dev-workbench'
import { api } from '../dev-workbench-ui'

// 文件搜索：220ms 防抖，根目录/端口变化时取消上一轮结果。
// 同时跑两路：/grep 按内容命中（文件+行号），/find 按文件名兜底；
// 内容命中为空时界面回退成文件名列表，保证「输入文件名也能找到文件」。
export function useWorkbenchSearch(root: string | null, port: number | null) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DevFindItem[] | null>(null)
  const [hits, setHits] = useState<DevGrepItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  // 三个匹配开关：精确大小写、整词、正则。默认全关，和普通搜索框习惯一致。
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regex, setRegex] = useState(false)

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
    const flags = `&case=${matchCase ? 1 : 0}&word=${wholeWord ? 1 : 0}&regex=${regex ? 1 : 0}`
    const timer = window.setTimeout(() => {
      void (async () => {
        const [grep, find] = await Promise.allSettled([
          api().request<DevGrepResponse>(
            `/grep?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}&limit=60${flags}`,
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
  }, [query, root, port, matchCase, wholeWord, regex])

  return {
    query,
    setQuery,
    results,
    setResults,
    hits,
    searching,
    matchCase,
    setMatchCase,
    wholeWord,
    setWholeWord,
    regex,
    setRegex,
  }
}
