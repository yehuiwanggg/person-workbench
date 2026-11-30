import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_H5_DEVICE_ID, findH5Device } from '../../../shared/h5-devices'
import type { EmbeddedPreviewDevice } from '../../../shared/preview'
import type { WebviewElement } from '../webview'
import {
  DEVICE_KEY,
  PREVIEW_MODE_KEY,
  errorText,
  readDeviceModes,
  readPreviewModes,
  sessionKey,
} from '../lib/dev-workbench-ui'
import type { PreviewMode } from '../lib/dev-workbench-ui'

// 预览偏好（Web/H5、机型）跟项目走，webview 的尺寸与模拟参数也在这里收敛，
// 面板只负责布局和把 guest 交给 EmbeddedPreview。
export function useWorkbenchPreview(activePath: string | null, enabled: boolean, view: string) {
  const [previewModes, setPreviewModes] = useState<Record<string, PreviewMode>>(readPreviewModes)
  const [deviceModes, setDeviceModes] = useState<Record<string, string>>(readDeviceModes)
  const [previewGuestId, setPreviewGuestId] = useState<number | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewStage, setPreviewStage] = useState({ width: 0, height: 0 })
  const previewWebviewRef = useRef<WebviewElement | null>(null)
  const previewStageRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    try {
      localStorage.setItem(PREVIEW_MODE_KEY, JSON.stringify(previewModes))
    } catch {
      // 预览宽度只是视图偏好，写失败回退到 Web 即可。
    }
  }, [previewModes])

  useEffect(() => {
    try {
      localStorage.setItem(DEVICE_KEY, JSON.stringify(deviceModes))
    } catch {
      // 设备只是视图偏好，写失败回退到默认机型即可。
    }
  }, [deviceModes])

  const previewMode: PreviewMode = activePath ? previewModes[sessionKey(activePath)] ?? 'web' : 'web'
  const setPreviewMode = useCallback(
    (mode: PreviewMode): void => {
      if (!activePath) return
      setPreviewModes((current) => ({ ...current, [sessionKey(activePath)]: mode }))
    },
    [activePath],
  )
  const h5Device = findH5Device(
    activePath ? deviceModes[sessionKey(activePath)] ?? DEFAULT_H5_DEVICE_ID : DEFAULT_H5_DEVICE_ID,
  )
  const setH5Device = useCallback(
    (id: string): void => {
      if (!activePath) return
      setDeviceModes((current) => ({ ...current, [sessionKey(activePath)]: id }))
    },
    [activePath],
  )
  const h5PreviewScale =
    previewMode === 'h5'
      ? Math.max(
          0.2,
          Math.min(
            1,
            previewStage.width > 0 ? (previewStage.width - 24) / h5Device.width : 1,
            previewStage.height > 0 ? (previewStage.height - 24) / h5Device.height : 1,
          ),
        )
      : 1
  // H5 只缩显示比例，逻辑视口始终等于设备宽度；webview 的 CSS 尺寸
  // 保持设备逻辑尺寸，外层再套一个缩放后的盒子。
  const h5FrameWidth = Math.round(h5Device.width * h5PreviewScale)
  const h5FrameHeight = Math.round(h5Device.height * h5PreviewScale)

  const handlePreviewGuest = useCallback((id: number | null): void => {
    setPreviewGuestId(id)
  }, [])

  const handlePreviewError = useCallback((message: string): void => {
    setPreviewError(message)
  }, [])

  // 设备档案变化时重新下发模拟参数；webview 保留当前页面，不重新加载。
  useEffect(() => {
    if (!previewGuestId) return
    const device: EmbeddedPreviewDevice | null =
      previewMode === 'h5'
        ? { width: h5Device.width, height: h5Device.height, dpr: h5Device.dpr }
        : null
    void window.personWorkbench.preview
      .setEmbeddedDevice(previewGuestId, device)
      .then(() => setPreviewError(''))
      .catch((error) => setPreviewError(errorText(error)))
  }, [previewGuestId, previewMode, h5Device])

  // 预览区尺寸变化时重算 H5 缩放，逻辑视口保持设备宽度，不被压扁。
  useEffect(() => {
    const element = previewStageRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) setPreviewStage({ width: rect.width, height: rect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, view])

  const refreshPreview = useCallback((): void => {
    previewWebviewRef.current?.reload?.()
  }, [])

  const openPreviewDevtools = useCallback((): void => {
    previewWebviewRef.current?.openDevTools?.()
  }, [])

  return {
    previewMode,
    setPreviewMode,
    h5Device,
    setH5Device,
    h5PreviewScale,
    h5FrameWidth,
    h5FrameHeight,
    previewStage,
    previewStageRef,
    previewWebviewRef,
    previewError,
    handlePreviewGuest,
    handlePreviewError,
    refreshPreview,
    openPreviewDevtools,
  }
}