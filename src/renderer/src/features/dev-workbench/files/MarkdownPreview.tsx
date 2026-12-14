import { useMemo, type MouseEvent } from 'react'
import DOMPurify from 'dompurify'
import { marked } from 'marked'

interface Props {
  source: string
  className?: string
}

// Markdown 渲染：marked 负责解析、DOMPurify 负责净化。
// 源文件来自工作区，按不可信内容处理，避免把脚本直接插进渲染层。
export function MarkdownPreview({ source, className }: Props): JSX.Element {
  // Markdown 里的链接一律不交给主窗口导航：相对路径没有可靠语义，
  // http(s) 明确交给系统浏览器。主进程还有导航白名单兜底，这里先做一层。
  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    const anchor = (event.target as HTMLElement | null)?.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href')?.trim() ?? ''
    if (!href || href.startsWith('#')) return
    event.preventDefault()
    if (/^https?:\/\//i.test(href)) {
      window.open(href, '_blank', 'noopener,noreferrer')
    }
  }

  const html = useMemo(() => {
    try {
      const parsed = marked.parse(source, { async: false, gfm: true, breaks: false }) as string
      return DOMPurify.sanitize(parsed)
    } catch {
      // 解析失败时退回纯文本，保证文件内容仍可读。
      return `<pre>${source.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch] ?? ch)}</pre>`
    }
  }, [source])

  return (
    <div
      className={`dev-markdown${className ? ` ${className}` : ''}`}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
