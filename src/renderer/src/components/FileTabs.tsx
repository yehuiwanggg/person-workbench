import type { MouseEvent } from 'react'
import type { FileTab } from '../lib/dev-workbench-ui'
import { baseName, samePath } from '../lib/dev-workbench-ui'

interface FileTabsProps {
  tabs: FileTab[]
  activePath: string | null
  previewTab: 'app' | 'file'
  onShowApp: () => void
  onSelect: (path: string) => void
  onClose: (path: string) => void
  onContextMenu: (event: MouseEvent, path: string) => void
}

// 文件 tab 只负责显示与转发动作；打开、关闭、脏状态确认仍由面板统一处理。
export function FileTabs({
  tabs,
  activePath,
  previewTab,
  onShowApp,
  onSelect,
  onClose,
  onContextMenu,
}: FileTabsProps): JSX.Element {
  return (
    <div className="dev-open-tabs">
      <button
        type="button"
        className={previewTab === 'app' ? 'is-active' : ''}
        onClick={onShowApp}
      >
        应用预览
      </button>
      {tabs.map((tab) => {
        const dirty =
          tab.editing &&
          tab.preview?.kind === 'text' &&
          tab.draft !== (tab.preview.text ?? '')
        const active = previewTab === 'file' && samePath(tab.path, activePath)
        return (
          <div
            key={tab.path}
            className={`dev-open-file-tab${active ? ' is-active' : ''}`}
            onContextMenu={(event) => onContextMenu(event, tab.path)}
          >
            <button
              type="button"
              className="dev-open-file-name"
              title={tab.path}
              onClick={() => onSelect(tab.path)}
            >
              {tab.preview?.name ?? baseName(tab.path)}
              {dirty ? (
                <span className="dev-file-dirty" title="有未保存的修改">
                  {' '}
                  ●
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className="dev-open-file-close"
              title="关闭文件预览"
              onClick={() => onClose(tab.path)}
            >
              ×
            </button>
          </div>
        )
      })}
    </div>
  )
}