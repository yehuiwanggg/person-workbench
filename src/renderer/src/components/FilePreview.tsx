import type { FilePreviewResult } from '../../../shared/file-preview'
import type { FileView } from '../lib/dev-workbench-ui'
import { baseName, fileSizeLabel, relativeLabel } from '../lib/dev-workbench-ui'
import { HexPreview } from './HexPreview'
import { LargeTextPreview } from './LargeTextPreview'

interface FilePreviewProps {
  path: string | null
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
  onViewChange: (view: FileView) => void
  onEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  onDraftChange: (value: string) => void
  onReload: () => void
  onExternal: () => void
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

  return (
    <div className="dev-file-preview">
      <div className="dev-file-head">
        <span className="dev-file-name">
          {preview?.name ?? (path ? baseName(path) : '文件预览')}
        </span>
        <span className="dev-file-path">{path ? relativeLabel(path, root) : ''}</span>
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
      <div className="dev-file-body">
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
          <div className="dev-file-editor">
            <textarea
              value={draft}
              onChange={(event) => onDraftChange(event.target.value)}
              readOnly={saving}
              spellCheck={false}
              autoFocus
              wrap="off"
              aria-label={`编辑 ${preview.name}`}
            />
          </div>
        ) : activeView === 'text' && preview.kind === 'text' && preview.large ? (
          <LargeTextPreview
            key={preview.version ?? preview.path}
            root={root}
            path={preview.path}
            total={preview.large.lineCount}
            encoding={preview.encoding ?? 'utf8'}
          />
        ) : activeView === 'text' && preview.kind === 'text' && code ? (
          <div className="dev-file-code">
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