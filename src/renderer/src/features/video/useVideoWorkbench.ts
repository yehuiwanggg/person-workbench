import { useCallback, useEffect, useRef, useState } from 'react'
import type { VideoMutationResult, VideoWorkbenchState } from '../../../../shared/video'
import { errorText } from './video-ui'

export interface VideoWorkbenchController {
  state: VideoWorkbenchState | null
  loading: boolean
  error: string | null
  notice: string | null
  busy: boolean
  exportProgress: { progress: number; phase: string } | null
  /** 素材体检进度（只在体检进行中非空）。 */
  inspectProgress: { progress: number; phase: string } | null
  pipelineProgress: { progress: number; step: string } | null
  refresh: () => Promise<void>
  run: <T extends VideoMutationResult>(action: (root: string) => Promise<T>) => Promise<T | null>
  setNotice: (text: string | null) => void
  clearError: () => void
}

/**
 * 视频工作台的数据入口：打开项目、订阅主进程任务事件并静默刷新。
 * 事件里只带 root/taskId，不携带整份项目状态，避免高频进度更新把 IPC 撑大。
 */
export function useVideoWorkbench(
  workspaceRoot: string | null,
  active: boolean,
): VideoWorkbenchController {
  const [state, setState] = useState<VideoWorkbenchState | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [exportProgress, setExportProgress] = useState<{ progress: number; phase: string } | null>(null)
  const [inspectProgress, setInspectProgress] = useState<{ progress: number; phase: string } | null>(null)
  const [pipelineProgress, setPipelineProgress] = useState<{ progress: number; step: string } | null>(null)
  const rootRef = useRef(workspaceRoot)
  rootRef.current = workspaceRoot
  const refreshTimerRef = useRef<number | null>(null)
  const exportClearRef = useRef<number | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const root = rootRef.current
    if (!root) return
    try {
      const next = await window.personWorkbench.video.openProject(root)
      if (rootRef.current === root) setState(next)
    } catch (failure) {
      if (rootRef.current === root) setError(errorText(failure))
    }
  }, [])

  useEffect(() => {
    if (!active) return
    if (!workspaceRoot) {
      setState(null)
      setLoading(false)
      setError(null)
      return
    }
    setError(null)
    setLoading(true)
    let cancelled = false
    void window.personWorkbench.video.openProject(workspaceRoot)
      .then((next) => {
        if (!cancelled) setState(next)
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setState(null)
          setError(errorText(failure))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [workspaceRoot, active])

  useEffect(() => {
    if (!active || !workspaceRoot) return
    const unsubscribe = window.personWorkbench.video.onEvent((event) => {
      if (event.root && event.root !== rootRef.current) return
      // 导出进度是高频事件：只更新进度条，不触发整份状态刷新。
      if (event.type === 'export') {
        if (typeof event.progress === 'number') {
          setExportProgress({ progress: event.progress, phase: event.phase ?? '' })
          if (exportClearRef.current !== null) window.clearTimeout(exportClearRef.current)
          // 100% 之后留一会儿再收起，让用户看到确实完成了。
          if (event.progress >= 1) {
            exportClearRef.current = window.setTimeout(() => {
              exportClearRef.current = null
              setExportProgress(null)
            }, 2000)
          }
        }
        return
      }
      // 体检进度同样只更新进度文案，不触发整份状态刷新。
      if (event.type === 'inspect') {
        if (typeof event.progress === 'number') {
          setInspectProgress({ progress: event.progress, phase: event.phase ?? '' })
        }
        return
      }
      // 一键成片：步骤文案 + 整体比例，同样不刷新整份状态。
      if (event.type === 'pipeline') {
        if (typeof event.progress === 'number') {
          setPipelineProgress(event.step ? { progress: event.progress, step: event.step } : null)
        }
        return
      }
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null
        void refresh()
      }, 180)
    })
    return () => {
      unsubscribe()
      if (exportClearRef.current !== null) {
        window.clearTimeout(exportClearRef.current)
        exportClearRef.current = null
      }
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
    }
  }, [active, workspaceRoot, refresh])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3600)
    return () => window.clearTimeout(timer)
  }, [notice])

  const run = useCallback(async <T extends VideoMutationResult>(
    action: (root: string) => Promise<T>,
  ): Promise<T | null> => {
    const root = rootRef.current
    if (!root) return null
    setBusy(true)
    setError(null)
    try {
      const result = await action(root)
      if (rootRef.current === root) {
        setState(result.state)
        if (result.message) setNotice(result.message)
      }
      return result
    } catch (failure) {
      if (rootRef.current === root) setError(errorText(failure))
      // 导出失败时进度条不能停在半路。
      setExportProgress(null)
      return null
    } finally {
      setBusy(false)
    }
  }, [])

  const clearError = useCallback(() => setError(null), [])

  return { state, loading, error, notice, busy, exportProgress, inspectProgress, pipelineProgress, refresh, run, setNotice, clearError }
}
