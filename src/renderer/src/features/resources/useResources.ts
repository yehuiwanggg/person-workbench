import { useCallback, useEffect, useState } from 'react'
import type {
  ResourceConnectionInput,
  ResourceDatabase,
  ResourcesSnapshot,
  ResourceSaveResult,
  ResourceTables,
} from '../../../../shared/resources'

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '')
}

export interface ResourcesController {
  snapshot: ResourcesSnapshot | null
  error: string | null
  load: () => Promise<void>
  save: (input: ResourceConnectionInput) => Promise<ResourceSaveResult>
  /** 返回启动后的快照；IPC 层面失败时返回 null，进程失败体现在 runtime.status。 */
  start: (id: string, database?: string | null) => Promise<ResourcesSnapshot | null>
  stop: (id: string, database?: string | null) => Promise<ResourcesSnapshot | null>
  databases: (id: string) => Promise<ResourceDatabase[]>
  tables: (id: string, database: string | null) => Promise<ResourceTables>
  remove: (id: string) => Promise<ResourcesSnapshot | null>
  pickSqliteFile: () => Promise<string | null>
}

export function useResources(): ResourcesController {
  const [snapshot, setSnapshot] = useState<ResourcesSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      setSnapshot(await window.personWorkbench.resources.list())
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    }
  }, [])

  useEffect(() => {
    void load()
    // 主进程在启动/退出/保存时推完整快照，渲染层不需要自己拼运行状态。
    return window.personWorkbench.resources.onChanged((next) => {
      setSnapshot(next)
      setError(null)
    })
  }, [load])

  const save = useCallback(async (input: ResourceConnectionInput) => {
    const result = await window.personWorkbench.resources.save(input)
    setSnapshot(result.snapshot)
    return result
  }, [])

  const start = useCallback(async (id: string, database?: string | null) => {
    try {
      const next = await window.personWorkbench.resources.start(id, database)
      setSnapshot(next)
      setError(null)
      return next
    } catch (cause) {
      setError(messageOf(cause))
      return null
    }
  }, [])

  const stop = useCallback(async (id: string, database?: string | null) => {
    try {
      const next = await window.personWorkbench.resources.stop(id, database)
      setSnapshot(next)
      setError(null)
      return next
    } catch (cause) {
      setError(messageOf(cause))
      return null
    }
  }, [])

  const remove = useCallback(async (id: string) => {
    try {
      const next = await window.personWorkbench.resources.remove(id)
      setSnapshot(next)
      setError(null)
      return next
    } catch (cause) {
      setError(messageOf(cause))
      return null
    }
  }, [])

  const databases = useCallback(
    (id: string): Promise<ResourceDatabase[]> => window.personWorkbench.resources.databases(id),
    [],
  )

  const tables = useCallback(
    (id: string, database: string | null): Promise<ResourceTables> =>
      window.personWorkbench.resources.tables(id, database),
    [],
  )

  const pickSqliteFile = useCallback(
    () => window.personWorkbench.resources.pickSqliteFile(),
    [],
  )

  return { snapshot, error, load, save, start, stop, databases, tables, remove, pickSqliteFile }
}