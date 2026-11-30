import { useCallback, useEffect, useRef, useState } from 'react'
import type { DevLogsResponse } from '../../../shared/dev-workbench'
import { api, sessionKey } from '../lib/dev-workbench-ui'

interface ServerLike {
  id?: string
  status?: string
}

// 日志按应用路径分开缓存；SSE 只负责“有新日志”的提醒，
// 真正的增量读取仍走 /logs 的 generation/cursor，避免重复追加。
export function useWorkbenchLogs(
  activePath: string | null,
  server: ServerLike | null,
  port: number | null,
  view: string,
) {
  const [logsByPath, setLogsByPath] = useState<Record<string, string[]>>({})
  const logsRef = useRef<HTMLPreElement | null>(null)
  const logsStickRef = useRef(true)
  const loadLogsRef = useRef<(() => void) | null>(null)

  // 日志按路径分开保存：切换 tab 时看到的是该应用自己的输出，
  // 停止后也保留最后一份，方便回看报错。只有显式清空才删除。
  const logs = activePath ? logsByPath[sessionKey(activePath)] ?? [] : []

  const onLogsScroll = useCallback(() => {
    const el = logsRef.current
    if (!el) return
    // 24px 容差：触控板/字体渲染会让 scrollTop 停在离底部几个像素的位置。
    logsStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }, [])

  useEffect(() => {
    // 切项目或切回日志页时重新跟随底部；否则用户刚才翻旧日志的意图会被新日志顶掉。
    logsStickRef.current = true
  }, [activePath, view])

  useEffect(() => {
    const el = logsRef.current
    if (!el || !logsStickRef.current) return
    el.scrollTop = el.scrollHeight
  }, [logs.length, view, activePath])

  useEffect(() => {
    if (!port || !activePath || !server?.id) return
    // 显式 stop 后 Host 会清空日志环；但 error/exited 期间的报错还要能读出来。
    // 下面写入时也会保护已缓存的非空日志，避免被空结果覆盖。
    if (server.status === 'stopped') return
    const path = activePath
    const key = sessionKey(path)
    let alive = true
    let cursorQuery = ''
    const load = async (): Promise<void> => {
      try {
        const result = await api().request<DevLogsResponse>(
          `/logs?id=${encodeURIComponent(server.id ?? '')}${cursorQuery}`,
        )
        if (alive) {
          const lines = (result.lines ?? []).map((line) =>
            typeof line === 'string' ? line : line.text,
          )
          cursorQuery =
            result.generation && result.cursor !== undefined
              ? `&generation=${encodeURIComponent(result.generation)}&cursor=${result.cursor}`
              : ''
          setLogsByPath((current) => {
            if (result.delta) {
              if (!lines.length) return current
              return { ...current, [key]: [...(current[key] ?? []), ...lines].slice(-result.total) }
            }
            // 停止后接口返回空数组，不能把停止前的最后一份日志覆盖掉。
            if (!lines.length && !result.generation && (current[key] ?? []).length) return current
            return { ...current, [key]: lines }
          })
        }
      } catch {
        // 日志是辅助信息，打不开就保持上一份，不打断预览。
      }
    }
    // 插件每次写日志都会广播 logs 事件，这里只按事件增量拉取，不再定时轮询。
    let timer: number | undefined
    let loading = false
    let pending = false
    const trigger = (): void => {
      pending = true
      if (loading || timer !== undefined) return
      // 同一批日志合并读取，且上一批写完游标后才读下一批，避免重复追加。
      timer = window.setTimeout(() => {
        timer = undefined
        pending = false
        loading = true
        void load().finally(() => {
          loading = false
          if (alive && pending) trigger()
        })
      }, 100)
    }
    loadLogsRef.current = trigger
    trigger()
    return () => {
      alive = false
      window.clearTimeout(timer)
      if (loadLogsRef.current === trigger) loadLogsRef.current = null
    }
  }, [activePath, server?.id, server?.status, port])

  const clearLogs = useCallback((path: string): void => {
    const key = sessionKey(path)
    setLogsByPath((current) => ({ ...current, [key]: [] }))
  }, [])

  const resetFollow = useCallback((): void => {
    logsStickRef.current = true
  }, [])

  const refreshLogs = useCallback((): void => {
    loadLogsRef.current?.()
  }, [])

  return { logs, logsRef, onLogsScroll, clearLogs, resetFollow, refreshLogs }
}