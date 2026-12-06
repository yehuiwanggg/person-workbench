import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { DevTreeEntry, DevTreeResponse } from '../../../../../shared/dev-workbench'
import { mergeTreeEntries } from '../../../../../shared/tree-merge'
import { api, errorText, isPathUnder, pathKey, samePath } from '../dev-workbench-ui'

const PAGE_SIZE = 40

interface DirectoryPage {
  path: string
  entries: DevTreeEntry[]
  hasMore: boolean
  limit: number
}

interface DirectoryRead {
  limit: number
  dirty: boolean
  visibleError: boolean
  promise: Promise<void>
}

interface TreeScope {
  root: string
  pages: Map<string, DirectoryPage>
  reads: Map<string, DirectoryRead>
  started: Map<string, number>
}

export function useWorkbenchTree(root: string | null, port: number | null) {
  const [pages, setPages] = useState<ReadonlyMap<string, DirectoryPage>>(new Map())
  const [treeError, setTreeError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const scopeRef = useRef<TreeScope | null>(null)

  const readDirectory = useCallback((
    scope: TreeScope,
    path: string,
    limit: number,
    visibleError: boolean,
    changedAt?: number,
  ): Promise<void> => {
    const key = pathKey(path)
    if (changedAt !== undefined && (scope.started.get(key) ?? 0) > changedAt) return Promise.resolve()
    const pending = scope.reads.get(key)
    if (pending) {
      pending.dirty ||= changedAt !== undefined || visibleError
      pending.limit = Math.max(pending.limit, limit)
      pending.visibleError ||= visibleError
      return pending.promise
    }
    const job: DirectoryRead = { limit, dirty: false, visibleError, promise: Promise.resolve() }
    scope.reads.set(key, job)
    job.promise = (async () => {
      do {
        const requestedLimit = job.limit
        job.dirty = false
        scope.started.set(key, Date.now())
        try {
          const { tree } = await api().request<DevTreeResponse>(
            `/tree?path=${encodeURIComponent(path)}&limit=${requestedLimit}`,
          )
          if (scopeRef.current !== scope || scope.reads.get(key) !== job) return
          if (job.dirty || requestedLimit !== job.limit) continue
          const previous = scope.pages.get(key)
          const entries = mergeTreeEntries(previous?.entries ?? [], tree.entries)
          const hasMore = Boolean(tree.hasMore)
          if (!previous || previous.entries !== entries || previous.hasMore !== hasMore || previous.limit !== requestedLimit) {
            const nextDirs = new Set(entries.filter((entry) => entry.dir).map((entry) => pathKey(entry.path)))
            const removed = previous?.entries.filter((entry) => entry.dir && !nextDirs.has(pathKey(entry.path))) ?? []
            for (const entry of removed) {
              for (const childKey of new Set([...scope.pages.keys(), ...scope.reads.keys()])) {
                if (!isPathUnder(childKey, entry.path)) continue
                scope.pages.delete(childKey)
                scope.reads.delete(childKey)
                scope.started.delete(childKey)
              }
              setExpanded((current) => Object.fromEntries(
                Object.entries(current).filter(([openPath]) => !isPathUnder(openPath, entry.path)),
              ))
            }
            scope.pages.set(key, { path, entries, hasMore, limit: requestedLimit })
            setPages(new Map(scope.pages))
          }
          if (job.visibleError || samePath(path, scope.root)) setTreeError(null)
        } catch (error) {
          if (scopeRef.current !== scope || scope.reads.get(key) !== job) return
          if (job.visibleError && !job.dirty) setTreeError(errorText(error))
        }
      } while (job.dirty)
    })().finally(() => {
      if (scope.reads.get(key) === job) scope.reads.delete(key)
    })
    return job.promise
  }, [])

  useLayoutEffect(() => {
    setPages(new Map())
    setTreeError(null)
    setExpanded({})
    setSelected(null)
    if (!root || !port) return
    const scope: TreeScope = { root, pages: new Map(), reads: new Map(), started: new Map() }
    scopeRef.current = scope
    const bench = api()
    const off = bench.onTreeChange((event) => {
      if (!samePath(event.root, scope.root)) return
      for (const path of event.dirs) {
        const key = pathKey(path)
        const page = scope.pages.get(key)
        const limit = page?.limit ?? scope.reads.get(key)?.limit
        if (limit) void readDirectory(scope, page?.path ?? path, limit, false, event.at)
      }
    })
    bench.watchTree(root)
    void readDirectory(scope, root, PAGE_SIZE, true)
    return () => {
      scopeRef.current = null
      off()
      bench.watchTree(null)
    }
  }, [root, port, readDirectory])

  const loadDir = useCallback((path: string): void => {
    const scope = scopeRef.current
    if (!scope) return
    const key = pathKey(path)
    if (!scope.pages.has(key) && !scope.reads.has(key)) void readDirectory(scope, path, PAGE_SIZE, true)
  }, [readDirectory])

  const loadMore = useCallback((path: string): void => {
    const scope = scopeRef.current
    if (!scope) return
    const key = pathKey(path)
    const page = scope.pages.get(key)
    if (page?.hasMore && (scope.reads.get(key)?.limit ?? 0) <= page.limit) {
      void readDirectory(scope, path, page.limit + PAGE_SIZE, true)
    }
  }, [readDirectory])

  const refreshDirectory = useCallback(async (path: string): Promise<void> => {
    const scope = scopeRef.current
    if (!scope || !isPathUnder(path, scope.root)) return
    const key = pathKey(path)
    await readDirectory(scope, path, scope.pages.get(key)?.limit ?? PAGE_SIZE, true)
  }, [readDirectory])

  const refreshTree = useCallback(async (): Promise<void> => {
    const scope = scopeRef.current
    if (!scope) return
    await readDirectory(scope, scope.root, scope.pages.get(pathKey(scope.root))?.limit ?? PAGE_SIZE, true)
    for (const page of [...scope.pages.values()]) {
      if (scopeRef.current !== scope) return
      const current = scope.pages.get(pathKey(page.path))
      if (current && !samePath(page.path, scope.root)) {
        await readDirectory(scope, current.path, current.limit, true)
      }
    }
  }, [readDirectory])

  return {
    pages, treeError, expanded, setExpanded, selected, setSelected,
    loadDir, loadMore, refreshDirectory, refreshTree,
  }
}
