import { useEffect, useRef, useState } from 'react'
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
  onLoading: (loading: boolean) => void
}

// 服务刚把端口打开时不一定已经能响应页面请求（vite 预热、代理转发、慢启动都会），
// 这些错误重试一次通常就好了，所以先自动重试，重试完仍失败才把错误给用户看。
const RETRYABLE = new Set([-3, -7, -100, -102, -105, -118, -324])
const RETRY_DELAYS = [500, 1200, 2400]
const FIRST_LOAD_TIMEOUT = 6000
// 页面加载完了但应用还是空的（Vite/uniapp 首次编译没跑完就会这样），
// 等一会儿自动刷新，避免用户自己点「刷新预览」。
const BLANK_CHECK_INTERVAL = 900
const BLANK_GRACE = 3000
const MAX_BLANK_RELOADS = 3
const BLANK_WATCH_WINDOW = 60000

function errorText(code?: number, description?: string): string {
  if (code === -102 || code === -100) return '预览服务还没准备好（连接被拒绝）'
  if (code === -105) return '预览地址解析失败'
  if (code === -7 || code === -118 || code === -324) return '预览加载超时'
  return description || '预览页面加载失败'
}

// 判断页面里到底有没有东西：纯文字、图片、画布、视频任意一种都算画出来了。
// 只返回数量，不读内容，避免把页面正文带回宿主。
const PAINT_PROBE = `(() => {
  const body = document.body
  if (!body) return 0
  const text = (body.innerText || '').trim().length
  const media = body.querySelector('canvas, svg, img, video, iframe')
  return text + (media ? 1 : 0)
})()`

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
  const [attempt, setAttempt] = useState(0)
  const attemptRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const readyRef = useRef(false)
  const paintedRef = useRef(false)
  const blankReloadsRef = useRef(0)

  // 地址变化视为一次全新加载：清掉错误与重试计数，避免上一个项目的失败状态串过来。
  useEffect(() => {
    attemptRef.current = 0
    readyRef.current = false
    paintedRef.current = false
    blankReloadsRef.current = 0
    setAttempt(0)
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    onError('')
    onLoading(Boolean(url))
  }, [url, onError, onLoading])

  useEffect(() => {
    const element = webviewRef.current
    if (!element) return
    let blankTimer: ReturnType<typeof setInterval> | null = null
    const stopBlankWatch = (): void => {
      if (blankTimer) clearInterval(blankTimer)
      blankTimer = null
    }
    // 加载完成但页面仍然空白：开发服务器多半还在首次编译，等几秒自动刷新。
    // 只刷新空页面，已经有内容的页面不会被重载。
    const startBlankWatch = (): void => {
      stopBlankWatch()
      const startedAt = Date.now()
      blankTimer = setInterval(() => {
        if (!element.isConnected || paintedRef.current) {
          stopBlankWatch()
          return
        }
        if (Date.now() - startedAt > BLANK_WATCH_WINDOW) {
          // 探测窗口到期还没画出东西：撤掉加载遮罩，让用户自己判断（可能是空白页）。
          onLoading(false)
          stopBlankWatch()
          return
        }
        element
          .executeJavaScript?.(PAINT_PROBE)
          .then((value) => {
            if (Number(value) > 0) {
              paintedRef.current = true
              onLoading(false)
              stopBlankWatch()
              return
            }
            if (Date.now() - startedAt < BLANK_GRACE) return
            if (blankReloadsRef.current >= MAX_BLANK_RELOADS) {
              // 重试次数用完仍是空白：撤掉遮罩，避免一直盖着影响看页面。
              onLoading(false)
              stopBlankWatch()
              return
            }
            blankReloadsRef.current += 1
            onLoading(true)
            readyRef.current = false
            element.reload?.()
          })
          .catch(() => {
            // guest 还没准备好时探测会失败，下一轮再看。
          })
      }, BLANK_CHECK_INTERVAL)
    }
    const ready = (): void => {
      readyRef.current = true
      onError('')
      const id = element.getWebContentsId?.()
      if (id) onGuest(id)
      startBlankWatch()
    }
    const failed = (event: Event): void => {
      const detail = event as Event & {
        errorCode?: number
        errorDescription?: string
        isMainFrame?: boolean
      }
      // 子框架（广告、埋点）失败不影响主文档，不打断预览。
      if (detail.isMainFrame === false) return
      if (detail.errorCode === -3 && readyRef.current) return
      if (RETRYABLE.has(detail.errorCode ?? 0) && attemptRef.current < RETRY_DELAYS.length) {
        const delay = RETRY_DELAYS[attemptRef.current]
        attemptRef.current += 1
        setAttempt(attemptRef.current)
        // 重试期间保留加载态，不弹错误横幅，避免服务刚起来时闪一下报错。
        onLoading(true)
        onError('')
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          element.reload?.()
        }, delay)
        return
      }
      onLoading(false)
      onError(errorText(detail.errorCode, detail.errorDescription))
    }
    const shown = (): void => {
      if (paintedRef.current) onLoading(false)
    }
    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-fail-load', failed)
    element.addEventListener('did-stop-loading', shown)
    return () => {
      stopBlankWatch()
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-fail-load', failed)
      element.removeEventListener('did-stop-loading', shown)
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      onGuest(null)
    }
  }, [webviewRef, onGuest, onError, onLoading])

  // 首帧迟迟没有 dom-ready（guest 建了但导航丢包）时补一次 reload，
  // 否则用户会看到一块白屏，只能自己点「刷新预览」。
  useEffect(() => {
    if (!url) return
    const element = webviewRef.current
    if (!element) return
    const timer = setTimeout(() => {
      if (readyRef.current) return
      element.reload?.()
    }, FIRST_LOAD_TIMEOUT)
    return () => clearTimeout(timer)
  }, [url, attempt, webviewRef])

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