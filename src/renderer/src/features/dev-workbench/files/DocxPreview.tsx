import { memo, useEffect, useRef, useState, type MouseEvent } from 'react'
import { renderAsync } from 'docx-preview'

interface Props {
  url: string
  name: string
  onExternal: () => void
}

function errorLine(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const line = raw.split('\n')[0]?.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() ?? ''
  return line.slice(0, 160) || '未知错误'
}

// Word 预览：通过本地媒体地址取二进制，交给 docx-preview 渲染成 DOM。
// 文档里的链接不交给主窗口导航，外部链接走系统浏览器。
export default memo(function DocxPreview({ url, name, onExternal }: Props): JSX.Element {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const styleRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const body = bodyRef.current
    const style = styleRef.current
    if (!body || !style) return
    let cancelled = false
    const controller = new AbortController()
    setStatus('loading')
    setError('')
    body.innerHTML = ''
    style.innerHTML = ''
    void (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error(`读取文件失败（HTTP ${response.status}）`)
        const buffer = await response.arrayBuffer()
        if (cancelled) return
        await renderAsync(buffer, body, style, {
          className: 'dev-docx-doc',
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          useBase64URL: true,
        })
        if (!cancelled) setStatus('ready')
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return
        setStatus('error')
        setError(errorLine(err))
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [url, reloadKey])

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    const anchor = (event.target as HTMLElement | null)?.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (!href || href.startsWith('#')) return
    event.preventDefault()
    if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
  }

  return (
    <div className="dev-office-viewer" aria-label={`${name} Word 预览`}>
      {status === 'loading' ? (
        <div className="dev-file-empty">
          <span className="spinner" />
          <span>正在解析 Word 文档…</span>
        </div>
      ) : null}
      {status === 'error' ? (
        <div className="dev-file-empty">
          <span>文档解析失败：{error}</span>
          <span className="dev-file-empty-actions">
            <button type="button" onClick={() => setReloadKey((key) => key + 1)}>重试</button>
            <button type="button" onClick={onExternal}>用默认程序打开</button>
          </span>
        </div>
      ) : null}
      <div className={`dev-docx-scroll${status === 'ready' ? '' : ' is-hidden'}`} onClick={handleClick}>
        <div ref={bodyRef} className="dev-docx-body" />
        <div ref={styleRef} className="dev-docx-style" />
      </div>
    </div>
  )
})
