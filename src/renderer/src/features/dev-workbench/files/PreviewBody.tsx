import { lazy, Suspense, useEffect, useRef } from 'react'
import type { FilePreviewResult } from '../../../../../shared/file-preview'
import type { FileView } from './file-view'
import { CsvPreview } from './CsvPreview'
import { HexPreview } from './HexPreview'
import { HtmlPreview } from './HtmlPreview'
import { ImageViewer } from './ImageViewer'
import { LargeTextPreview } from './LargeTextPreview'
import { MarkdownPreview } from './MarkdownPreview'
import { MediaPreview } from './MediaPreview'
import { resolveView } from './preview-views'

// 体积大的解析器/渲染器全部按需加载，打开普通文本时不下载 PDF/Word/Excel/JSON 树代码。
const PdfPreview = lazy(() => import('./PdfPreview'))
const DocxPreview = lazy(() => import('./DocxPreview'))
const XlsxPreview = lazy(() => import('./XlsxPreview'))
const JsonTreePreview = lazy(() => import('./JsonTreePreview'))

function LoadingPreview({ label }: { label: string }): JSX.Element {
  return (
    <div className="dev-file-empty">
      <span className="spinner" />
      <span>{label}</span>
    </div>
  )
}

function MissingSource({ reason, onExternal }: { reason?: string; onExternal: () => void }): JSX.Element {
  return (
    <div className="dev-file-empty">
      <span>{reason ?? '没有可用的预览地址'}</span>
      <button type="button" onClick={onExternal}>用默认程序打开</button>
    </div>
  )
}

interface Props {
  path: string | null
  preview: FilePreviewResult | null
  root: string | null
  loading: boolean
  error: string | null
  editing: boolean
  draft: string
  saving: boolean
  view: FileView
  code: { html: string; lines: number } | null
  focusLine?: number | null
  onDraftChange: (value: string) => void
  onReload: () => void
  onExternal: () => void
}

// 预览正文：按当前视图分发给各类查看器；文件头、编辑按钮和保存调度留在 FilePreview。
export function PreviewBody({
  path,
  preview,
  root,
  loading,
  error,
  editing,
  draft,
  saving,
  view,
  code,
  focusLine,
  onDraftChange,
  onReload,
  onExternal,
}: Props): JSX.Element {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const activeView = resolveView(view, preview)
  const canText = preview?.kind === 'text' || preview?.kind === 'csv'
  const isMarkdown = Boolean(preview && preview.kind === 'text' && /\.(md|markdown)$/i.test(preview.path))
  const versionKey = preview?.version ?? preview?.path ?? ''

  // 从搜索命中打开时滚到目标行：优先用行号槽里该行的实际位置，避免行高误差。
  // 等一帧再滚，确保新文件的代码行已经渲染出来（否则会按旧文件高度被裁剪）。
  useEffect(() => {
    const el = bodyRef.current
    // 读取中代码还没渲染，等 loading 结束再滚；同一文件多次命中时行数不变，必须靠 loading 触发重跑。
    if (!el || loading || focusLine == null || activeView !== 'text') return
    let raf2 = 0
    const apply = (): void => {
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
    <div className="dev-file-body" ref={bodyRef}>
      {loading ? (
        <LoadingPreview label="读取文件…" />
      ) : error ? (
        <div className="dev-file-empty">
          <span>{error}</span>
          <button type="button" onClick={onReload}>重试</button>
        </div>
      ) : !preview ? null : activeView === 'hex' ? (
        <HexPreview key={versionKey} root={root} path={preview.path} />
      ) : activeView === 'image' && preview.kind === 'image' ? (
        <ImageViewer key={versionKey} preview={preview} onExternal={onExternal} />
      ) : activeView === 'pdf' && preview.kind === 'pdf' ? (
        preview.url ? (
          <Suspense fallback={<LoadingPreview label="正在加载 PDF 查看器…" />}>
            <PdfPreview key={versionKey} url={preview.url} name={preview.name} onExternal={onExternal} />
          </Suspense>
        ) : (
          <MissingSource reason={preview.reason} onExternal={onExternal} />
        )
      ) : activeView === 'media' && (preview.kind === 'video' || preview.kind === 'audio') ? (
        <MediaPreview key={versionKey} preview={preview} onExternal={onExternal} />
      ) : activeView === 'table' && preview.kind === 'csv' ? (
        <CsvPreview key={versionKey} text={preview.text ?? ''} name={preview.name} />
      ) : activeView === 'tree' && preview.kind === 'text' && preview.structured ? (
        <Suspense fallback={<LoadingPreview label="正在解析结构化数据…" />}>
          <JsonTreePreview key={versionKey} text={preview.text ?? ''} structured={preview.structured} />
        </Suspense>
      ) : activeView === 'html' && preview.kind === 'text' && preview.htmlUrl ? (
        <HtmlPreview key={versionKey} url={preview.htmlUrl} name={preview.name} onExternal={onExternal} />
      ) : activeView === 'docx' && preview.kind === 'docx' ? (
        preview.url ? (
          <Suspense fallback={<LoadingPreview label="正在加载 Word 查看器…" />}>
            <DocxPreview key={versionKey} url={preview.url} name={preview.name} onExternal={onExternal} />
          </Suspense>
        ) : (
          <MissingSource reason={preview.reason} onExternal={onExternal} />
        )
      ) : activeView === 'xlsx' && preview.kind === 'xlsx' ? (
        preview.url ? (
          <Suspense fallback={<LoadingPreview label="正在加载 Excel 查看器…" />}>
            <XlsxPreview key={versionKey} url={preview.url} name={preview.name} onExternal={onExternal} />
          </Suspense>
        ) : (
          <MissingSource reason={preview.reason} onExternal={onExternal} />
        )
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
          key={versionKey}
          root={root}
          path={preview.path}
          total={preview.large.lineCount}
          encoding={preview.encoding ?? 'utf8'}
        />
      ) : activeView === 'text' && preview.kind === 'text' && isMarkdown ? (
        <div className="dev-markdown-pane">
          <MarkdownPreview key={versionKey} source={preview.text ?? ''} />
        </div>
      ) : activeView === 'text' && preview.kind === 'text' && code ? (
        <div className="dev-file-code">
          {focusLine != null && focusLine >= 1 && focusLine <= code.lines ? (
            <div className="dev-code-current" style={{ top: 10 + (focusLine - 1) * 22.4 }} aria-hidden="true" />
          ) : null}
          <div className="dev-code-gutter" aria-hidden="true">
            {Array.from({ length: code.lines }, (_, index) => (
              <span key={index}>{index + 1}</span>
            ))}
          </div>
          <pre className="dev-code-highlight">
            <code dangerouslySetInnerHTML={{ __html: code.html }} />
          </pre>
        </div>
      ) : activeView === 'text' && canText ? (
        <pre className="dev-file-plain">{preview.text ?? ''}</pre>
      ) : (
        <div className="dev-file-empty">
          <span>{preview.reason ?? '没有可用的展示方式'}</span>
          <button type="button" onClick={onExternal}>用默认程序打开</button>
        </div>
      )}
      {!editing && preview?.kind === 'text' && !preview.large && (preview.text?.split('\n').length ?? 0) > 4000 ? (
        <div className="dev-file-note">文件较长，仅显示前 4000 行。</div>
      ) : null}
    </div>
  )
}
