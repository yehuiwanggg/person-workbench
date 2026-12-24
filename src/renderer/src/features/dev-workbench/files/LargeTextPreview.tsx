import { useEffect, useRef, useState } from 'react'
import type { PreviewEncoding } from '../../../../../shared/file-preview'

const ROW_HEIGHT = 20
const WINDOW_LINES = 200
const OVERSCAN = 8

interface LargeTextPreviewProps {
  root: string | null
  path: string
  total: number
  encoding: PreviewEncoding
}

// 大文本只渲染可视行；每次向主进程要 200 行，整个文件不会进入渲染层。
export function LargeTextPreview({ root, path, total, encoding }: LargeTextPreviewProps): JSX.Element {
  const [windows, setWindows] = useState<Record<number, string[]>>({})
  const [totalLines, setTotalLines] = useState(total)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const windowsRef = useRef<Record<number, string[]>>({})
  const loadingRef = useRef<Set<number>>(new Set())

  useEffect(() => {
    windowsRef.current = {}
    loadingRef.current.clear()
    setWindows({})
    setTotalLines(total)
    setScrollTop(0)
    setError(null)
    if (containerRef.current) containerRef.current.scrollTop = 0
  }, [path, total])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setHeight(element.clientHeight))
    observer.observe(element)
    setHeight(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  const first = Math.floor(scrollTop / ROW_HEIGHT)
  const visible = Math.max(1, Math.ceil(height / ROW_HEIGHT))
  const startLine = Math.max(0, first - OVERSCAN)
  const endLine = Math.min(totalLines, first + visible + OVERSCAN)
  const startWindow = Math.floor(startLine / WINDOW_LINES) * WINDOW_LINES
  const endWindow = Math.floor(Math.max(startLine, endLine - 1) / WINDOW_LINES) * WINDOW_LINES

  useEffect(() => {
    if (!root || !path || totalLines === 0) return
    for (let start = startWindow; start <= endWindow; start += WINDOW_LINES) {
      if (windowsRef.current[start] || loadingRef.current.has(start)) continue
      loadingRef.current.add(start)
      void window.personWorkbench.files
        .readTextWindow(root, path, start, WINDOW_LINES)
        .then((result) => {
          const next = { ...windowsRef.current, [start]: result.lines }
          windowsRef.current = next
          setWindows(next)
          setTotalLines((current) => (current === result.total ? current : result.total))
        })
        .catch((cause) => {
          setError(cause instanceof Error ? cause.message : String(cause))
        })
        .finally(() => loadingRef.current.delete(start))
    }
  }, [root, path, startWindow, endWindow, totalLines, reloadKey])

  const rows: JSX.Element[] = []
  for (let line = startLine; line < endLine; line += 1) {
    const windowStart = Math.floor(line / WINDOW_LINES) * WINDOW_LINES
    const text = windows[windowStart]?.[line - windowStart]
    rows.push(
      <div className="dev-large-text-row" key={line}>
        <span className="dev-large-text-no">{line + 1}</span>
        <span className="dev-large-text-line">{text ?? ''}</span>
      </div>,
    )
  }

  return (
    <div className="dev-large-text-wrap">
      <div className="dev-large-text-meta">
        <span className="dev-muted">
          {error ? `读取失败：${error}` : `${totalLines.toLocaleString()} 行 · ${encoding} · 只读`}
        </span>
        {error ? (
          <button
            type="button"
            onClick={() => {
              setError(null)
              loadingRef.current.clear()
              setReloadKey((key) => key + 1)
            }}
          >
            重试
          </button>
        ) : null}
      </div>
      <div
        className="dev-large-text"
        ref={containerRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <div className="dev-large-text-inner" style={{ height: totalLines * ROW_HEIGHT }}>
          <div
            className="dev-large-text-window"
            style={{ transform: `translateY(${startLine * ROW_HEIGHT}px)` }}
          >
            {rows}
          </div>
        </div>
      </div>
    </div>
  )
}
