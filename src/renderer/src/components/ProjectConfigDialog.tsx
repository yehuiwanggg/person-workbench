import { createPortal } from 'react-dom'
import type { ProjectConfigState } from '../lib/dev-workbench-ui'

interface ProjectConfigDialogProps {
  config: ProjectConfigState
  saving: boolean
  onChange: (config: ProjectConfigState) => void
  onClose: () => void
  onSave: () => void
}

// 启动/构建配置是独立的一步，放在面板里只会继续推高主组件；
// 这里只负责表单渲染，保存与校验仍由面板统一处理。
export function ProjectConfigDialog({
  config,
  saving,
  onChange,
  onClose,
  onSave,
}: ProjectConfigDialogProps): JSX.Element {
  return createPortal(
    <div
      className="file-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      }}
    >
      <form
        className="file-dialog project-config-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          onSave()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !saving) onClose()
        }}
      >
        <div className="file-dialog-title">
          {config.miniprogram ? '构建配置' : '启动配置'} · {config.name}
        </div>
        <div className="dev-muted project-config-path">{config.path}</div>
        {config.miniprogram ? (
          <label className="project-config-field">
            <span>构建命令</span>
            <input
              autoFocus
              value={config.buildCommand}
              onChange={(event) => onChange({ ...config, buildCommand: event.target.value })}
              placeholder="例如 npm run build:mp-weixin"
              spellCheck={false}
            />
          </label>
        ) : (
          <>
            <label className="project-config-field">
              <span>启动命令</span>
              <input
                autoFocus
                value={config.devCommand}
                onChange={(event) => onChange({ ...config, devCommand: event.target.value })}
                placeholder="例如 npm run dev:h5"
                spellCheck={false}
              />
            </label>
            <label className="project-config-field">
              <span>端口</span>
              <input
                value={config.port}
                onChange={(event) => onChange({ ...config, port: event.target.value })}
                placeholder="留空则从启动日志识别"
                inputMode="numeric"
                spellCheck={false}
              />
            </label>
          </>
        )}
        <div className="file-dialog-actions">
          <button type="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  )
}