import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import dos from 'highlight.js/lib/languages/dos'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import groovy from 'highlight.js/lib/languages/groovy'
import powershell from 'highlight.js/lib/languages/powershell'
import { Marked, type Tokens } from 'marked'

// 和代码预览保持一致：补齐常用但不在 common 里的语言。
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('dos', dos)
hljs.registerLanguage('dockerfile', dockerfile)
hljs.registerLanguage('groovy', groovy)

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  )
}

const markdown = new Marked({ gfm: true, breaks: false })
markdown.use({
  renderer: {
    code({ text, lang }: Tokens.Code): string {
      const language = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''
      // mermaid 代码块先按纯文本占位，渲染后再由 mermaid 替换成 SVG。
      if (language === 'mermaid') return `<pre class="mermaid">${escapeHtml(text)}</pre>\n`
      if (language && hljs.getLanguage(language)) {
        try {
          const highlighted = hljs.highlight(text, { language, ignoreIllegals: true }).value
          return `<pre class="dev-md-pre"><code class="hljs language-${escapeHtml(language)}">${highlighted}</code></pre>\n`
        } catch {
          // 高亮失败回退转义后的纯文本。
        }
      }
      return `<pre class="dev-md-pre"><code class="hljs">${escapeHtml(text)}</code></pre>\n`
    },
  },
})

let mermaidSeq = 0

interface Props {
  source: string
  className?: string
}

// Markdown 渲染：marked 解析、highlight.js 代码高亮、DOMPurify 净化；
// mermaid 图表按需懒加载，只有文档里出现 ```mermaid 才会下载 mermaid 包。
export function MarkdownPreview({ source, className }: Props): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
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
      const parsed = markdown.parse(source, { async: false }) as string
      return DOMPurify.sanitize(parsed)
    } catch {
      // 解析失败时退回纯文本，保证文件内容仍可读。
      return `<pre>${escapeHtml(source)}</pre>`
    }
  }, [source])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('pre.mermaid'))
    if (nodes.length === 0) return
    let cancelled = false
    void (async () => {
      try {
        const mermaid = (await import('mermaid')).default
        if (cancelled) return
        mermaid.initialize({ startOnLoad: false, theme: 'neutral', securityLevel: 'strict' })
        for (const node of nodes) {
          const code = node.textContent ?? ''
          try {
            mermaidSeq += 1
            const { svg } = await mermaid.render(`dev-mermaid-${mermaidSeq}`, code)
            if (cancelled) return
            node.innerHTML = svg
            node.classList.add('is-rendered')
          } catch {
            if (!cancelled) node.classList.add('is-error')
          }
        }
      } catch {
        // mermaid 包加载失败时保留源码文本，不影响正文阅读。
      }
    })()
    return () => {
      cancelled = true
    }
  }, [source, html])

  return (
    <div
      ref={containerRef}
      className={`dev-markdown${className ? ` ${className}` : ''}`}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
