import { useCallback, useEffect, useRef, useState } from 'react'
import { ACTIVE_KEY, HISTORY_KEY, MAX_OPEN_TABS, ROOT_KEY, TABS_KEY, readOpenTabs, samePath } from './dev-workbench-ui'

function readRecentRoots(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function readActivePath(): string | null {
  // 先恢复上次选中的运行目标；否则首帧 activePath=null 的 effect 会先清掉
  // localStorage，随后 root 初始化只能退回第一个 tab，刷新后选中项会丢。
  try {
    return localStorage.getItem(ACTIVE_KEY)
  } catch {
    return null
  }
}

// 工作区选择状态：根目录、最近打开、当前运行目标和顶部 tab。
export function useWorkbenchWorkspace() {
  const [root, setRoot] = useState<string | null>(null)
  const [recentRoots, setRecentRoots] = useState<string[]>(readRecentRoots)
  const [activePath, setActivePath] = useState<string | null>(readActivePath)
  const [openPaths, setOpenPaths] = useState<string[]>(readOpenTabs)
  const openPathsRef = useRef(openPaths)

  useEffect(() => {
    openPathsRef.current = openPaths
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(openPaths))
    } catch {
      // 标签只是视图状态，localStorage 写失败不影响本次使用。
    }
  }, [openPaths])

  useEffect(() => {
    try {
      if (activePath) localStorage.setItem(ACTIVE_KEY, activePath)
      else localStorage.removeItem(ACTIVE_KEY)
    } catch {
      // 运行目标仍可在本次使用中切换。
    }
  }, [activePath])

  const rememberRoot = useCallback((path: string): void => {
    try {
      localStorage.setItem(ROOT_KEY, path)
    } catch {
      // 当前工作区仍保留在 state。
    }
    setRecentRoots((current) => [path, ...current.filter((item) => !samePath(item, path))].slice(0, 8))
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(recentRoots))
    } catch {
      // 最近目录仍可在本次使用中选择。
    }
  }, [recentRoots])

  const addTab = useCallback((path: string): void => {
    setOpenPaths((current) => {
      if (current.some((item) => samePath(item, path))) return current
      return [...current, path].slice(-MAX_OPEN_TABS)
    })
  }, [])

  const closeTab = useCallback(
    (path: string): void => {
      const next = openPaths.filter((item) => !samePath(item, path))
      setOpenPaths(next)
      if (samePath(activePath, path)) setActivePath(next[0] ?? null)
    },
    [activePath, openPaths],
  )

  return {
    root,
    setRoot,
    recentRoots,
    rememberRoot,
    activePath,
    setActivePath,
    openPaths,
    setOpenPaths,
    openPathsRef,
    addTab,
    closeTab,
  }
}
