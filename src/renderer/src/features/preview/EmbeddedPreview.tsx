import { useEffect, useRef, useState } from 'react'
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

// 服务刚把端口打开时不一定已经能响应页面请求（vite 预热、代理转发、慢启动都会），
// 这些错误重试一次通常就好了，所以先自动重试，重试完仍失败才把错误给用户看。
const RETRYABLE = new Set([-3, -7, -100, -102, -105, -118, -324])
const RETRY_DELAYS = [500, 1200, 2400]
const FIRST_LOAD_TIMEOUT = 6000
// 页面加载完了但应用还是空的（Vite/uniapp 首次编译没跑完就会这样）：
// 等 4 秒再看一次，仍然空白就自动刷新一次，之后不再自动动页面。
// 之前的定时轮询会误判慢渲染的页面，反复重载反而更不稳。
const BLANK_RECHECK_MS = 4000
const MAX_BLANK_RELOADS = 1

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
  const blankReloadsRef = useRef(0)

  // 地址变化视为一次全新加载：清掉错误与重试计数，避免上一个项目的失败状态串过来。
  useEffect(() => {
    attemptRef.current = 0
    readyRef.current = false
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
    let blankTimer: ReturnType<typeof setTimeout> | null = null
    const stopBlankCheck = (): void => {
      if (blankTimer) clearTimeout(blankTimer)
      blankTimer = null
    }
    const probePainted = async (): Promise<boolean> => {
      try {
        const value = await element.executeJavaScript?.(PAINT_PROBE)
        return Number(value) > 0
      } catch {
        // guest 还没准备好时探测会失败，按「还没画出来」处理，交给下一次检查。
        return false
      }
    }
    // 加载完成但仍然空白：多半是开发服务器还在首次编译。等 4 秒再看一眼，
    // 仍空白就刷新一次；只刷新一次，避免把渲染慢的页面当成空白反复重载。
    const scheduleBlankCheck = (): void => {
      stopBlankCheck()
      blankTimer = setTimeout(() => {
        blankTimer = null
        void (async () => {
          if (!element.isConnected) return
          if (await probePainted()) {
            onLoading(false)
            return
          }
          if (readyRef.current && blankReloadsRef.current < MAX_BLANK_RELOADS) {
            blankReloadsRef.current += 1
            readyRef.current = false
            onLoading(true)
            element.reload?.()
            return
          }
          // 刷新过还是空白：撤掉遮罩，让用户看到真实页面或错误提示。
          onLoading(false)
        })()
      }, BLANK_RECHECK_MS)
    }
    const ready = (): void => {
      readyRef.current = true
      onError('')
      const id = element.getWebContentsId?.()
      if (id) onGuest(id)
      void probePainted().then((painted) => {
        if (painted) {
          onLoading(false)
          return
        }
        scheduleBlankCheck()
      })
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
    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-fail-load', failed)
    return () => {
      stopBlankCheck()
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-fail-load', failed)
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
      // webview 默认屏蔽 window.open / target=_blank，必须显式放开，弹窗才会
      // 走到主进程的 setWindowOpenHandler；真正开在哪里由那边决定。
      allowpopups=""
      style={{ width, height }}
    />
  )
}
