import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type {
  DevContextResponse, DevRunnable, DevScanResponse, DevStateSnapshot,
  DevTreeEntry, DevTreeResponse, DevWorkspace, DevWorkspacesResponse,
} from '../../../../shared/dev-workbench'
import { ACTIVE_KEY, api, baseName, collectRunnable, errorText, isPathUnder, ROOT_KEY } from './dev-workbench-ui'
import { samePath } from './project-path'
import { restoreWorkspaceTarget } from './workspace-target'

interface Options {
  port: number | null
  root: string | null
  setRoot: (value: string | null) => void
  rememberRoot: (root: string) => void
  activePath: string | null
  setActivePath: Dispatch<SetStateAction<string | null>>
  openPathsRef: RefObject<string[]>
  setTree: (tree: DevTreeEntry[] | null) => void
  setTreeError: (message: string | null) => void
  resetTree: () => void
  setSnapshot: (snapshot: DevStateSnapshot | null) => void
  setScan: Dispatch<SetStateAction<DevScanResponse | null>>
  resetWorkspaceView: () => void
  onError: (message: string) => void
}

function readPath(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function scanRoot(root: string): Promise<DevScanResponse> {
  return api().request<DevScanResponse>(`/scan?path=${encodeURIComponent(root)}`)
}

async function inspectProject(path: string): Promise<DevRunnable> {
  const { detected } = await api().request<{ detected?: DevRunnable }>(`/inspect?path=${encodeURIComponent(path)}`)
  return { ...detected, path, name: detected?.name || baseName(path) }
}

export function useWorkspaceLoading({
  port, root, setRoot, rememberRoot, activePath, setActivePath, openPathsRef,
  setTree, setTreeError, resetTree, setSnapshot, setScan, resetWorkspaceView, onError,
}: Options) {
  const [workspaces, setWorkspaces] = useState<DevWorkspace[]>([])
  const [reloadKey, setReloadKey] = useState(0)
  const scopeRef = useRef<{ root: string; port: number } | null>(null)
  const reloadWorkspace = useCallback(() => setReloadKey((value) => value + 1), [])

  useEffect(() => {
    if (!port) {
      setWorkspaces([])
      setRoot(null)
      setSnapshot(null)
      setTree(null)
      setTreeError(null)
      return
    }
    let alive = true
    void (async () => {
      const [workspaceResult, contextResult] = await Promise.all([
        api().request<DevWorkspacesResponse>('/workspaces').catch(() => null),
        api().request<DevContextResponse>('/context').catch(() => null),
      ])
      if (!alive) return
      setWorkspaces(workspaceResult?.workspaces ?? [])
      setRoot(
        readPath(ROOT_KEY)
        || contextResult?.root
        || contextResult?.directory
        || workspaceResult?.workspaces?.[0]?.path
        || null,
      )
    })()
    return () => { alive = false }
  }, [port, setRoot, setSnapshot, setTree, setTreeError])

  useEffect(() => {
    if (!root || !port) return
    const scope = { root, port }
    scopeRef.current = scope
    rememberRoot(root)
    resetTree()
    resetWorkspaceView()
    setScan(null)

    void (async () => {
      try {
        // 目录登记完成后，Host 才能按路径提供项目状态和扫描结果。
        await api().request('/workspace', 'POST', { action: 'add', path: root })
        if (scopeRef.current !== scope) return
        const [treeResult, stateResult, scanResult] = await Promise.all([
          api().request<DevTreeResponse>(`/tree?path=${encodeURIComponent(root)}&depth=3`),
          api().request<DevStateSnapshot>('/state'),
          scanRoot(root).catch(() => null),
        ])
        if (scopeRef.current !== scope) return
        setTree(treeResult.tree.entries)
        setSnapshot(stateResult)
        setScan(scanResult)
        const rootProject = stateResult.projects?.find((project) => samePath(project.path, root))
        const runnable = collectRunnable(root, rootProject, scanResult)
        const saved = readPath(ACTIVE_KEY)
        const preferred = runnable.find((item) => samePath(item.path, saved))
          ?? runnable.find((item) => samePath(item.path, root))
          ?? runnable[0]
        setActivePath((current) =>
          restoreWorkspaceTarget(root, current, preferred?.path, readPath(ACTIVE_KEY), openPathsRef.current ?? []),
        )
      } catch (error) {
        if (scopeRef.current === scope) setTreeError(errorText(error))
      }
    })()
    return () => { scopeRef.current = null }
  }, [
    root, port, reloadKey, rememberRoot, resetTree, resetWorkspaceView,
    setTree, setTreeError, setSnapshot, setScan, setActivePath, openPathsRef,
  ])

  useEffect(() => {
    if (!activePath || !port) return
    let alive = true
    void (async () => {
      try {
        await api().request('/workspace', 'POST', { action: 'add', path: activePath })
        if (!alive) return
        const next = await api().request<DevStateSnapshot>('/state')
        if (alive) setSnapshot(next)
      } catch {
        // 目录仍可浏览，运行操作遇到登记错误时会报告具体原因。
      }
    })()
    return () => { alive = false }
  }, [activePath, port, setSnapshot])

  const rescanWorkspace = (): void => {
    const scope = scopeRef.current
    if (!scope || scope.root !== root || scope.port !== port) return
    void scanRoot(scope.root)
      .then((result) => { if (scopeRef.current === scope) setScan(result) })
      .catch((error) => { if (scopeRef.current === scope) onError(errorText(error)) })
  }

  const inspectDirectory = (entry: DevTreeEntry): void => {
    const scope = scopeRef.current
    if (!scope || scope.root !== root || scope.port !== port) return
    void inspectProject(entry.path)
      .then((item) => {
        if (scopeRef.current !== scope || !(item.runnable || item.hbuilderx || item.miniprogram || item.buildCommand)) return
        setScan((current) => {
          if (!current) return current
          const existing = current.projects ?? current.runnable ?? []
          if (existing.some((other) => samePath(other.path, item.path))) return current
          const projects = [...existing, item]
          return { ...current, projects, runnable: projects.filter((item) => item.runnable) }
        })
      })
      .catch(() => undefined)
  }

  const pickProject = async (): Promise<DevRunnable | null> => {
    const scope = scopeRef.current
    if (!scope || scope.root !== root || scope.port !== port) return null
    try {
      const path = await api().pickFolder()
      if (!path || scopeRef.current !== scope) return null
      if (!isPathUnder(path, scope.root)) {
        onError('请选择当前工作区内的目录，其他目录可通过「打开目录」切换工作区。')
        return null
      }
      const item = await inspectProject(path)
      return scopeRef.current === scope ? item : null
    } catch (error) {
      if (scopeRef.current === scope) onError(errorText(error))
      return null
    }
  }

  return { workspaces, reloadWorkspace, rescanWorkspace, inspectDirectory, pickProject }
}
