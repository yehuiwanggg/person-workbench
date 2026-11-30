// 独立预览窗口的契约。
//
// 预览不在主窗口里塞 iframe：iframe 没有独立的 DevTools 目标，H5 也只能靠
// CSS 缩放伪装。这里把 URL、设备档案和窗口状态交给主进程的 BrowserWindow。

import type { H5Device } from './h5-devices'

export type PreviewDevice = Pick<H5Device, 'id' | 'name' | 'width' | 'height' | 'dpr' | 'platform'>

// 主窗口内嵌预览用独立 partition：will-attach-webview 只对这个 partition
// 放行回环 http(s)，DSH 自己的 webview 仍然只能连引擎端口。
export const PREVIEW_PARTITION = 'person-workbench-preview'

export interface EmbeddedPreviewDevice {
  width: number
  height: number
  dpr: number
}

export interface PreviewOpenInput {
  url: string
  title?: string
  deviceId?: string | null
}

export interface PreviewWindowState {
  open: boolean
  url: string | null
  deviceId: string | null
  loading: boolean
  error: string | null
}

export interface PreviewBounds {
  width: number
  height: number
  scale: number
}

export interface PreviewEmulation {
  screenPosition: 'mobile'
  screenSize: { width: number; height: number }
  viewPosition: { x: number; y: number }
  deviceScaleFactor: number
  viewSize: { width: number; height: number }
  scale: number
}

export const PREVIEW_DESKTOP_WIDTH = 1280
export const PREVIEW_DESKTOP_HEIGHT = 860
const PREVIEW_MARGIN = 64

/**
 * 返回预览窗口的内容尺寸与设备缩放。
 *
 * 设备逻辑视口不能为了塞进屏幕而改小，否则页面的媒体查询会走错分支；
 * 放不下时保持 viewSize，只缩小显示比例（scale），由 Chromium 做整体缩放。
 */
export function previewLayout(
  device: PreviewDevice | null,
  workArea: { width: number; height: number },
): PreviewBounds {
  const availableWidth = Math.max(320, workArea.width - PREVIEW_MARGIN)
  const availableHeight = Math.max(320, workArea.height - PREVIEW_MARGIN)
  if (!device) {
    return {
      width: Math.min(PREVIEW_DESKTOP_WIDTH, availableWidth),
      height: Math.min(PREVIEW_DESKTOP_HEIGHT, availableHeight),
      scale: 1,
    }
  }
  const scale = Math.min(1, availableWidth / device.width, availableHeight / device.height)
  return {
    width: Math.max(240, Math.round(device.width * scale)),
    height: Math.max(240, Math.round(device.height * scale)),
    scale: Number(scale.toFixed(4)),
  }
}

export function previewEmulation(device: PreviewDevice, scale: number): PreviewEmulation {
  return {
    screenPosition: 'mobile',
    screenSize: { width: device.width, height: device.height },
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: device.dpr,
    viewSize: { width: device.width, height: device.height },
    scale,
  }
}

export interface PreviewApi {
  open: (input: PreviewOpenInput) => Promise<PreviewWindowState>
  close: () => Promise<PreviewWindowState>
  reload: () => Promise<PreviewWindowState>
  devtools: () => Promise<PreviewWindowState>
  external: (url: string) => Promise<void>
  setDevice: (deviceId: string | null) => Promise<PreviewWindowState>
  setEmbeddedDevice: (webContentsId: number, device: EmbeddedPreviewDevice | null) => Promise<void>
  getState: () => Promise<PreviewWindowState>
  onState: (callback: (state: PreviewWindowState) => void) => () => void
}