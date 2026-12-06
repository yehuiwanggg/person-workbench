import { useEffect, useState } from 'react'
import type { DevFindItem, DevGrepItem, DevSearchResponse } from '../../../../../shared/dev-workbench'
import { api, errorText } from '../dev-workbench-ui'

// 文件名和内容共用一次遍历，输入变化时取消旧请求。
export function useWorkbenchSearch(root: string | null, port: number | null) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DevFindItem[] | null>(null)
  const [hits, setHits] = useState<DevGrepItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchTruncated, setSearchTruncated] = useState(false)
  // 三个匹配开关：精确大小写、整词、正则。默认全关，和普通搜索框习惯一致。
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regex, setRegex] = useState(false)

  useEffect(() => {
    const text = query.trim()
    setSearchError(null)
    setSearchTruncated(false)
    if (!root || !port || !text) {
      setResults(null)
      setHits(null)
      setSearching(false)
      return
    }
    let alive = true
    let searchId: string | undefined
    setSearching(true)
    const flags = `&case=${matchCase ? 1 : 0}&word=${wholeWord ? 1 : 0}&regex=${regex ? 1 : 0}`
    const timer = window.setTimeout(() => {
      const bench = api()
      searchId = crypto.randomUUID()
      void bench.request<DevSearchResponse>(
        `/search?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}${flags}`,
        'GET', undefined, searchId,
      ).then(({ files, content }) => {
        if (!alive) return
        setHits(content.items)
        setResults(files.items)
        setSearchError(content.error ?? null)
        setSearchTruncated(Boolean(files.truncated || content.truncated))
      }).catch((error) => {
        if (!alive) return
        setHits([])
        setResults([])
        setSearchError(errorText(error))
      }).finally(() => {
        searchId = undefined
        if (alive) setSearching(false)
      })
    }, 220)
    return () => {
      alive = false
      window.clearTimeout(timer)
      if (searchId) api().cancelSearch(searchId)
    }
  }, [query, root, port, matchCase, wholeWord, regex])

  return {
    query,
    setQuery,
    results,
    setResults,
    hits,
    searching,
    searchError,
    searchTruncated,
    matchCase,
    setMatchCase,
    wholeWord,
    setWholeWord,
    regex,
    setRegex,
  }
}
