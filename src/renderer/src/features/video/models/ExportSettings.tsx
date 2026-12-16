import type { ReactElement } from 'react'
import type { VideoRuntimeSettings } from '../../../../../shared/video'

interface ExportSettingsProps {
  ffmpegDraft: string
  budgetDraft: string
  settings: VideoRuntimeSettings
  busy: boolean
  onFfmpegDraft: (value: string) => void
  onBudgetDraft: (value: string) => void
  onSave: () => void
}

export function ExportSettings({ ffmpegDraft, budgetDraft, settings, busy, onFfmpegDraft, onBudgetDraft, onSave }: ExportSettingsProps): ReactElement {
  return (
    <div className="m-panel">
      <div className="m-panel-head">
        <div>
          <b>导出引擎与预算</b>
          <span>主进程调用 FFmpeg 拼接镜头；未找到 FFmpeg 时仍可生成素材与工程数据。</span>
        </div>
        <span className={`tag ${settings.ffmpegAvailable ? 'ok' : 'err'}`}>
          {settings.ffmpegAvailable ? 'FFmpeg 可用' : 'FFmpeg 未找到'}
        </span>
      </div>
      <div className="m-settings-grid">
        <label className="m-field">
          <span className="m-field-label">FFmpeg 路径</span>
          <input
            className="finput mono"
            value={ffmpegDraft}
            onChange={(event) => onFfmpegDraft(event.target.value)}
            placeholder="留空则从 PATH / PERSON_WORKBENCH_FFMPEG 查找"
            aria-label="FFmpeg 可执行文件路径"
            spellCheck={false}
          />
        </label>
        <label className="m-field is-narrow">
          <span className="m-field-label">本月云预算</span>
          <input
            className="finput mono"
            value={budgetDraft}
            onChange={(event) => onBudgetDraft(event.target.value)}
            aria-label="本月云预算"
            inputMode="decimal"
          />
        </label>
      </div>
      <div className="m-settings-foot">
        <span className="fhint">
          {settings.ffmpegAvailable
            ? `已检测到：${settings.ffmpegResolved}`
            : '可以填写 ffmpeg.exe 的绝对路径；保存后会立即重新检测。'}
        </span>
        <span className="grow" />
        <button className="btn sm primary" type="button" disabled={busy} onClick={onSave}>保存导出设置</button>
      </div>
    </div>
  )
}
