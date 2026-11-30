import type { DevWorkspace } from '../../../shared/dev-workbench'
import { baseName } from '../lib/dev-workbench-ui'

interface Props {
  root: string | null
  workspaces: DevWorkspace[]
  canPickFolder: boolean
  envBlocking: boolean
  envWarn: boolean
  onRoot: (path: string | null) => void
  onPickFolder: () => void
  onRefresh: () => void
  onOpenEnv: () => void
}

// 工作台顶栏：只负责选择工作区和打开环境/刷新，确认逻辑由面板的 onRoot 处理。
export function WorkbenchHead({
  root,
  workspaces,
  canPickFolder,
  envBlocking,
  envWarn,
  onRoot,
  onPickFolder,
  onRefresh,
  onOpenEnv,
}: Props) {
  return (
    <div className="dev-head">
      <span className="dev-title">开发工作台</span>
      <select
        className="dev-select"
        value={root ?? ''}
        onChange={(event) => onRoot(event.target.value || null)}
        disabled={!workspaces.length}
      >
        <option value="">选择工作区</option>
        {workspaces.map((item) => (
          <option key={`${item.id}:${item.path}`} value={item.path}>
            {item.title || baseName(item.path)}
          </option>
        ))}
      </select>
      <button type="button" onClick={onPickFolder} disabled={!canPickFolder} title="选择一个本地文件夹作为工作区">
        打开文件夹
      </button>
      <button type="button" onClick={onRefresh} disabled={!root} title="重新读取目录树、Git 信息和运行状态">
        刷新
      </button>
      <button
        type="button"
        className={`dev-env${envBlocking || envWarn ? ' is-warn' : ''}`}
        onClick={onOpenEnv}
        title="环境设置：检测/配置 JDK、Maven、本地仓库和 Git"
      >
        环境{envBlocking ? ' !' : ''}
      </button>
    </div>
  )
}