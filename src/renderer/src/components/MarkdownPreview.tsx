import { useMemo } from 'react'
import DOMPurify from 'dompurify'
import { marked } from 'marked'

interface Props {
  source: string
  className?: string
}

// Markdown 渲染：marked 负责解析、DOMPurify 负责净化。
// 源文件来自工作区，按不可信内容处理，避免把脚本直接插进渲染层。
export function MarkdownPreview({ source, className }: Props): JSX.Element {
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
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
