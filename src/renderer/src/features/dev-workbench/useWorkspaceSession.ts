import { useEffect, useRef } from 'react'
import type { DevSessionCreateResponse } from '../../../../shared/dev-workbench'
import { api, errorText } from './dev-workbench-ui'
import { devSessionForRoot, setDevSessionForRoot } from './project-session'
import { reuseWorkspaceSessionRequest } from './workspace-session-requests'

interface Options {
  root: string | null
  port: number | null
  active: boolean
  onRootChange: (root: string | null) => void
  onOpenSession: (sessionId: string) => void
  onError: (message: string) => void
}

export function useWorkspaceSession({ root, port, active, onRootChange, onOpenSession, onError }: Options): void {
  const callbacks = useRef({ onRootChange, onOpenSession, onError })
  const pending = useRef(new Map<string, Promise<string | null>>())

  useEffect(() => {
    callbacks.current = { onRootChange, onOpenSession, onError }
  }, [onRootChange, onOpenSession, onError])

  useEffect(() => {
    callbacks.current.onRootChange(root)
  }, [root])

  useEffect(() => {
    if (!active || !root || !port) return
    const existing = devSessionForRoot(root)
    if (existing) {
      callbacks.current.onOpenSession(existing)
      return
    }

    let alive = true
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          // 用户可能在等待期间通过会话中心选定了历史会话。
          const sessionId = devSessionForRoot(root) ?? await reuseWorkspaceSessionRequest(
            pending.current,
            port,
            root,
            async () => {
              const created = await api().request<DevSessionCreateResponse>('/session', 'POST', { path: root })
              return created?.sessionId || null
            },
          )
          if (!alive) return
          const selected = devSessionForRoot(root)
          if (selected) {
            callbacks.current.onOpenSession(selected)
          } else if (sessionId) {
            setDevSessionForRoot(root, sessionId)
            callbacks.current.onOpenSession(sessionId)
          }
        } catch (error) {
          if (alive) callbacks.current.onError(`聊天关联失败：${errorText(error)}`)
        }
      })()
    }, 300)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [active, port, root])
}
