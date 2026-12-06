import { createPortal } from 'react-dom'
import type { FileMenuState, FileTab, TabMenuState } from '../dev-workbench-ui'
import { samePath } from '../dev-workbench-ui'

export interface FileMenuActions {
  createFile: () => void
  createFolder: () => void
  openExternal: (path: string) => void
  rename: () => void
  trash: () => void
  reveal: (path: string) => void
  copyPath: (path: string) => void
  refresh: () => void
}

interface TabMenuProps {
  menu: TabMenuState
  tabs: FileTab[]
  onClose: (paths: string[]) => void
  onDismiss: () => void
}

export function FileTabMenu({ menu, tabs, onClose, onDismiss }: TabMenuProps) {
  const index = tabs.findIndex((tab) => samePath(tab.path, menu.path))
  return createPortal(
    <div className="file-menu-backdrop" onMouseDown={onDismiss}>
      <div
        className="file-menu"
        style={{ left: menu.x, top: menu.y }}
        role="menu"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={onDismiss}
      >
        <button type="button" role="menuitem" onClick={() => onClose([menu.path])}>
          关闭
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => onClose(tabs.filter((tab) => !samePath(tab.path, menu.path)).map((tab) => tab.path))}
        >
          关闭其他
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => onClose(index < 0 ? [] : tabs.slice(index + 1).map((tab) => tab.path))}
        >
          关闭右侧
        </button>
        <div className="file-menu-sep" />
        <button type="button" role="menuitem" onClick={() => onClose(tabs.map((tab) => tab.path))}>
          全部关闭
        </button>
      </div>
    </div>,
    document.body,
  )
}

interface FileContextMenuProps {
  menu: FileMenuState
  root: string | null
  actions: FileMenuActions
  onDismiss: () => void
}

export function FileContextMenu({ menu, root, actions, onDismiss }: FileContextMenuProps) {
  const target = menu.target

  return createPortal(
    <div className="file-menu-backdrop" onMouseDown={onDismiss}>
      <div
        className="file-menu"
        style={{ left: menu.x, top: menu.y }}
        role="menu"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={onDismiss}
      >
        <button type="button" role="menuitem" onClick={actions.createFile}>
          新建文件
        </button>
        <button type="button" role="menuitem" onClick={actions.createFolder}>
          新建文件夹
        </button>
        {target ? (
          <>
            {!target.dir ? (
              <button type="button" role="menuitem" onClick={() => actions.openExternal(target.path)}>
                用默认程序打开
              </button>
            ) : null}
            <button type="button" role="menuitem" onClick={actions.rename}>
              重命名
            </button>
            <button type="button" role="menuitem" className="is-danger" onClick={actions.trash}>
              删除
            </button>
          </>
        ) : null}
        <div className="file-menu-sep" />
        <button type="button" role="menuitem" onClick={() => actions.reveal(target?.path ?? root ?? '')}>
          在资源管理器显示
        </button>
        <button type="button" role="menuitem" onClick={() => actions.copyPath(target?.path ?? root ?? '')}>
          复制路径
        </button>
        <div className="file-menu-sep" />
        <button type="button" role="menuitem" onClick={actions.refresh}>
          刷新
        </button>
      </div>
    </div>,
    document.body,
  )
}