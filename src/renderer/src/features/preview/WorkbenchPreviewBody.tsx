import type { ReactNode, Ref, RefObject } from 'react'
import type { H5Device } from '../../../../shared/h5-devices'
import { logLineTone } from '../../../../shared/log-line'
import type { WebviewElement } from '../../webview'
import { EmbeddedPreview } from './EmbeddedPreview'

interface Props {
  isMiniprogram: boolean
  view: 'preview' | 'logs'
  hasPreview: boolean
  previewMode: 'web' | 'h5'
  previewUrl: string | null
  previewError: string
  previewLoading: boolean
  previewStage: { width: number; height: number }
  previewStageRef: RefObject<HTMLDivElement | null>
  previewWebviewRef: RefObject<WebviewElement | null>
  h5Device: H5Device
  h5PreviewScale: number
  h5FrameWidth: number
  h5FrameHeight: number
  logs: string[]
  logsRef: RefObject<HTMLPreElement | null>
  onLogsScroll: () => void
  onPreviewGuest: (id: number | null) => void
  onPreviewError: (message: string) => void
  onPreviewLoading: (loading: boolean) => void
  // 内嵌预览加载失败时的退路：用系统浏览器打开同一个地址。
  onOpenExternal?: () => void
  activeBuildCommand: string
  // 纯后端/接口服务替换掉空白预览：由面板传入状态卡。
  service?: ReactNode
}

// 预览/日志正文只负责按当前状态选画面；webview 生命周期仍由 hook 管理。
export function WorkbenchPreviewBody({
  isMiniprogram,
  view,
  hasPreview,
  previewMode,
  previewUrl,
  previewError,
  previewLoading,
  previewStage,
  previewStageRef,
  previewWebviewRef,
  h5Device,
  h5PreviewScale,
  h5FrameWidth,
  h5FrameHeight,
  logs,
  logsRef,
  onLogsScroll,
  onPreviewGuest,
  onPreviewError,
  onPreviewLoading,
  onOpenExternal,
  activeBuildCommand,
  service,
}: Props) {
  // 服务状态卡独占正文：不再叠加下面的「服务未运行」空态。
  if (service) return <div className="dev-preview-body">{service}</div>
  return (
    <div className="dev-preview-body">
      {isMiniprogram ? (
        <div className="dev-note">
          微信小程序不能网页预览；构建后在微信开发者工具里打开 unpackage/dist/build/mp-weixin。
        </div>
      ) : null}
      {view === 'preview' && hasPreview ? (
        <div className={`dev-preview-stage${previewMode === 'h5' ? ' is-h5' : ''}`} ref={previewStageRef as unknown as Ref<HTMLDivElement>}>
          {previewMode === 'h5' ? (
            <div className="dev-preview-phone" style={{ width: h5FrameWidth, height: h5FrameHeight }}>
              <div
                className="dev-preview-phone-inner"
                style={{
                  width: h5Device.width,
                  height: h5Device.height,
                  transform: `scale(${h5PreviewScale})`,
                }}
              >
                <EmbeddedPreview
                  url={previewUrl ?? ''}
                  width={h5Device.width}
                  height={h5Device.height}
                  webviewRef={previewWebviewRef}
                  onGuest={onPreviewGuest}
                  onError={onPreviewError}
                  onLoading={onPreviewLoading}
                />
              </div>
            </div>
          ) : previewStage.width > 0 && previewStage.height > 0 ? (
            <EmbeddedPreview
              url={previewUrl ?? ''}
              width={Math.round(previewStage.width)}
              height={Math.round(previewStage.height)}
              webviewRef={previewWebviewRef}
              onGuest={onPreviewGuest}
              onError={onPreviewError}
              onLoading={onPreviewLoading}
            />
          ) : (
            <div className="dev-preview-loading">正在准备预览…</div>
          )}
          {previewLoading && previewStage.width > 0 ? (
            <div className="dev-preview-loading">正在加载预览…</div>
          ) : null}
          {previewError ? (
            <div className="dev-preview-error">
              <span>{previewError}</span>
              {onOpenExternal ? (
                <button type="button" onClick={onOpenExternal}>
                  在浏览器打开
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {view === 'logs' ? (
        <LogView logs={logs} logsRef={logsRef} onLogsScroll={onLogsScroll} />
      ) : !hasPreview ? (
        <div className="dev-empty">
          {isMiniprogram
            ? activeBuildCommand
              ? '微信小程序不能网页预览。构建后在微信开发者工具里打开 unpackage/dist/build/mp-weixin。'
              : '微信小程序不能网页预览。先在配置里填写构建命令（例如 npm run build:mp-weixin）。'
            : '服务未运行'}
        </div>
      ) : null}
    </div>
  )
}

// 日志正文：运行/构建/任务三个日志抽屉共用，保证行级配色一致。
export function LogView({
  logs,
  logsRef,
  onLogsScroll,
}: {
  logs: readonly string[]
  logsRef: RefObject<HTMLPreElement | null>
  onLogsScroll: () => void
}) {
  return (
    <pre className="dev-logs" ref={logsRef as unknown as Ref<HTMLPreElement>} onScroll={onLogsScroll}>
      {logs.length
        ? logs.map((line, index) => {
            const tone = logLineTone(line)
            return (
              <span key={index} className={tone ? `log-line log-${tone}` : 'log-line'}>
                {line}
                {index < logs.length - 1 ? '\n' : ''}
              </span>
            )
          })
        : '暂无日志'}
    </pre>
  )
}
