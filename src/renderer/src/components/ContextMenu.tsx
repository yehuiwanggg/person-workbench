import { createPortal } from 'react-dom'
import type { FileMenuState, FileTab, TabMenuState } from '../lib/dev-workbench-ui'
import { samePath } from '../lib/dev-workbench-ui'

export interface MenuProject {
  path: string
  name?: string | null
  devCommand?: string | null
  buildCommand?: string | null
  miniprogram?: boolean | null
  runnable?: boolean | null
}

export interface FileMenuActions {
  createFile: () => void
  createFolder: () => void
  launch: (path: string) => void
  stop: (path: string) => void
  build: (path: string) => void
  config: (path: string) => void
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
  projectFor: (path: string) => MenuProject | null | undefined
  statusFor: (path: string) => string | null
  actions: FileMenuActions
  onDismiss: () => void
}

export function FileContextMenu({ menu, root, projectFor, statusFor, actions, onDismiss }: FileContextMenuProps) {
  const target = menu.target
  const item = target?.dir
    ? projectFor(target.path) ?? { path: target.path, name: target.name, devCommand: '', runnable: false }
    : null
  const status = item ? statusFor(item.path) ?? 'stopped' : 'stopped'
  const live = status === 'running' || status === 'starting' || status === 'installing'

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
            {item ? (
              <>
                {item.miniprogram ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!item.buildCommand}
                      title={item.buildCommand || '先在配置里填写构建命令'}
                      onClick={() => actions.build(item.path)}
                    >
                      构建小程序
                    </button>
                    <button type="button" role="menuitem" onClick={() => actions.config(item.path)}>
                      配置构建命令…
                    </button>
                  </>
                ) : (
                  <>
                    {item.runnable ? (
                      <button type="button" role="menuitem" onClick={() => actions.launch(item.path)}>
                        启动
                      </button>
                    ) : null}
                    {live ? (
                      <button type="button" role="menuitem" onClick={() => actions.stop(item.path)}>
                        停止
                      </button>
                    ) : null}
                    <button type="button" role="menuitem" onClick={() => actions.config(item.path)}>
                      配置启动命令…
                    </button>
                  </>
                )}
                <div className="file-menu-sep" />
              </>
            ) : null}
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