import { useEffect, useRef } from 'react'
import type { FilePreviewResult } from '../../../shared/file-preview'
import type { FileView } from '../lib/dev-workbench-ui'
import { baseName, fileSizeLabel, relativeLabel } from '../lib/dev-workbench-ui'
import { HexPreview } from './HexPreview'
import { LargeTextPreview } from './LargeTextPreview'
import { MarkdownPreview } from './MarkdownPreview'

interface FilePreviewProps {  path: string | null
  preview: FilePreviewResult | null
  root: string | null
  loading: boolean
  error: string | null
  editing: boolean
  draft: string
  saving: boolean
  saveError: string | null
  dirty: boolean
  view: FileView
  code: { html: string; lines: number } | null
  /** 从搜索命中打开时的目标行号，代码视图滚到这一行。 */
  focusLine?: number | null
  onViewChange: (view: FileView) => void
  onEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  onDraftChange: (value: string) => void
  onReload: () => void
  onExternal: () => void
}

// 文件头的编码标签：把预览结果里的编码值翻译成编辑器里常见的写法。
function encodingLabel(encoding: FilePreviewResult['encoding']): string {
  switch (encoding) {
    case 'utf8-bom':
      return 'UTF-8 BOM'
    case 'utf16le':
      return 'UTF-16LE'
    case 'utf16be':
      return 'UTF-16BE'
    case 'gbk':
      return 'GBK'
    case 'binary':
      return 'BIN'
    default:
      return 'UTF-8'
  }
}

// 只负责文件预览的展示与编辑输入；读取、保存、脏状态确认仍由面板调度。
export function FilePreview({
  path,
  preview,
  root,
  loading,
  error,
  editing,
  draft,
  saving,
  saveError,
  dirty,
  view,
  code,
  focusLine,
  onViewChange,
  onEdit,
  onCancelEdit,
  onSave,
  onDraftChange,
  onReload,
  onExternal,
}: FilePreviewProps): JSX.Element {
  const canText = preview?.kind === 'text'
  const canImage = preview?.kind === 'image'
  const canHex = Boolean(preview)
  const activeView: FileView =
    view === 'image' && !canImage ? 'hex' : view === 'text' && !canText ? 'hex' : view
  // Markdown 单独走渲染视图；编辑时左边原文、右边实时预览。
  const isMarkdown = Boolean(preview && /\.(md|markdown)$/i.test(preview.path))
  const bodyRef = useRef<HTMLDivElement | null>(null)

  // 从搜索命中打开时滚到目标行：优先用行号槽里该行的实际位置，避免行高误差。
  // 等一帧再滚，确保新文件的代码行已经渲染出来（否则会按旧文件高度被裁剪）。
  useEffect(() => {
    const el = bodyRef.current
    // 读取中代码还没渲染，等 loading 结束再滚；同一文件多次命中时行数不变，必须靠 loading 触发重跑。
    if (!el || loading || focusLine == null || activeView !== 'text') return
    let raf2 = 0
    const apply = () => {
      const lineEl = el.querySelector<HTMLElement>(`.dev-code-gutter span:nth-child(${focusLine})`)
      el.scrollTop = lineEl
        ? Math.max(0, lineEl.offsetTop - 60)
        : Math.max(0, (focusLine - 1) * 22.4 - 30)
    }
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(apply)
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [focusLine, activeView, path, preview?.version, code?.lines, loading])

  return (
    <div className="dev-file-preview">
      <div className="dev-file-head">
        <span className="dev-file-name">
          {preview?.name ?? (path ? baseName(path) : '文件预览')}
        </span>
        <span className="dev-file-path">{path ? relativeLabel(path, root) : ''}</span>
        {focusLine != null && preview?.kind === 'text' ? (
          <span className="dev-file-line">第 {focusLine} 行</span>
        ) : null}
        {preview?.kind === 'text' ? (
          <span className="dev-file-meta">
            <span className="dev-file-tag">{preview.lineEnding === 'crlf' ? 'CRLF' : 'LF'}</span>
            <span className="dev-file-tag">{encodingLabel(preview.encoding)}</span>
          </span>
        ) : null}
        {preview ? <span className="dev-muted">{fileSizeLabel(preview.size)}</span> : null}
        {dirty ? <span className="dev-file-dirty">未保存</span> : null}
        <span className="dev-spacer" />
        {preview && !editing ? (
          <span className="dev-file-views">
            {canText ? (
              <button
                type="button"
                className={activeView === 'text' ? 'is-active' : ''}
                onClick={() => onViewChange('text')}
              >
                文本
              </button>
            ) : null}
            {canHex ? (
              <button
                type="button"
                className={activeView === 'hex' ? 'is-active' : ''}
                onClick={() => onViewChange('hex')}
              >
                十六进制
              </button>
            ) : null}
            {canImage ? (
              <button
                type="button"
                className={activeView === 'image' ? 'is-active' : ''}
                onClick={() => onViewChange('image')}
              >
                图片
              </button>
            ) : null}
          </span>
        ) : null}
        {preview?.kind === 'text' && preview.editable && activeView === 'text' ? (
          editing ? (
            <>
              <button type="button" onClick={onSave} disabled={saving || !dirty}>
                {saving ? '保存中…' : '保存'}
              </button>
              <button type="button" onClick={onCancelEdit} disabled={saving}>
                退出编辑
              </button>
            </>
          ) : (
            <button type="button" onClick={onEdit}>
              编辑
            </button>
          )
        ) : null}
        <button type="button" onClick={onExternal} disabled={!path}>
          用默认程序打开
        </button>
        {saveError ? (
          <span className="dev-file-save-error" role="alert">
            {saveError}
          </span>
        ) : null}
      </div>
      <div className="dev-file-body" ref={bodyRef}>
        {loading ? (
          <div className="dev-file-empty">
            <span className="spinner" />
            <span>读取文件…</span>
          </div>
        ) : error ? (
          <div className="dev-file-empty">
            <span>{error}</span>
            <button type="button" onClick={onReload}>
              重试
            </button>
          </div>
        ) : !preview ? null : activeView === 'hex' ? (
          <HexPreview key={preview.version ?? preview.path} root={root} path={preview.path} />
        ) : activeView === 'image' && preview.kind === 'image' ? (
          <div className="dev-file-image">
            <img src={preview.dataUrl} alt={preview.name} draggable={false} />
          </div>
        ) : activeView === 'text' && preview.kind === 'text' && editing ? (
          <div className={`dev-file-editor${isMarkdown ? ' is-markdown' : ''}`}>
            <textarea
              value={draft}
              onChange={(event) => onDraftChange(event.target.value)}
              readOnly={saving}
              spellCheck={false}
              autoFocus
              wrap="off"
              aria-label={`编辑 ${preview.name}`}
            />
            {isMarkdown ? (
              <div className="dev-markdown-pane">
                <MarkdownPreview source={draft} />
              </div>
            ) : null}
          </div>
        ) : activeView === 'text' && preview.kind === 'text' && preview.large ? (
          <LargeTextPreview
            key={preview.version ?? preview.path}
            root={root}
            path={preview.path}
            total={preview.large.lineCount}
            encoding={preview.encoding ?? 'utf8'}
          />
        ) : activeView === 'text' && preview.kind === 'text' && isMarkdown ? (
          <div className="dev-markdown-pane">
            <MarkdownPreview key={preview.version ?? preview.path} source={preview.text ?? ''} />
          </div>
        ) : activeView === 'text' && preview.kind === 'text' && code ? (
          <div className="dev-file-code">
            {focusLine != null && focusLine >= 1 && focusLine <= code.lines ? (
              <div
                className="dev-code-current"
                style={{ top: 10 + (focusLine - 1) * 22.4 }}
                aria-hidden="true"
              />
            ) : null}
            <div className="dev-code-gutter" aria-hidden="true">
              {Array.from({ length: code.lines }, (_, index) => (
                <span key={index}>{index + 1}</span>
              ))}
            </div>
            <pre className="dev-code-highlight">
              <code
                // highlight.js 会先转义源码，再生成受控的 span 标记。
                dangerouslySetInnerHTML={{ __html: code.html }}
              />
            </pre>
          </div>
        ) : activeView === 'text' && preview.kind === 'text' ? (
          <pre className="dev-file-plain">{preview.text ?? ''}</pre>
        ) : (
          <div className="dev-file-empty">
            <span>{preview.reason ?? '没有可用的展示方式'}</span>
            <button type="button" onClick={onExternal}>
              用默认程序打开
            </button>
          </div>
        )}
        {!editing && preview?.kind === 'text' && !preview.large && (preview.text?.split('\n').length ?? 0) > 4000 ? (
          <div className="dev-file-note">文件较长，仅显示前 4000 行。</div>
        ) : null}
      </div>
    </div>
  )
}