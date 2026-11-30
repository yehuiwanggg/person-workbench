import type { DshState } from '../../../shared/types'
import { SystemBadge } from '../SystemBadge'

interface TopBarProps {
  state: DshState | null
  statusText: string
  isDev: boolean
  running: boolean
  starting: boolean
  screenshotShortcut: string
  onScreenshot: () => void
  onOpenSettings: () => void
  onReload: () => void
  onOpenDshSettings: () => void
  onOpenDevTools: () => void
  onRestart: () => void
}

// 顶栏只接收展示所需的状态与动作，不直接碰引擎；
// 这样 App 继续负责生命周期，布局代码不再和状态管理混在一个文件里。
export function TopBar({
  state,
  statusText,
  isDev,
  running,
  starting,
  screenshotShortcut,
  onScreenshot,
  onOpenSettings,
  onReload,
  onOpenDshSettings,
  onOpenDevTools,
  onRestart,
}: TopBarProps): JSX.Element {
  return (
    <header className="topbar">
      <div className="brand">Person Workbench</div>
      <div className={`status ${state?.status ?? 'stopped'}`}>
        <span className="dot" />
        <span>{statusText}</span>
        {state?.reused ? <span className="tag">复用</span> : null}
        {isDev ? <span className="tag">DEV</span> : null}
      </div>
      <SystemBadge />
      <div className="spacer" />
      <button
        type="button"
        onClick={onScreenshot}
        title={`截图（${screenshotShortcut || '未绑定'}）`}
      >
        截图
      </button>
      <button type="button" onClick={onOpenSettings} title="设置快捷键">
        设置
      </button>
      <button type="button" onClick={onReload} disabled={!running} title="重新加载右侧 DSH 页面，不重启引擎">
        重载
      </button>
      <button type="button" onClick={onOpenDshSettings} disabled={!running} title="打开 DSH 原生设置：账号、模型、插件">
        DSH设置
      </button>
      <button type="button" onClick={onOpenDevTools} disabled={!running} title="打开右侧 DSH 页面的开发者工具">
        DevTools
      </button>
      <button type="button" onClick={onRestart} disabled={starting} title="重启本地 DSH 引擎；登录状态和会话文件保留">
        重启 DSH
      </button>
    </header>
  )
}