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
  buildProjectAt: (path: string) => void
  previewKnownFor: (path: string) => boolean
  setView: (view: 'preview' | 'logs') => void
  autoPreviewPathRef: MutableRefObject<string | null>
  setNotice: (notice: Notice) => void
  refreshState: () => Promise<void>
  setScan: (scan: DevScanResponse | null) => void
}

// 运行控制与项目启动配置。小程序入口通过构建回调产生预览产物。
export function useProjectRunActions({
  root,
  setActivePath,
  addTab,
  closeMenus,
  envFor,
  runAction,
  buildProjectAt,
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
    (path: string): void => {
      setActivePath(path)
      const known = previewKnownFor(path)
      // 没有已知预览地址时先看日志：启动失败/纯命令行项目停在预览页只会是一片空白。
      autoPreviewPathRef.current = known ? null : path
      setView(known ? 'preview' : 'logs')
      addTab(path)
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
      if (item.path) setActivePath(item.path)
      setProjectConfig({
        path: item.path,
        name: item.name || baseName(item.path),
        devCommand: item.devCommand ?? '',
        buildCommand: item.buildCommand ?? '',
        port: item.port ? String(item.port) : '',
        miniprogram: Boolean(item.miniprogram),
      })
    },
    [closeMenus, setActivePath],
  )

  const launchProject = useCallback(
    (item: DevRunnable): void => {
      if (item.miniprogram) {
        // 小程序没有可启动的服务：先把它设为当前项目，有构建命令就直接构建，
        // 没有就打开配置让用户填 build:mp-weixin。
        setActivePath(item.path)
        addTab(item.path)
        if (item.buildCommand) buildProjectAt(item.path)
        else openProjectConfig(item)
        return
      }
      if (!item.runnable) {
        // HBuilderX 这类工程没有命令行启动方式，点图标先让用户填命令。
        openProjectConfig(item)
        return
      }
      startTarget(item.path)
    },
    [addTab, buildProjectAt, openProjectConfig, setActivePath, startTarget],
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
    launchProject,
    saveProjectConfig,
    }
}
