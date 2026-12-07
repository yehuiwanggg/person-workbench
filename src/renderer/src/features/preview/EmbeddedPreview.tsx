import { useLayoutEffect } from 'react'
import type { MutableRefObject } from 'react'
import { PREVIEW_PARTITION } from '../../../../shared/preview'
import type { WebviewElement } from '../../webview'

export interface EmbeddedPreviewProps {
  url: string
  width: number
  height: number
  webviewRef: MutableRefObject<WebviewElement | null>
  onGuest: (id: number | null) => void
  onError: (message: string) => void
  onLoading: (loading: boolean) => void
}

// 显式的连接失败才重试。慢启动仍在导航时继续等待同一次请求。
const RETRYABLE = new Set([-7, -100, -102, -105, -118, -324])
const RETRY_DELAYS = [500, 1200, 2400]

function errorText(code?: number, description?: string): string {
  if (code === -102 || code === -100) return '预览服务还没准备好（连接被拒绝）'
  if (code === -105) return '预览地址解析失败'
  if (code === -7 || code === -118 || code === -324) return '预览加载超时'
  return description || '预览页面加载失败'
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
  onLoading,
}: EmbeddedPreviewProps) {
  useLayoutEffect(() => {
    const element = webviewRef.current
    if (!element || !url) return
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let retries = 0
    let failed = false
    let guestId: number | undefined

    const start = (event: Event): void => {
      const navigation = event as Event & { isMainFrame?: boolean; isInPlace?: boolean }
      if (navigation.isMainFrame === false || navigation.isInPlace) return
      clearTimeout(retryTimer)
      failed = false
      onError('')
      onLoading(true)
    }
    const ready = (): void => {
      // dom-ready 即可展示页面，应用后续的接口、脚本和分块继续在页面内加载。
      if (failed) return
      clearTimeout(retryTimer)
      retries = 0
      onLoading(false)
      const id = element.getWebContentsId?.()
      if (id && id !== guestId) {
        guestId = id
        onGuest(id)
      }
    }
    const fail = (event: Event): void => {
      const detail = event as Event & {
        errorCode?: number
        errorDescription?: string
        isMainFrame?: boolean
      }
      // 子框架失败与导航被新请求替换均由 Chromium 自行处理。
      if (detail.isMainFrame === false || detail.errorCode === -3) return
      failed = true
      clearTimeout(retryTimer)
      if (RETRYABLE.has(detail.errorCode ?? 0) && retries < RETRY_DELAYS.length) {
        retryTimer = setTimeout(() => element.reload?.(), RETRY_DELAYS[retries++])
        return
      }
      onLoading(false)
      onError(errorText(detail.errorCode, detail.errorDescription))
    }
    const stop = (): void => {
      if (!failed) onLoading(false)
    }

    onError('')
    onLoading(true)
    element.addEventListener('did-start-navigation', start)
    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-stop-loading', stop)
    element.addEventListener('did-fail-load', fail)
    return () => {
      clearTimeout(retryTimer)
      element.removeEventListener('did-start-navigation', start)
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-stop-loading', stop)
      element.removeEventListener('did-fail-load', fail)
      if (guestId) onGuest(null)
    }
  }, [url, webviewRef, onGuest, onError, onLoading])

  return (
    <webview
      ref={webviewRef as never}
      className="dev-preview-webview"
      src={url}
      partition={PREVIEW_PARTITION}
      // webview 默认屏蔽 window.open / target=_blank，必须显式放开，弹窗才会
      // 走到主进程的 setWindowOpenHandler；真正开在哪里由那边决定。
      allowpopups=""
      style={{ width, height }}
    />
  )
}
