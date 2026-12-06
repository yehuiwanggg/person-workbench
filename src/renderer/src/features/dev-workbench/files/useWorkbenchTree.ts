import { useCallback, useEffect, useRef, useState } from 'react'
import type { DevTreeEntry, DevTreeResponse } from '../../../../../shared/dev-workbench'
import { mergeTreeEntries, replaceTreeDir } from '../../../../../shared/tree-merge'
import { api, errorText, pathKey, samePath } from '../dev-workbench-ui'

// 目录树只负责“读盘 + 跟随变化 + 展开状态”：
// 根目录切换后的项目/服务编排仍留在面板，这里只接收 root/port。
export function useWorkbenchTree(root: string | null, port: number | null) {
  const [tree, setTree] = useState<DevTreeEntry[] | null>(null)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // 初始树只读 3 层；更深的目录在第一次展开时单独补读，避免一次请求扫全仓库。
  const loadingDirsRef = useRef<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const refreshTreeDirsRef = useRef<(dirs: string[]) => Promise<void>>(async () => {})

  // 文件树跟随磁盘：让壳监听当前根目录，变化时只重读受影响的目录。
  // 通过 ref 调最新实现，避免把刷新函数写进依赖导致反复重订阅。
  useEffect(() => {
    if (!root) return
    window.personWorkbench.devWorkbench.watchTree(root)
    const off = window.personWorkbench.devWorkbench.onTreeChange((event) => {
      if (!samePath(event.root, root)) return
      void refreshTreeDirsRef.current(event.dirs)
    })
    return () => {
      off()
      window.personWorkbench.devWorkbench.watchTree(null)
    }
  }, [root])

  const refreshTree = useCallback(async (): Promise<void> => {
    if (!root || !port) return
    try {
      const result = await api().request<DevTreeResponse>(
        `/tree?path=${encodeURIComponent(root)}&depth=3`,
      )
      // 整体刷新也走合并：节点引用稳定，界面不会整棵重建。
      setTree((current) => mergeTreeEntries(current ?? [], result.tree.entries))
      setTreeError(null)
    } catch (error) {
      setTreeError(errorText(error))
    }
  }, [root, port])

  /**
   * 磁盘变化（外部编辑器保存、DSH 写文件）后只重读受影响的目录。
   * 没变化就什么都不做——不 setTree、不切 loading，界面完全无感。
   */
  const refreshTreeDirs = useCallback(
    async (dirs: string[]): Promise<void> => {
      if (!root || !port) return
      const unique = [...new Set(dirs.map(pathKey))]
      // 串行读取：一次保存通常只涉及一两个目录，串行不会慢，还能避免
      // 父目录与子目录同时读时后到的旧结果覆盖新结果。
      for (const key of unique) {
        try {
          const result = await api().request<DevTreeResponse>(
            `/tree?path=${encodeURIComponent(key)}&depth=1`,
          )
          setTree((current) =>
            current ? replaceTreeDir(current, root, key, result.tree.entries)[0] : current,
          )
        } catch {
          // 目录在两次读之间被删掉是正常竞态，下一次事件会带回新状态。
        }
      }
    },
    [root, port],
  )
  refreshTreeDirsRef.current = refreshTreeDirs

  // 只负责按需读一层；是否展开、展开后要不要顺势探测项目由面板编排。
  const loadDir = useCallback(
    async (entry: DevTreeEntry): Promise<void> => {
      if (!root || !entry.dir || entry.children !== undefined) return
      if (loadingDirsRef.current.has(entry.path)) return
      loadingDirsRef.current.add(entry.path)
      try {
        const result = await api().request<DevTreeResponse>(
          `/tree?path=${encodeURIComponent(entry.path)}&depth=1`,
        )
        setTree((current) =>
          current ? replaceTreeDir(current, root, entry.path, result.tree.entries)[0] : current,
        )
      } finally {
        loadingDirsRef.current.delete(entry.path)
      }
    },
    [root],
  )

  const resetTree = useCallback((): void => {
    setTree(null)
    setTreeError(null)
    setExpanded({})
    setSelected(null)
  }, [])

  return {
    tree,
    setTree,
    treeError,
    setTreeError,
    expanded,
    setExpanded,
    selected,
    setSelected,
    loadingDirsRef,
    refreshTree,
    refreshTreeDirs,
    loadDir,
    resetTree,
  }
}