import { useCallback, useEffect, useRef, useState } from 'react'
import { pathKey } from '../dev-workbench/dev-workbench-ui'

// 一个工作台终端会话。主进程持有 PTY，渲染层只保留标题/状态；
// 输出用环形缓冲缓存，组件挂载时重放，切项目/切 tab 不会丢历史。
export interface TerminalSessionState {
  id: string
  path: string
  ordinal: number
  running: boolean
  exitCode?: number
}

type DataListener = (chunk: string) => void
type ExitListener = (exitCode: number) => void

const BUFFER_LIMIT = 200_000

export function useLocalTerminals() {
  const [sessions, setSessions] = useState<TerminalSessionState[]>([])
  const buffersRef = useRef(new Map<string, string>())
  const dataListenersRef = useRef(new Map<string, Set<DataListener>>())
  const exitListenersRef = useRef(new Map<string, Set<ExitListener>>())
  const nextOrdinalRef = useRef(new Map<string, number>())
  const pendingCreateRef = useRef(new Map<string, Promise<TerminalSessionState>>())
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions

  const subscribe = useCallback((id: string, listener: DataListener): (() => void) => {
    const set = dataListenersRef.current.get(id) ?? new Set<DataListener>()
    dataListenersRef.current.set(id, set)
    // 先同步回放已有缓冲，再注册监听，避免两条输出之间丢字符。
    const buffered = buffersRef.current.get(id)
    if (buffered) listener(buffered)
    set.add(listener)
    return () => {
      const current = dataListenersRef.current.get(id)
      current?.delete(listener)
      if (current && current.size === 0) dataListenersRef.current.delete(id)
    }
  }, [])

  const subscribeExit = useCallback((id: string, listener: ExitListener): (() => void) => {
    const set = exitListenersRef.current.get(id) ?? new Set<ExitListener>()
    exitListenersRef.current.set(id, set)
    set.add(listener)
    return () => {
      const current = exitListenersRef.current.get(id)
      current?.delete(listener)
      if (current && current.size === 0) exitListenersRef.current.delete(id)
    }
  }, [])

  const create = useCallback(async (path: string): Promise<TerminalSessionState> => {
    const key = pathKey(path)
    // 同一个卡片连点两下只开一个；主进程创建是异步的，不做这个锁会出两个 PTY。
    const pending = pendingCreateRef.current.get(key)
    if (pending) return pending
    const task = (async (): Promise<TerminalSessionState> => {
      const created = await window.personWorkbench.localTerminal.create({ path, cols: 100, rows: 24 })
      const ordinal = (nextOrdinalRef.current.get(key) ?? 0) + 1
      nextOrdinalRef.current.set(key, ordinal)
      const session: TerminalSessionState = {
        id: created.id,
        path: created.path,
        ordinal,
        running: true,
      }
      buffersRef.current.set(created.id, '')
      setSessions((current) => [...current, session])
      return session
    })()
    pendingCreateRef.current.set(key, task)
    try {
      return await task
    } finally {
      pendingCreateRef.current.delete(key)
    }
  }, [])

  const close = useCallback((id: string) => {
    window.personWorkbench.localTerminal.close(id)
    buffersRef.current.delete(id)
    dataListenersRef.current.delete(id)
    exitListenersRef.current.delete(id)
    setSessions((current) => current.filter((item) => item.id !== id))
  }, [])

  useEffect(() => {
    const offData = window.personWorkbench.localTerminal.onData(({ id, data }) => {
      const previous = buffersRef.current.get(id) ?? ''
      const next = previous + data
      buffersRef.current.set(id, next.length > BUFFER_LIMIT ? next.slice(-BUFFER_LIMIT) : next)
      for (const listener of dataListenersRef.current.get(id) ?? []) listener(data)
    })
    const offExit = window.personWorkbench.localTerminal.onExit(({ id, exitCode }) => {
      setSessions((current) =>
        current.map((item) => (item.id === id ? { ...item, running: false, exitCode } : item)),
      )
      for (const listener of exitListenersRef.current.get(id) ?? []) listener(exitCode)
    })
    return () => {
      offData()
      offExit()
    }
  }, [])

  // 面板卸载/应用退出时关掉本页所有 PTY，避免留下看不到也关不掉的 shell。
  useEffect(() => {
    return () => {
      for (const session of sessionsRef.current) {
        window.personWorkbench.localTerminal.close(session.id)
      }
    }
  }, [])

  return { sessions, create, close, subscribe, subscribeExit }
}