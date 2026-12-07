import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import type { DevJob, DevScanResponse, DevStateSnapshot, DevWorkbenchEvent } from '../../../../shared/dev-workbench'
import { api } from './dev-workbench-ui'

// /state 与 /scan 是工作台的项目/服务事实来源：
// SSE 只触发一次合并刷新，日志增量仍由 useWorkbenchLogs 自己拉。
export function useWorkbenchState(
  port: number | null,
  serverIdRef: MutableRefObject<string | null>,
  refreshLogsRef: MutableRefObject<() => void>,
) {
  const [snapshot, setSnapshot] = useState<DevStateSnapshot | null>(null)
  const [scan, setScan] = useState<DevScanResponse | null>(null)
  const stateRefreshTimerRef = useRef<number | null>(null)

  const refreshState = useCallback(async (): Promise<void> => {
    if (!port) return
    try {
      setSnapshot(await api().request<DevStateSnapshot>('/state'))
    } catch {
      // 保留上一份状态；下一次动作或 SSE 事件会再触发。
    }
  }, [port])

  // 启动/停止会在短时间内连发多条 server/state 事件，合并成一次 /state 读取。
  const scheduleStateRefresh = useCallback((): void => {
    if (stateRefreshTimerRef.current !== null) return
    stateRefreshTimerRef.current = window.setTimeout(() => {
      stateRefreshTimerRef.current = null
      void refreshState()
    }, 120)
  }, [refreshState])

  useEffect(() => {
    return () => {
      if (stateRefreshTimerRef.current !== null) {
        window.clearTimeout(stateRefreshTimerRef.current)
        stateRefreshTimerRef.current = null
      }
    }
  }, [])

  // 插件 /events 已经推送 server/state/logs，渲染层不再定时轮询；
  // 断线重连后主动补一次 /state，避免错过重连期间的完成/退出事件。
  useEffect(() => {
    if (!port) return
    const off = window.personWorkbench.devWorkbench.onEvent((event: DevWorkbenchEvent) => {
      if (event.type === 'connected') refreshLogsRef.current()
      // 构建日志每 200ms 推一次 jobs；这里直接把 jobs 合并进快照，
      // 不再让每段日志都触发一次完整 /state 读取。
      if (event.type === 'jobs' && Array.isArray(event.jobs)) {
        setSnapshot(current => (current ? { ...current, jobs: event.jobs as DevJob[] } : current))
        return
      }
      if (['connected', 'state', 'server'].includes(event.type)) {
        scheduleStateRefresh()
        return
      }
      if (event.type === 'logs' && event.id && event.id === serverIdRef.current) {
        refreshLogsRef.current()
      }
    })
    scheduleStateRefresh()
    return off
  }, [port, scheduleStateRefresh, serverIdRef, refreshLogsRef])

  return {
    snapshot,
    setSnapshot,
    scan,
    setScan,
    refreshState,
    scheduleStateRefresh,
  }
}