import { memo, useCallback, useMemo } from 'react'
import hljs from 'highlight.js/lib/common'
import type { FilePreviewResult } from '../../../../../shared/file-preview'
import { syntaxLanguageFor } from '../../../../../shared/file-preview'
import type { FileTab, FileView } from '../dev-workbench-ui'
import { escapeCodeHtml } from '../dev-workbench-ui'
import { FilePreview } from './FilePreview'

interface Props {
  tab: FileTab
  root: string | null
  active: boolean
  focusLine: number | null
  onViewChange: (path: string, view: FileView) => void
  onEdit: () => void
  onCancelEdit: () => void
  onSave: () => void
  onDraftChange: (path: string, value: string) => void
  onReload: (path: string) => void
  onExternal: (path: string) => void
}

function highlightFile(preview: FilePreviewResult | null): { html: string; lines: number } | null {
  // 大文件只走虚拟列表，不能把全文交给 highlight.js。
  if (preview?.kind !== 'text' || preview.large) return null
  const source = (preview.text ?? '').split('\n').slice(0, 4000).join('\n')
  const language = syntaxLanguageFor(preview.name)
  let html: string
  try {
    html = language
      ? hljs.highlight(source, { language, ignoreIllegals: true }).value
      : escapeCodeHtml(source)
  } catch {
    html = escapeCodeHtml(source)
  }
  return { html, lines: source.split('\n').length }
}

/**
 * 单个文件页签的预览。所有已打开页签保持挂载、用 CSS 隐藏非当前页，
 * 切页签只切可见性：不重新解析 Excel/PDF/Word，不重新高亮代码，也不闪加载态。
 */
export const FileTabPane = memo(function FileTabPane({
  tab,
  root,
  active,
  focusLine,
  onViewChange,
  onEdit,
  onCancelEdit,
  onSave,
  onDraftChange,
  onReload,
  onExternal,
}: Props): JSX.Element {
  const code = useMemo(() => highlightFile(tab.preview), [tab.preview])
  const dirty = Boolean(
    tab.editing && tab.preview?.kind === 'text' && tab.draft !== (tab.preview.text ?? ''),
  )
  const handleViewChange = useCallback(
    (view: FileView) => onViewChange(tab.path, view),
    [onViewChange, tab.path],
  )
  const handleDraftChange = useCallback(
    (value: string) => onDraftChange(tab.path, value),
    [onDraftChange, tab.path],
  )
  const handleReload = useCallback(() => onReload(tab.path), [onReload, tab.path])
  const handleExternal = useCallback(() => onExternal(tab.path), [onExternal, tab.path])

  return (
    <div
      className={`dev-file-pane${active ? ' is-active' : ''}${active ? '' : ' is-hidden'}`}
      aria-hidden={!active}
    >
      <FilePreview
        path={tab.path}
        preview={tab.preview}
        root={root}
        loading={tab.loading}
        error={tab.error}
        editing={tab.editing}
        draft={tab.draft}
        saving={tab.saving}
        saveError={tab.saveError}
        dirty={dirty}
        view={tab.view}
        code={code}
        focusLine={active ? focusLine : null}
        onViewChange={handleViewChange}
        onEdit={onEdit}
        onCancelEdit={onCancelEdit}
        onSave={onSave}
        onDraftChange={handleDraftChange}
        onReload={handleReload}
        onExternal={handleExternal}
      />
    </div>
  )
})
