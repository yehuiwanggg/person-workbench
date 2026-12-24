import type { FilePreviewResult } from '../../../../../shared/file-preview'
import type { FileView } from './file-view'

export interface PreviewViewOption {
  view: FileView
  label: string
}

/** 第一次拿到预览结果（或换文件）时默认落到的视图。 */
export function defaultViewFor(preview: FilePreviewResult): FileView {
  switch (preview.kind) {
    case 'image':
      return 'image'
    case 'pdf':
      return 'pdf'
    case 'video':
    case 'audio':
      return 'media'
    case 'csv':
      return 'table'
    case 'docx':
      return 'docx'
    case 'xlsx':
      return 'xlsx'
    case 'binary':
      return 'hex'
    case 'text':
    default:
      if (preview.htmlUrl) return 'html'
      if (preview.structured) return 'tree'
      return 'text'
  }
}

/** 当前视图对这份预览是否可用；切换文件后不可用的旧视图会回退到默认视图。 */
export function viewAvailable(view: FileView, preview: FilePreviewResult | null): boolean {
  if (!preview) return false
  switch (view) {
    case 'text':
      return preview.kind === 'text' || preview.kind === 'csv'
    case 'tree':
      return preview.kind === 'text' && Boolean(preview.structured)
    case 'html':
      return preview.kind === 'text' && Boolean(preview.htmlUrl)
    case 'table':
      return preview.kind === 'csv'
    case 'docx':
      return preview.kind === 'docx'
    case 'xlsx':
      return preview.kind === 'xlsx'
    case 'image':
      return preview.kind === 'image'
    case 'pdf':
      return preview.kind === 'pdf'
    case 'media':
      return preview.kind === 'video' || preview.kind === 'audio'
    case 'hex':
      return true
    default:
      return false
  }
}

/** 当前保存的视图对新预览不可用时，回退到该类型的默认视图。 */
export function resolveView(view: FileView, preview: FilePreviewResult | null): FileView {
  if (!preview) return view
  return viewAvailable(view, preview) ? view : defaultViewFor(preview)
}

/** 工具栏里按顺序展示的视图按钮；十六进制对任何内容都可看，作为兜底放最后。 */
export function previewViewOptions(preview: FilePreviewResult): PreviewViewOption[] {
  switch (preview.kind) {
    case 'csv':
      return [
        { view: 'table', label: '表格' },
        { view: 'text', label: '文本' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'image':
      return [
        { view: 'image', label: '图片' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'pdf':
      return [
        { view: 'pdf', label: 'PDF' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'video':
      return [
        { view: 'media', label: '视频' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'audio':
      return [
        { view: 'media', label: '音频' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'docx':
      return [
        { view: 'docx', label: '文档' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'xlsx':
      return [
        { view: 'xlsx', label: '表格' },
        { view: 'hex', label: '十六进制' },
      ]
    case 'binary':
      return [{ view: 'hex', label: '十六进制' }]
    case 'text':
    default:
      if (preview.htmlUrl) {
        return [
          { view: 'html', label: '页面' },
          { view: 'text', label: '源码' },
          { view: 'hex', label: '十六进制' },
        ]
      }
      if (preview.structured) {
        return [
          { view: 'tree', label: '树形' },
          { view: 'text', label: '文本' },
          { view: 'hex', label: '十六进制' },
        ]
      }
      return [
        { view: 'text', label: '文本' },
        { view: 'hex', label: '十六进制' },
      ]
  }
}
