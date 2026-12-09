import { useCallback, useState } from 'react'
import type { MutableRefObject } from 'react'
import type { DevRunnable, DevScanResponse } from '../../../../shared/dev-workbench'
import type { ProjectConfigState } from './dev-workbench-ui'
import { api, baseName, errorText } from './dev-workbench-ui'
import type { Notice, ResolveProjectEnvironment, RunWorkbenchAction } from './useWorkbenchActionRunner'

interface Options {
  root: string | null
  setActivePath: (path: string) => void
  addTab: (path: string) => void
  closeMenus: () => void
  envFor: ResolveProjectEnvironment
  runAction: RunWorkbenchAction
  previewKnownFor: (path: string) => boolean
  setView: (view: 'preview' | 'logs') => void
  autoPreviewPathRef: MutableRefObject<string | null>
  setNotice: (notice: Notice) => void
  refreshState: () => Promise<void>
  setScan: (scan: DevScanResponse | null) => void
}

// 项目卡片的运行控制与启动配置。
export function useProjectRunActions({
  root,
  setActivePath,
  addTab,
  closeMenus,
  envFor,
  runAction,
  previewKnownFor,
  setView,
  autoPreviewPathRef,
  setNotice,
  refreshState,
  setScan,
}: Options) {
  const [projectConfig, setProjectConfig] = useState<ProjectConfigState | null>(null)
  const [projectSaving, setProjectSaving] = useState(false)

  const startTarget = useCallback(
    (path: string, options?: { keepView?: boolean }): void => {
      // 多服务工程的启动结果在服务面板里逐个体现，不要把人从面板踢到日志页：
      // 聚合日志本来就没有单独的进程，切过去只会看到空白。
      if (!options?.keepView) {
        setActivePath(path)
        const known = previewKnownFor(path)
        // 没有已知预览地址时先看日志：启动失败/纯命令行项目停在预览页只会是一片空白。
        autoPreviewPathRef.current = known ? null : path
        setView(known ? 'preview' : 'logs')
        addTab(path)
      }
      void runAction(
        'start',
        async () => {
          const env = await envFor(path)
          return api().request('/server', 'POST', { action: 'start', path, env })
        },
        '已启动',
      )
    },
    [addTab, autoPreviewPathRef, envFor, previewKnownFor, runAction, setActivePath, setView],
  )

  const openProjectConfig = useCallback(
    (item: DevRunnable): void => {
      closeMenus()
      setProjectConfig({
        path: item.path,
        name: item.name || baseName(item.path),
        devCommand: item.devCommand ?? '',
        buildCommand: item.buildCommand ?? '',
        port: item.port ? String(item.port) : '',
        miniprogram: Boolean(item.miniprogram),
      })
    },
    [closeMenus],
  )

  const stopProject = useCallback(
    (path: string): void => {
      void runAction(
        'stop',
        () => api().request('/server', 'POST', { action: 'stop', path }),
        '已停止',
      )
    },
    [runAction],
  )

  const saveProjectConfig = useCallback(async (): Promise<void> => {
    if (!projectConfig || projectSaving || !root) return
    const portText = projectConfig.port.trim()
    const port = portText ? Number(portText) : null
    // 小程序没有端口；只校验并保存构建命令。
    if (!projectConfig.miniprogram && port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      setNotice({ tone: 'error', text: '端口需在 1–65535 之间' })
      return
    }
    setProjectSaving(true)
    try {
      const added = await api().request<{ project?: { id?: string } }>('/workspace', 'POST', {
        action: 'add',
        path: projectConfig.path,
      })
      const id = added?.project?.id
      if (!id) throw new Error('项目登记失败')
      await api().request('/workspace', 'POST', {
        action: 'update',
        id,
        patch: {
          devCommand: projectConfig.devCommand.trim(),
          buildCommand: projectConfig.buildCommand.trim(),
          port: projectConfig.miniprogram ? null : port,
        },
      })
      setProjectConfig(null)
      setNotice({ tone: 'ok', text: '启动配置已保存' })
      await refreshState()
      const result = await api().request<DevScanResponse>(
        `/scan?path=${encodeURIComponent(root)}`,
      )
      setScan(result)
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error) })
    } finally {
      setProjectSaving(false)
    }
  }, [projectConfig, projectSaving, refreshState, root, setNotice, setScan])

  return {
    projectConfig,
    setProjectConfig,
    projectSaving,
    startTarget,
    stopProject,
    openProjectConfig,
    saveProjectConfig,
    }
}
