import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import pdfWorkerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?raw'

// 打包后渲染层是 file:// 页面，直接加载 file:// worker 在部分 Electron 版本会被拦；
// 用 ?raw 内联 worker 源码再转成 blob URL，开发态和打包态都能起 worker（CSP 已放行 blob:）。
pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(
  new Blob([pdfWorkerSource], { type: 'text/javascript' }),
)

interface Props {
  url: string
  name: string
  onExternal: () => void
}

const MIN_ZOOM = 50
const MAX_ZOOM = 400
const ZOOM_STEP = 25

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message.slice(0, 200)
  return String(error).slice(0, 200)
}

function isCancelled(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'name' in error
    && (error as { name?: string }).name === 'RenderingCancelledException',
  )
}

// PDF 预览：pdf.js 懒加载，只渲染当前页 canvas（省内存）；支持翻页、适应宽度和缩放。
export default memo(function PdfPreview({ url, name, onExternal }: Props): JSX.Element {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [pageNumber, setPageNumber] = useState(1)
  const [fitWidth, setFitWidth] = useState(true)
  const [zoomPercent, setZoomPercent] = useState(100)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [renderError, setRenderError] = useState('')
  const [rendering, setRendering] = useState(false)
  const [containerWidth, setContainerWidth] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const activeRenderRef = useRef<{ cancel: () => void; promise: Promise<void> } | null>(null)

  // 文档加载：url / 重试变化时重新拉取，卸载或切换时销毁任务。
  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    setLoadError('')
    setRenderError('')
    setDoc(null)
    setPageCount(0)
    setPageNumber(1)
    const task = pdfjs.getDocument({ url })
    task.promise
      .then((loaded) => {
        if (cancelled) return
        setDoc(loaded)
        setPageCount(loaded.numPages)
        setStatus('ready')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setStatus('error')
        setLoadError(messageOf(error))
      })
    return () => {
      cancelled = true
      void task.destroy().catch(() => undefined)
    }
  }, [url, reloadKey])

  // 适应宽度依赖容器实际宽度，窗口/面板变化时跟着重算。
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = (): void => setContainerWidth(Math.floor(el.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [status])

  // 只渲染当前页；上一页的渲染任务取消后再画，避免旧画面覆盖新内容。
  useEffect(() => {
    const canvas = canvasRef.current
    const container = scrollRef.current
    if (!doc || !canvas || !container || status !== 'ready') return
    let cancelled = false
    setRenderError('')
    setRendering(true)
    void (async () => {
      // 先等上一轮渲染取消并真正停下，再复用同一个 canvas，避免 pdf.js 报
      // “同一 canvas 不能并发 render”或旧画面覆盖新页。
      const previous = activeRenderRef.current
      if (previous) {
        previous.cancel()
        await previous.promise.catch(() => undefined)
      }
      if (cancelled) return
      try {
        const page = await doc.getPage(pageNumber)
        if (cancelled) return
        const baseViewport = page.getViewport({ scale: 1 })
        const available = Math.max(240, (containerWidth || container.clientWidth || 640) - 24)
        const fitScale = available / baseViewport.width
        const displayScale = fitWidth ? fitScale : fitScale * (zoomPercent / 100)
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
        const viewport = page.getViewport({ scale: displayScale * dpr })
        const context = canvas.getContext('2d', { alpha: false })
        if (!context) throw new Error('画布不可用')
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`
        const renderTask = page.render({ canvas, canvasContext: context, viewport })
        activeRenderRef.current = renderTask
        try {
          await renderTask.promise
        } finally {
          if (activeRenderRef.current === renderTask) activeRenderRef.current = null
        }
        if (!cancelled) setRendering(false)
      } catch (error) {
        if (cancelled || isCancelled(error)) return
        setRendering(false)
        setRenderError(messageOf(error))
      }
    })()
    return () => {
      cancelled = true
      activeRenderRef.current?.cancel()
    }
  }, [doc, status, pageNumber, fitWidth, zoomPercent, containerWidth])

  const zoomBy = useCallback((delta: number): void => {
    const base = fitWidth ? 100 : zoomPercent
    setFitWidth(false)
    setZoomPercent(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, base + delta)))
  }, [fitWidth, zoomPercent])

  const goTo = useCallback((next: number): void => {
    setPageNumber(Math.min(Math.max(1, pageCount), Math.max(1, next)))
  }, [pageCount])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (status !== 'ready') return
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault()
      goTo(pageNumber - 1)
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault()
      goTo(pageNumber + 1)
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      zoomBy(ZOOM_STEP)
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault()
      zoomBy(-ZOOM_STEP)
    } else if (event.key === '0') {
      event.preventDefault()
      setFitWidth(true)
      setZoomPercent(100)
    }
  }

  if (status === 'loading') {
    return (
      <div className="dev-file-empty">
        <span className="spinner" />
        <span>正在加载 PDF…</span>
      </div>
    )
  }
  if (status === 'error') {
    return (
      <div className="dev-file-empty">
        <span>PDF 加载失败：{loadError || '文件可能已损坏或格式不受支持'}</span>
        <span className="dev-file-empty-actions">
          <button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button>
          <button type="button" onClick={onExternal}>用默认程序打开</button>
        </span>
      </div>
    )
  }

  return (
    <div className="dev-pdf-viewer" tabIndex={0} aria-label={`${name} PDF 预览，左右方向键翻页`} onKeyDown={onKeyDown}>
      <div className="dev-view-toolbar" role="toolbar" aria-label="PDF 翻页与缩放">
        <button type="button" onClick={() => goTo(pageNumber - 1)} disabled={pageNumber <= 1 || rendering}>上一页</button>
        <span className="dev-view-value" aria-live="polite">{pageNumber} / {pageCount} 页</span>
        <button type="button" onClick={() => goTo(pageNumber + 1)} disabled={pageNumber >= pageCount}>下一页</button>
        <span className="dev-view-spacer" />
        <button type="button" aria-label="缩小" onClick={() => zoomBy(-ZOOM_STEP)}>−</button>
        <button
          type="button"
          className={fitWidth ? 'is-active' : ''}
          onClick={() => {
            setFitWidth(true)
            setZoomPercent(100)
          }}
        >
          适应宽度
        </button>
        <span className="dev-view-value" aria-live="polite">{fitWidth ? '适应' : `${zoomPercent}%`}</span>
        <button type="button" aria-label="放大" onClick={() => zoomBy(ZOOM_STEP)}>＋</button>
      </div>
      <div className="dev-pdf-scroll" ref={scrollRef}>
        {renderError ? (
          <div className="dev-file-empty">
            <span>这一页渲染失败：{renderError}</span>
            <span className="dev-file-empty-actions">
              <button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button>
              <button type="button" onClick={onExternal}>用默认程序打开</button>
            </span>
          </div>
        ) : (
          <div className="dev-pdf-page">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={`${name} 第 ${pageNumber} 页`}
            />
            {rendering ? <div className="dev-pdf-rendering" role="status">正在渲染…</div> : null}
          </div>
        )}
      </div>
    </div>
  )
})
