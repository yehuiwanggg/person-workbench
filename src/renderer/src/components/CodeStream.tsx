import { useEffect, useMemo, useRef, useState } from 'react'
import hljs from 'highlight.js/lib/common'
import type { CodeFlowItem, CodeFlowRow } from '../../../shared/dev-workbench'
import { escapeCodeHtml } from '../lib/dev-workbench-ui'

/**
 * 单行高亮：整段高亮再按行切开一定会把 span 截断，所以逐行做。
 * 某些语言没注册（scss/ini/toml 等）会抛错，退回纯文本而不是让整个面板白屏。
 */
function highlightRow(row: CodeFlowRow, language: string): string {
  if (row.t === 'ctx' || !row.text.trim()) return escapeCodeHtml(row.text)
  try {
    return hljs.highlight(row.text, { language, ignoreIllegals: true }).value
  } catch {
    return escapeCodeHtml(row.text)
  }
}

const TOOL_LABEL: Record<string, string> = {
  write: '写入',
  edit: '修改',
  apply_patch: '补丁',
  str_replace_editor: '修改',
}

const STATUS_LABEL: Record<CodeFlowItem['status'], string> = {
  writing: '写入中',
  done: '已落盘',
  failed: '失败',
}

function CodeLine({ row, language }: { row: CodeFlowRow; language: string }) {
  const html = useMemo(() => highlightRow(row, language), [row, language])
  return (
    <div className={`cs-line is-${row.t}`}>
      <span className="cs-sign">{row.t === 'add' ? '+' : row.t === 'del' ? '-' : ' '}</span>
      <code dangerouslySetInnerHTML={{ __html: html || '&nbsp;' }} />
    </div>
  )
}

function EditCard({ item, latest, defaultOpen }: { item: CodeFlowItem; latest: boolean; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  // 写入中会自动追加行：跟到底部，用户才看得到「还在加」。
  useEffect(() => {
    if (!open || item.status !== 'writing') return
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [open, item.status, item.rows.length])

  const added = item.added > 0 ? `+${item.added}` : ''
  const deleted = item.deleted > 0 ? `-${item.deleted}` : ''

  return (
    <article className={`cs-card is-${item.status}${latest ? ' is-latest' : ''}`}>
      <button type="button" className="cs-head" onClick={() => setOpen((value) => !value)} title={item.path}>
        <span className={`cs-dot is-${item.status}`} />
        <span className="cs-name">{item.name}</span>
        <span className="cs-tool">{TOOL_LABEL[item.tool] || item.tool}</span>
        <span className="cs-counts">
          {added && <b className="cs-add">{added}</b>}
          {deleted && <b className="cs-del">{deleted}</b>}
        </span>
        <span className="cs-status">{STATUS_LABEL[item.status]}</span>
      </button>
      <div className="cs-dir">{item.display}</div>
      {open && (
        <div className="cs-body" ref={bodyRef}>
          {item.masked ? (
            <div className="cs-empty">内容不展示（敏感文件）</div>
          ) : item.rows.length === 0 ? (
            <div className="cs-empty">没有行级变化</div>
          ) : (
            item.rows.map((row, index) => <CodeLine key={`${item.id}:${index}`} row={row} language={item.language} />)
          )}
          {item.truncated && <div className="cs-more">只显示前 {item.rows.length} 行</div>}
          {item.status === 'writing' && (
            <div className="cs-caret" aria-hidden="true">
              <span />
            </div>
          )}
          {item.status === 'failed' && item.error && <div className="cs-error">{item.error}</div>}
        </div>
      )}
    </article>
  )
}

/**
 * 代码编辑流面板：AI 一动文件就浮在预览右下角，显示文件名、增删行数和具体改动。
 * 只展示最近若干次编辑；点标题收起单张，右上角可以整块收起或清空。
 */
export function CodeStream({
  items,
  onDismiss,
  onClear,
}: {
  items: CodeFlowItem[]
  onDismiss: () => void
  onClear: () => void
}) {
  const listRef = useRef<HTMLDivElement | null>(null)

  // 列表本身跟着最新编辑走：新卡插在顶部，滚动条回到顶部才不会看到旧的。
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = 0
  }, [items.length])

  const reversed = useMemo(() => [...items].reverse(), [items])
  if (!reversed.length) return null

  return (
    <section className="cs-panel" aria-label="代码编辑流">
      <header className="cs-bar">
        <span className="cs-live">
          <i />
          编辑流
        </span>
        <span className="cs-hint">{items.length} 次</span>
        <button type="button" className="cs-act" onClick={onClear} title="清空">
          清空
        </button>
        <button type="button" className="cs-act" onClick={onDismiss} title="收起">
          ×
        </button>
      </header>
      <div className="cs-list" ref={listRef}>
        {reversed.map((item, index) => (
          <EditCard key={item.id} item={item} latest={index === 0} defaultOpen={index === 0} />
        ))}
      </div>
    </section>
  )
}