import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { DevWorkspace } from '../../../../shared/dev-workbench'
import type { RootSwitchRequest } from '../../../../shared/session-center'
import { api, baseName, errorText } from './dev-workbench-ui'
import { pathKey, samePath } from './project-path'

interface Options {
  root: string | null
  setRoot: (root: string | null) => void
  rootRequest: RootSwitchRequest | null
  recentRoots: readonly string[]
  workspaces: readonly DevWorkspace[]
  discardFileEdit: () => boolean
  onError: (message: string) => void
}

export function useWorkspaceSelection({
  root, setRoot, rootRequest, recentRoots, workspaces, discardFileEdit, onError,
}: Options) {
  const handledRequest = useRef(0)
  const changeRoot = useCallback((next: string | null): boolean => {
    if (!samePath(next, root) && !discardFileEdit()) return false
    setRoot(next)
    return true
  }, [discardFileEdit, root, setRoot])

  useEffect(() => {
    if (!rootRequest || rootRequest.seq === handledRequest.current) return
    handledRequest.current = rootRequest.seq
    if (!rootRequest.path || samePath(root, rootRequest.path)) return
    if (!changeRoot(rootRequest.path)) onError('已取消切换：文件有未保存修改')
  }, [changeRoot, onError, root, rootRequest])

  const pickFolder = (): void => {
    void api().pickFolder()
      .then((picked) => { if (picked) changeRoot(picked) })
      .catch((error) => onError(errorText(error)))
  }

  const workspaceOptions = useMemo(() => {
    const options: DevWorkspace[] = []
    const seen = new Set<string>()
    // 保留当前目录原始字符串，保证与原生 select 的 value 完全一致。
    const push = (item: DevWorkspace): void => {
      if (!item.path) return
      const key = pathKey(item.path)
      if (seen.has(key)) return
      seen.add(key)
      options.push(item)
    }
    if (root) push({ id: 'current', path: root, title: baseName(root) })
    for (const path of recentRoots) push({ id: `recent:${path}`, path, title: baseName(path) })
    for (const workspace of workspaces) push(workspace)
    return options
  }, [recentRoots, root, workspaces])

  return { changeRoot, pickFolder, workspaceOptions }
}
