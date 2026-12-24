import type { FilePreviewResult } from '../../../../../shared/file-preview'
import type { FileView } from '../dev-workbench-ui'
import { baseName, fileSizeLabel, relativeLabel } from '../dev-workbench-ui'
import { PreviewBody } from './PreviewBody'
import { previewViewOptions, resolveView } from './preview-views'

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

// 文件预览外壳：文件头、视图切换、编辑/保存入口；正文按视图交给 PreviewBody。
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
  const activeView = resolveView(view, preview)
  const viewOptions = preview ? previewViewOptions(preview) : []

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
        {preview?.kind === 'text' || preview?.kind === 'csv' ? (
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
            {viewOptions.map((option) => (
              <button
                key={option.view}
                type="button"
                className={activeView === option.view ? 'is-active' : ''}
                onClick={() => onViewChange(option.view)}
              >
                {option.label}
              </button>
            ))}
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
      <PreviewBody
        path={path}
        preview={preview}
        root={root}
        loading={loading}
        error={error}
        editing={editing}
        draft={draft}
        saving={saving}
        view={view}
        code={code}
        focusLine={focusLine}
        onDraftChange={onDraftChange}
        onReload={onReload}
        onExternal={onExternal}
      />
    </div>
  )
}
