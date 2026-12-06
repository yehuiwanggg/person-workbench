import { useCallback, useState } from 'react'
import { errorText } from './dev-workbench-ui'

export type Notice = { tone: 'ok' | 'error'; text: string } | null

export type RunWorkbenchAction = (key: string, task: () => Promise<unknown>, okText: string) => Promise<boolean>
export type ResolveProjectEnvironment = (path: string) => Promise<Record<string, string>>

export function useWorkbenchActionRunner(setNotice: (notice: Notice) => void, refreshState: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null)
  const runAction = useCallback(
    async (key: string, task: () => Promise<unknown>, okText: string): Promise<boolean> => {
      setBusy(key)
      setNotice(null)
      try {
        await task()
        setNotice({ tone: 'ok', text: okText })
        await refreshState()
        return true
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
        return false
      } finally {
        setBusy(null)
      }
    },
    [refreshState, setNotice],
  )

  return { busy, runAction }
}
