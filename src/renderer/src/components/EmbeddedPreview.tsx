import { useEffect } from 'react'
import type { MutableRefObject } from 'react'
import { PREVIEW_PARTITION } from '../../../shared/preview'
import type { WebviewElement } from '../webview'

export interface EmbeddedPreviewProps {
  url: string
  width: number
  height: number
  webviewRef: MutableRefObject<WebviewElement | null>
  onGuest: (id: number | null) => void
  onError: (message: string) => void
}

// 内嵌预览用 <webview> 而不是 iframe：它有自己的 DevTools 目标和真实的
// 浏览上下文，同时仍然留在工作台面板里，不需要再开一个独立窗口。
// 宽高必须显式传给 webview：Electron 在元素初始高度为 0 时会按默认 150px
// 建 guest，之后只改 CSS 高度不会同步到页面视口。
export function EmbeddedPreview({
  url,
  width,
  height,
  webviewRef,
  onGuest,
  onError,
}: EmbeddedPreviewProps) {
  useEffect(() => {
    const element = webviewRef.current
    if (!element) return
    const ready = (): void => {
      onError('')
      const id = element.getWebContentsId?.()
      if (id) onGuest(id)
    }
    const failed = (event: Event): void => {
      const detail = event as Event & { errorCode?: number; errorDescription?: string }
      if (detail.errorCode === -3) return
      onError(detail.errorDescription || '预览页面加载失败')
    }
    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-fail-load', failed)
    return () => {
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-fail-load', failed)
      onGuest(null)
    }
  }, [webviewRef, onGuest, onError])

  useEffect(() => {
    const element = webviewRef.current
    if (element && url && element.src !== url) element.src = url
  }, [url, webviewRef])

  return (
    <webview
      ref={webviewRef as never}
      className="dev-preview-webview"
      src={url}
      partition={PREVIEW_PARTITION}
      style={{ width, height }}
    />
  )
}
