import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { VideoAspect, VideoAssetReport, VideoProject, VideoShareState, VideoShot } from '../../../../shared/video'
import { qrMatrix, qrPath } from '../../../../shared/qr'
import { moveShotOrder, shotNeedsRegen, shotVoiceOverflow } from '../../../../shared/video'
import { VIDEO_PUBLISH_PLATFORMS, type VideoPublishPlatformId } from '../../../../shared/publish'
import type { VideoPublishResult } from '../../../../shared/video'
import {
  errorText,
  formatClock,
  formatClockDuration,
  joinPath,
  providerKind,
  shotSourceLabel,
  shotStatusLabel,
} from './video-ui'
import type { VideoViewProps } from './view-props'

function padNo(value: number): string {
  return String(value).padStart(2, '0')
}

/** 二维码 viewBox：矩阵边长 + 两侧各 4 格留白（qrPath 已按这个偏移画块）。 */
function qrSize(url: string): number {
  return qrMatrix(url).length + 8
}

/** 体检问题类型 → 界面上的说法。 */
const ISSUE_LABELS: Record<VideoAssetReport['issues'][number]['kind'], string> = {
  blank: '黑场',
  silent: '静音',
  duration: '时长偏差',
  missing: '缺素材',
  voice: '配音过时',
  overflow: '旁白超长',
}

/** 文件大小：导出记录里只要一个粗略量级，别摆一长串数字。 */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 分辨率下拉：按画幅给几个常用档位，横屏/竖屏不会互相串。
 * 当前值不在列表里（比如项目文件里手改过）时补一项，避免选出一个不存在的值。
 */
function resolutionOptions(aspect: VideoAspect, current: string): string[] {
  const base = aspect === '9:16'
    ? ['720x1280', '1080x1920', '1440x2560']
    : aspect === '1:1'
      ? ['720x720', '1080x1080']
      : ['1280x720', '1920x1080', '2560x1440']
  return current && !base.includes(current) ? [current, ...base] : base
}

export function TimelineView({ root, state, busy, exportProgress, inspectProgress, pipelineProgress, run, onTab, notify }: VideoViewProps): ReactElement {
  const { project, shots, settings } = state
  const pipelineRunning = Boolean(pipelineProgress) && pipelineProgress!.progress < 1
  const exports = state.exports ?? []
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // 选中的历史成片：在成片页顶部播放，不跳去文件管理器。
  const [previewFile, setPreviewFile] = useState<string | null>(null)
  // 分享状态：只在本页有效，停止分享或切走后链接就失效。
  const [share, setShare] = useState<VideoShareState | null>(null)
  // 素材体检结果：只在点过「素材体检」后显示。
  const [report, setReport] = useState<VideoAssetReport | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [checkingExport, setCheckingExport] = useState(false)
  // 体检发现问题、等用户确认才导出的中间态。
  const [confirmExport, setConfirmExport] = useState<VideoAssetReport | null>(null)
  // 当前片段时长草稿：编辑后回车/失焦写回，Esc 还原。
  const [durationDraft, setDurationDraft] = useState('')
  // 发布包：选中的平台、生成中的文件名、最近一次结果。
  const [publishPlatform, setPublishPlatform] = useState<VideoPublishPlatformId>('douyin')
  const [packaging, setPackaging] = useState<string | null>(null)
  const [packageResult, setPackageResult] = useState<VideoPublishResult | null>(null)
  const [exportNameDraft, setExportNameDraft] = useState(`${project.name}_${String(project.targetDuration)}s`)
  const exportDir = project.exportDir?.trim() || joinPath(root, 'exports')

  useEffect(() => {
    setExportNameDraft(`${project.name}_${String(project.targetDuration)}s`)
  }, [project.id, project.name, project.targetDuration])

  // 离开成片页（切 tab、切项目、切工作台）就停掉分享：局域网端口不该在后台一直开着。
  useEffect(() => () => {
    void window.personWorkbench.video.stopShare().catch(() => {
      // 应用正在退出时停止分享失败无需打扰用户。
    })
  }, [])

  useEffect(() => {
    if (!shots.length) {
      setSelectedId(null)
      return
    }
    if (!selectedId || !shots.some((shot) => shot.id === selectedId)) {
      setSelectedId((shots.find((shot) => shot.status === 'done') ?? shots[0]).id)
    }
  }, [shots, selectedId])


  const ordered = useMemo(() => [...shots].sort((a, b) => a.index - b.index), [shots])
  const selected = ordered.find((shot) => shot.id === selectedId) ?? null
  const totalDuration = ordered.reduce((sum, shot) => sum + shot.durationSec, 0)
  // 选中别的镜头（或被外部改动）时，时长草稿跟着同步。
  useEffect(() => {
    setDurationDraft(selected ? String(selected.durationSec) : '')
  }, [selected])
  const done = ordered.filter((shot) => shot.status === 'done')
  const subtitleCount = ordered.filter((shot) => (shot.subtitle || shot.narration).trim() !== '').length
  const failed = ordered.filter((shot) => shot.status === 'error')
  const pending = ordered.filter((shot) => shot.status !== 'done' && shot.status !== 'error')
  const imageOnly = done.filter((shot) => shot.assetKind === 'image' && shot.previewFile)
  const localCount = ordered.filter((shot) => providerKind(shot.provider) === 'local').length
  const cloudCount = ordered.length - localCount
  const allDone = ordered.length > 0 && done.length === ordered.length

  const clipPositions = useMemo(() => {
    let cursor = 0
    const denom = Math.max(0.1, totalDuration)
    return ordered.map((shot) => {
      const left = cursor / denom * 100
      const width = shot.durationSec / denom * 100
      cursor += shot.durationSec
      return { shot, left, width }
    })
  }, [ordered, totalDuration])

  /** 真正开始导出。 */
  const startExport = async (): Promise<void> => {
    setConfirmExport(null)
    const result = await run((projectRoot) => window.personWorkbench.video.exportVideo({
      root: projectRoot,
      fileName: exportNameDraft.trim() || undefined,
    }))
    if (result) notify(result.message ?? '导出完成')
  }

  /**
   * 导出前先体检：有黑场/静音/时长偏差时先问一句再导。
   * 体检本身要跑 ffmpeg，所以并发一次「体检中」，别让用户连点。
   */
  const exportVideo = async (): Promise<void> => {
    if (checkingExport) return
    setCheckingExport(true)
    try {
      const report = await window.personWorkbench.video.inspectAssets({ root })
      setReport(report)
      if (report.issues.length) {
        setConfirmExport(report)
        return
      }
    } catch (failure) {
      // 体检失败不该挡导出：提示一下，继续导。
      notify(`体检没做完：${errorText(failure)}`)
    } finally {
      setCheckingExport(false)
    }
    await startExport()
  }

  const openExportDir = async (): Promise<void> => {
    try {
      await window.personWorkbench.video.openExportDir({ path: exportDir })
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  const chooseExportDir = async (): Promise<void> => {
    try {
      const chosen = await window.personWorkbench.video.chooseExportDir({ root, current: exportDir })
      if (!chosen) return
      await run((projectRoot) => window.personWorkbench.video.updateProject({
        root: projectRoot,
        patch: { exportDir: chosen },
      }))
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  const resetExportDir = async (): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { exportDir: '' },
    }))
  }

  const toggleSubtitles = async (enabled: boolean): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.updateProject({
      root: projectRoot,
      patch: { subtitles: enabled },
    }))
  }

  const setExportField = async (patch: Partial<Pick<VideoProject, 'resolution' | 'exportQuality' | 'exportCover'>>): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.updateProject({ root: projectRoot, patch }))
  }

  const revealExport = async (file: string): Promise<void> => {
    try {
      await window.personWorkbench.video.revealExport({ root, file })
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  const removeExport = async (file: string): Promise<void> => {
    const result = await run((projectRoot) => window.personWorkbench.video.deleteExport({ root: projectRoot, file }))
    if (result?.message) notify(`${result.message}（已移到回收站）`)
  }

  const setCurrentExport = async (file: string): Promise<void> => {
    const result = await run((projectRoot) => window.personWorkbench.video.setCurrentExport({ root: projectRoot, file }))
    if (result) setPreviewFile(file)
  }

  /** 分享当前成片到局域网：手机扫码直接看。 */
  const startShare = async (file: string): Promise<void> => {
    try {
      const state = await window.personWorkbench.video.startShare({ root, file })
      setShare(state)
      setPreviewFile(file)
      notify('分享已开启，链接只在本次运行有效')
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  const stopShare = async (): Promise<void> => {
    try {
      setShare(await window.personWorkbench.video.stopShare())
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  /** 取消导出：中断主进程里的 ffmpeg，半成品由主进程清掉。 */
  const cancelExport = async (): Promise<void> => {
    try {
      const result = await window.personWorkbench.video.cancelExport()
      if (!result.cancelled) notify('当前没有正在进行的导出')
    } catch (failure) {
      notify(errorText(failure))
    }
  }

  /** 导出前体检：逐镜检查黑帧、静音、时长偏差。 */
  /** 改当前片段时长：时间线上直接调，不用绕回分镜板。 */
  const applyDuration = async (): Promise<void> => {
    if (!selected) return
    const next = Number(durationDraft)
    if (!Number.isFinite(next)) {
      setDurationDraft(String(selected.durationSec))
      return
    }
    const clamped = Math.min(60, Math.max(0.5, Math.round(next * 10) / 10))
    if (Math.abs(clamped - selected.durationSec) < 0.001) {
      setDurationDraft(String(selected.durationSec))
      return
    }
    setDurationDraft(String(clamped))
    await run((projectRoot) => window.personWorkbench.video.updateShots({
      root: projectRoot,
      patches: [{ id: selected.id, patch: { durationSec: clamped } }],
    }))
  }

  /** 时间线上前移/后移一镜（和分镜板共用同一套重排接口）。 */
  const moveShot = async (shot: VideoShot, direction: 'up' | 'down'): Promise<void> => {
    const ids = ordered.map((item) => item.id)
    const next = moveShotOrder(ids, shot.id, direction)
    if (next.every((id, index) => id === ids[index])) return
    await run((projectRoot) => window.personWorkbench.video.reorderShots({ root: projectRoot, shotIds: next }))
  }

  /** 按当前时长重生成某一镜的画面（时长改过之后画面还是旧长度时用）。 */
  const regenerateShot = async (shotId: string): Promise<void> => {
    await run((projectRoot) => window.personWorkbench.video.generateShots({ root: projectRoot, shotIds: [shotId] }))
    notify('已提交这一镜的画面重生成')
  }

  /** 一键成片：整套流程跑完后刷一次体检，并提示最终结果。 */
  const runPipeline = async (): Promise<void> => {
    const result = await run((projectRoot) => window.personWorkbench.video.runPipeline({ root: projectRoot, includeStoryboard: true }))
    if (!result) return
    notify(result.message)
    if (result.file) void refreshInspection()
  }

  const cancelPipeline = async (): Promise<void> => {
    await window.personWorkbench.video.cancelPipeline().catch(() => undefined)
  }

  /** 打成发布包：成片 + 字幕 + 封面 + 平台说明，生成后在面板里显示路径与提示。 */
  const packageExport = async (file: string): Promise<void> => {
    setPackaging(file)
    try {
      const result = await window.personWorkbench.video.packageExport({ root, file, platform: publishPlatform })
      setPackageResult(result)
      notify(
        result.warnings.length
          ? `发布包已生成，但有 ${String(result.warnings.length)} 处规格需要确认`
          : `发布包已生成：${result.dir}`,
      )
    } catch (failure) {
      notify(errorText(failure))
    } finally {
      setPackaging(null)
    }
  }

  /** 按旁白延长镜头（不传 shotIds 时处理所有超长镜头）。 */
  const fitToVoice = async (shotIds: string[] = []): Promise<void> => {
    const result = await run((projectRoot) => window.personWorkbench.video.fitShotsToVoice({ root: projectRoot, shotIds }))
    if (result?.message) notify(result.message)
    // 体检结果里可能还挂着旧的 overflow 条目，重新体检一次保持一致。
    if (result) void refreshInspection()
  }

  const inspectAssets = async (): Promise<void> => {
    if (inspecting) return
    setInspecting(true)
    try {
      setReport(await window.personWorkbench.video.inspectAssets({ root }))
    } catch (failure) {
      notify(errorText(failure))
    } finally {
      setInspecting(false)
    }
  }

  /** 已经显示过体检结果时，动作结束后静默刷新一次，避免面板停在旧数据上。 */
  const refreshInspection = async (): Promise<void> => {
    if (!report) return
    try {
      setReport(await window.personWorkbench.video.inspectAssets({ root }))
    } catch {
      // 刷新失败不影响刚才那次操作。
    }
  }

  const previewExport = exports.find((item) => item.file === previewFile) ?? null

  const selectClip = (shot: VideoShot): void => {
    setSelectedId(shot.id)
  }

  return (
    <div className="stage">
      <section className="tl-wrap" aria-label="成片预览与导出">
        <div className="tl-toolbar">
          <span className="tag">{project.aspect}</span>
          <span className="tag mono">{project.resolution}</span>
          <span className="tag mono">{project.fps}fps</span>
          <div className="grow" />
          <span className="muted" style={{ fontSize: 11 }}>
            {project.exportFile
              ? `上次导出 ${project.exportFile}${state.exportMissing ? '（文件已不在导出目录）' : state.exportStale ? '（分镜有改动，需重新导出）' : ''}`
              : '尚未导出'}
          </span>
        </div>

        {previewExport ? (
          <div className="export-preview" aria-label="成片预览">
            <div className="export-preview-head">
              <b className="mono" title={previewExport.file}>{previewExport.file}</b>
              <span className="muted">
                {formatSize(previewExport.size)} · {formatClock(previewExport.modifiedAt)}
                {previewExport.current ? ' · 当前成片' : ''}
              </span>
              <div className="grow" />
              <button className="btn xs ghost" type="button" onClick={() => setPreviewFile(null)}>收起</button>
            </div>
            {previewExport.url ? (
              <video controls autoPlay src={previewExport.url} />
            ) : (
              <div className="fhint">这个文件已经不在导出目录里了。</div>
            )}
          </div>
        ) : null}

        {share?.on ? (
          <div className="export-share" role="region" aria-label="分享到手机">
            <div className="export-share-qr" aria-hidden="true">
              <svg viewBox={`0 0 ${qrSize(share.url)} ${qrSize(share.url)}`} shapeRendering="crispEdges">
                <rect width="100%" height="100%" fill="#fff" />
                <path d={qrPath(qrMatrix(share.url))} fill="#111" />
              </svg>
            </div>
            <div className="export-share-body">
              <b>手机扫码看成片</b>
              <span className="fhint">手机和电脑要连同一个局域网；链接只在本次运行有效。</span>
              <code className="export-share-url" title={share.url}>{share.url}</code>
              <span className="fhint">
                导出目录里的 {share.files.filter((name) => name.toLowerCase().endsWith('.mp4')).length} 条成片都可访问
                {share.file ? `，列表里高亮「${share.file}」` : ''}
              </span>
              <div className="export-share-actions">
                <button className="btn sm ghost" type="button" onClick={() => void stopShare()}>停止分享</button>
              </div>
            </div>
          </div>
        ) : null}

        {packageResult ? (
          <div className={`export-package ${packageResult.warnings.length ? 'has-warnings' : ''}`} role="status">
            <div className="export-package-head">
              <b>发布包已生成</b>
              <span className="fhint">
                {VIDEO_PUBLISH_PLATFORMS.find((item) => item.id === packageResult.platform)?.label ?? packageResult.platform}
                {' · '}
                {packageResult.files.length} 个文件
              </span>
              <div className="grow" />
              <button className="btn xs ghost" type="button" onClick={() => setPackageResult(null)}>收起</button>
            </div>
            <code className="export-share-url" title={packageResult.dir}>{packageResult.dir}</code>
            {packageResult.warnings.length ? (
              <ul className="asset-issues">
                {packageResult.warnings.map((warning) => (
                  <li key={warning} className="asset-issue"><span>⚠️ {warning}</span></li>
                ))}
              </ul>
            ) : null}
            <div className="export-share-actions">
              <button
                className="btn sm ghost"
                type="button"
                onClick={() => void window.personWorkbench.video.revealExportPath({ root, path: packageResult.readme }).catch(() => notify('定位失败，可以手动打开目录'))}
              >
                打开说明
              </button>
              <button className="btn sm ghost" type="button" onClick={() => void openExportDir()}>打开导出目录</button>
            </div>
          </div>
        ) : null}

        {!ordered.length ? (
          <div className="video-empty">
            <b>还没有可预览的镜头</b>
            <span>先到「工作流」生成分镜，再到「分镜」生成镜头。</span>
            <button className="btn sm primary" type="button" onClick={() => onTab('storyboard')}>去分镜板</button>
          </div>
        ) : (
          <>
            <div className="player-row">
              <div className="timeline-player">
                {selected?.assetKind === 'video' && selected.assetUrl ? (
                  <video controls src={selected.assetUrl} poster={selected.previewUrl ?? undefined} />
                ) : (selected?.previewUrl ?? selected?.assetUrl) ? (
                  <img src={selected.previewUrl ?? selected.assetUrl ?? ''} alt={`${selected?.title ?? ''} 预览`} />
                ) : (
                  <div className="ins-preview-fallback">
                    <span>{selected ? padNo(selected.index) : '—'}</span>
                    <small>{selected ? shotStatusLabel(selected.status) : '未选择镜头'}</small>
                  </div>
                )}
                <div className="player-chip-row">
                  <span className="pchip">
                    {selected ? `分镜 #${padNo(selected.index)} · ${selected.title}` : '预览'}
                  </span>
                  <span className="pchip">{project.aspect} · {project.resolution}</span>
                </div>
              </div>
              <div className="tl-now">
                <div className="tl-now-head">
                  <span>当前片段</span>
                  {selected ? <span className={`tag ${selected.status === 'done' ? 'ok' : selected.status === 'error' ? 'err' : selected.status === 'idle' ? '' : 'warn'}`}>{shotStatusLabel(selected.status)}</span> : null}
                  {selected ? (
                    <span className="tl-now-move">
                      <button
                        className="btn xs ghost"
                        type="button"
                        disabled={busy || selected.index <= 1}
                        title="在时间线上前移一位"
                        onClick={() => void moveShot(selected, 'up')}
                      >←</button>
                      <button
                        className="btn xs ghost"
                        type="button"
                        disabled={busy || selected.index >= ordered.length}
                        title="在时间线上后移一位"
                        onClick={() => void moveShot(selected, 'down')}
                      >→</button>
                    </span>
                  ) : null}
                </div>
                <div className="tl-now-sub">
                  <b>{selected ? `分镜 #${padNo(selected.index)}` : '未选择'}</b>
                </div>
                <div className="tl-now-body">
                  {selected ? (
                    <>
                      <div className="ins-title"><b>{selected.title}</b></div>
                      <div className="kv">
                        <span>时长</span>
                        <span className="tl-dur">
                          <input
                            className="finput tl-dur-input"
                            type="number"
                            min={0.5}
                            max={60}
                            step={0.5}
                            value={durationDraft}
                            disabled={busy}
                            aria-label="镜头时长（秒）"
                            onChange={(event) => setDurationDraft(event.target.value)}
                            onBlur={() => void applyDuration()}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') void applyDuration()
                              if (event.key === 'Escape') setDurationDraft(String(selected.durationSec))
                            }}
                          />
                          <span className="mono">秒</span>
                        </span>
                      </div>
                      {shotNeedsRegen(selected) ? (
                        <div className="kv">
                          <span>画面时长</span>
                          <span className="tl-voice">
                            <b className="voice-over">
                              {selected.assetDurationSec!.toFixed(1)}s（设定 {selected.durationSec.toFixed(1)}s
                              {selected.assetDurationSec! < selected.durationSec ? '，结尾会停住' : '，多余部分会被裁掉'}）
                            </b>
                            <button
                              className="btn xs"
                              type="button"
                              disabled={busy}
                              title="按当前时长重新生成这一镜画面"
                              onClick={() => void regenerateShot(selected.id)}
                            >
                              重新生成本镜
                            </button>
                          </span>
                        </div>
                      ) : null}
                      <div className="kv"><span>生成模型</span><b>{shotSourceLabel(selected.provider)} · {selected.model}</b></div>
                      <div className="kv"><span>景别 / 运镜</span><b>{selected.shotSize} · {selected.cameraMove}</b></div>
                      <div className="kv"><span>旁白</span><b>{selected.narration || '—'}</b></div>
                      <div className="kv"><span>字幕</span><b>{selected.subtitle || '—'}</b></div>
                      <div className="kv">
                        <span>配音</span>
                        <span className="tl-voice">
                          <b className={shotVoiceOverflow(selected) ? 'voice-over' : ''}>
                            {selected.voiceFile
                              ? shotVoiceOverflow(selected)
                                ? `${selected.voiceDurationSec.toFixed(1)}s（超出 ${(selected.voiceDurationSec - selected.durationSec).toFixed(1)}s，导出会截断）`
                                : `${selected.voiceDurationSec.toFixed(1)}s`
                              : '未生成'}
                          </b>
                          {shotVoiceOverflow(selected) ? (
                            <button
                              className="btn xs"
                              type="button"
                              disabled={busy}
                              title="把镜头时长延长到刚好容纳这条旁白"
                              onClick={() => void fitToVoice([selected.id])}
                            >
                              按旁白对齐
                            </button>
                          ) : null}
                        </span>
                      </div>
                      {selected.voiceUrl ? (
                        <audio className="voice-preview" controls src={selected.voiceUrl} />
                      ) : null}
                      {selected.error ? <div className="fbox err" style={{ marginTop: 6 }}>{selected.error}</div> : null}
                      <div className="fhint">时长可直接改（回车生效）；提示词和模型请到「分镜」页。</div>
                    </>
                  ) : (
                    <div className="fhint">点击下方时间线片段查看镜头。</div>
                  )}
                </div>
                <div className="tl-now-foot">
                  <button className="btn sm" type="button" onClick={() => onTab('storyboard')}>编辑分镜</button>
                  <button className="btn sm ghost" type="button" onClick={() => onTab('models')}>模型与 FFmpeg</button>
                </div>
              </div>
            </div>

            <div className="timeline">
              <div className="tl-head">
                <span className="title">时间线</span>
                <span className="tag">{ordered.length} 镜</span>
                <span className="tag mono">{totalDuration.toFixed(1)}s</span>
                <span className="tag ok">顺序拼接</span>
                <div className="grow" />
                <span className="muted" style={{ fontSize: 10 }}>点击片段选中当前镜头</span>
              </div>
              <div className="tl-body">
                <div className="track">
                  <div className="trk-head"><span>画面</span><span className="grow" /></div>
                  <div className="lane">
                    {clipPositions.map(({ shot, left, width }) => (
                      <span
                        key={shot.id}
                        className={`clip v${selected?.id === shot.id ? ' is-sel' : ''}`}
                        style={{ left: `${left}%`, width: `${Math.max(2, width)}%` }}
                        title={`分镜 #${padNo(shot.index)} · ${shot.title} · ${shot.durationSec}s · ${shotStatusLabel(shot.status)}`}
                        onClick={() => selectClip(shot)}
                      >
                        <span className="no">{padNo(shot.index)}</span>
                        <span className="nm">{shot.title}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="track">
                  <div className="trk-head"><span>旁白文本</span><span className="grow" /><span className="mini">未生成音频</span></div>
                  <div className="lane">
                    {clipPositions.filter(({ shot }) => Boolean(shot.narration)).map(({ shot, left, width }) => (
                      <span
                        key={shot.id}
                        className="clip vo"
                        style={{ left: `${left}%`, width: `${Math.max(2, width)}%` }}
                        title={shot.narration}
                        onClick={() => selectClip(shot)}
                      >
                        <span className="no">{padNo(shot.index)}</span>
                        <span className="nm">{shot.narration}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <div className="track">
                  <div className="trk-head"><span>字幕 / 配乐</span><span className="grow" /><span className="mini">待接入</span></div>
                  <div className="lane">
                    <span className="clip sub" style={{ left: '0%', width: '100%' }} title="配音、字幕、配乐 Provider 尚未接入">
                      <span className="nm">配音、字幕、配乐 Provider 属于后续迭代；当前导出为视频轨</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </section>

      <aside className="inspector" aria-label="导出设置">
        <div className="ins-head">
          <span>导出成片</span>
          <span className="grow" />
          <select
            className="select export-platform"
            value={publishPlatform}
            disabled={busy}
            onChange={(event) => {
              const next = VIDEO_PUBLISH_PLATFORMS.find((item) => item.id === event.target.value)
              if (next) setPublishPlatform(next.id)
            }}
            aria-label="发布平台"
            title="发布包按这个平台的规格检查"
          >
            {VIDEO_PUBLISH_PLATFORMS.map((platform) => (
              <option key={platform.id} value={platform.id}>{platform.label}</option>
            ))}
          </select>
          <span className={`tag ${allDone && settings.ffmpegAvailable ? 'ok' : 'warn'}`}>
            {allDone && settings.ffmpegAvailable ? '可导出' : '需检查'}
          </span>
        </div>
        <div className="ins-body">
          <div className="ins-sec">
            <div className="ins-sec-h"><span>文件名</span><span className="grow" /><span className="more">保存到导出目录</span></div>
            <div className="frow">
              <span className="flabel">名称</span>
              <div className="fctrl"><input className="finput mono" value={exportNameDraft} onChange={(event) => setExportNameDraft(event.target.value)} aria-label="导出文件名" spellCheck={false} /></div>
            </div>
            <div className="fhint">最终会追加日期时间，避免覆盖旧成片。</div>
          </div>
          <div className="ins-sec">
            <div className="ins-sec-h"><span>导出位置</span><span className="grow" /><span className="more">{project.exportDir ? '自定义目录' : '默认目录'}</span></div>
            <div className="fbox mono export-dir-path" title={exportDir}>{exportDir}</div>
            <div className="fhint">可以导出到任意有写入权限的目录；留空时使用当前视频工作区 exports/。</div>
            <div className="export-dir-actions">
              <button className="btn sm" type="button" disabled={busy} onClick={() => void chooseExportDir()}>选择目录</button>
              {project.exportDir ? (
                <button className="btn sm ghost" type="button" disabled={busy} onClick={() => void resetExportDir()}>恢复默认</button>
              ) : null}
              <span className="grow" />
              <button className="btn sm ghost" type="button" onClick={() => void openExportDir()}>打开目录</button>
            </div>
          </div>
          <div className="ins-sec">
            <div className="ins-sec-h"><span>导出规格</span></div>
            <div className="frow">
              <span className="flabel">分辨率</span>
              <div className="fctrl">
                <select
                  className="select mono"
                  value={project.resolution}
                  disabled={busy}
                  onChange={(event) => void setExportField({ resolution: event.target.value })}
                  aria-label="导出分辨率"
                >
                  {resolutionOptions(project.aspect, project.resolution).map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="frow">
              <span className="flabel">画质</span>
              <div className="fctrl">
                <select
                  className="select"
                  value={project.exportQuality}
                  disabled={busy}
                  onChange={(event) => void setExportField({ exportQuality: event.target.value as typeof project.exportQuality })}
                  aria-label="导出画质"
                >
                  <option value="high">高（crf 18，文件大）</option>
                  <option value="balanced">标准（crf 20）</option>
                  <option value="small">省体积（crf 26）</option>
                </select>
              </div>
            </div>
            <label className="frow">
              <span className="flabel">封面</span>
              <div className="fctrl">
                <input
                  type="checkbox"
                  checked={project.exportCover}
                  disabled={busy}
                  onChange={(event) => void setExportField({ exportCover: event.target.checked })}
                  aria-label="导出时抽一帧当封面"
                />
                <span className="muted" style={{ fontSize: 11 }}>同时生成同名 _cover.jpg</span>
              </div>
            </label>
            <div className="kv"><span>帧率</span><b className="mono">{project.fps} fps</b></div>
            <div className="kv"><span>时长</span><b className="mono">{formatClockDuration(totalDuration)}</b></div>
            <div className="kv"><span>镜头数</span><b className="mono">{ordered.length} 镜</b></div>
            <div className="kv"><span>容器</span><b>MP4 · H.264（FFmpeg 生成）</b></div>
          </div>
          <div className="ins-sec">
            <div className="ins-sec-h"><span>字幕</span><span className="grow" /><span className="more">{subtitleCount} 条可用</span></div>
            <label className="frow subtitle-toggle">
              <span className="flabel">烧进成片</span>
              <div className="fctrl">
                <input
                  type="checkbox"
                  checked={project.subtitles}
                  disabled={busy || !subtitleCount}
                  onChange={(event) => void toggleSubtitles(event.target.checked)}
                  aria-label="导出时把字幕烧进成片"
                />
              </div>
            </label>
            <div className="fhint">
              {subtitleCount
                ? '开启后导出会把字幕烧进画面，同时在导出目录留一份同名 .srt。'
                : '当前分镜还没有字幕文案：先在分镜里填旁白，或到工作流点「整理字幕」。'}
            </div>
          </div>
          <div className="ins-sec">
            <div className="ins-sec-h"><span>导出检查</span><span className="grow" /><span className="more">6 项</span></div>
            <div className="check-list">
              <div className={`check-item${allDone ? '' : ' warn'}`}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                镜头就绪<span className="r">{done.length}/{ordered.length}</span>
              </div>
              <div className="check-item">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                模型来源<span className="r">本地 {localCount} · 云 {cloudCount}</span>
              </div>
              <div className={`check-item${failed.length || pending.length ? ' warn' : ''}`}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                待处理镜头<span className="r">{failed.length + pending.length} 个</span>
              </div>
              <div className={`check-item${imageOnly.length ? ' warn' : ''}`}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                视频片段 / 预览帧<span className="r">{imageOnly.length ? `${imageOnly.length} 镜仅预览帧` : '全部有视频'}</span>
              </div>
              <div className={`check-item${settings.ffmpegAvailable ? '' : ' warn'}`}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                FFmpeg<span className="r">{settings.ffmpegAvailable ? '已就绪' : '未配置'}</span>
              </div>
              <div className="check-item">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                导出范围<span className="r">视频轨 · {formatClockDuration(totalDuration)}</span>
              </div>
            </div>
            <div className="fhint">
              {settings.ffmpegAvailable
                ? '导出会按镜头顺序拼接并统一分辨率/帧率；配音、字幕、配乐音频尚未接入。'
                : '尚未检测到 FFmpeg：请到「模型」页填写 ffmpeg.exe 路径，或设置 PERSON_WORKBENCH_FFMPEG。'}
            </div>
          </div>
          <div className="ins-sec">
            <div className="ins-sec-h"><span>导出记录</span><span className="grow" /><span className="more">{exports.length} 条</span></div>
            {exports.length ? (
              <ul className="export-list">
                {exports.map((item) => (
                  <li key={item.file} className={`export-row${item.current ? ' is-current' : ''}`}>
                    <div className="export-row-main">
                      <b className="mono" title={item.file}>{item.file}</b>
                      <span className="muted">
                        {formatSize(item.size)} · {formatClock(item.modifiedAt)}
                        {item.hasSubtitles ? ' · 字幕' : ''}
                        {item.hasCover ? ' · 封面' : ''}
                        {item.current ? ' · 当前' : ''}
                      </span>
                    </div>
                    <div className="export-row-actions">
                      <button
                        className="btn xs"
                        type="button"
                        disabled={!item.url}
                        onClick={() => setPreviewFile(item.file)}
                      >
                        预览
                      </button>
                      <button className="btn xs" type="button" onClick={() => void startShare(item.file)}>分享</button>
                      <button
                        className="btn xs"
                        type="button"
                        disabled={packaging === item.file}
                        onClick={() => void packageExport(item.file)}
                      >
                        {packaging === item.file ? '打包中…' : '发布包'}
                      </button>
                      {item.current ? null : (
                        <button className="btn xs ghost" type="button" onClick={() => void setCurrentExport(item.file)}>
                          设为当前
                        </button>
                      )}
                      <button className="btn xs" type="button" onClick={() => void revealExport(item.file)}>定位</button>
                      <button className="btn xs ghost" type="button" onClick={() => void removeExport(item.file)}>删除</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="fhint">还没有导出记录。导出后会按时间倒序列在这里，可定位或删除。</div>
            )}
            {state.exportMissing ? (
              <div className="fhint">当前记录的成片已经不在导出目录里（被移动或删除），重新导出一次即可。</div>
            ) : null}
            <div className="export-dir-actions">
              <button className="btn sm ghost" type="button" onClick={() => void openExportDir()}>打开导出目录</button>
            </div>
          </div>
        </div>
        <div className="ins-foot">
          {!settings.ffmpegAvailable ? (
            <button className="btn sm" type="button" onClick={() => onTab('models')}>配置 FFmpeg</button>
          ) : (
            <button className="btn sm ghost" type="button" onClick={() => onTab('storyboard')}>编辑分镜</button>
          )}
          <button
            className="btn sm"
            type="button"
            disabled={busy || checkingExport || !settings.ffmpegAvailable || pipelineRunning}
            title="生成画面 → 配音 → 配乐 → 字幕 → 体检 → 导出，已经完成的部分自动跳过"
            onClick={() => void runPipeline()}
          >
            {pipelineRunning ? `一键成片 ${Math.round((pipelineProgress?.progress ?? 0) * 100)}%` : '一键成片'}
          </button>
          {pipelineRunning ? (
            <button className="btn sm ghost" type="button" onClick={() => void cancelPipeline()}>取消</button>
          ) : null}
          <button
            className="btn sm primary"
            type="button"
            disabled={busy || checkingExport || !settings.ffmpegAvailable || !done.length}
            onClick={() => void exportVideo()}
          >
            {busy ? '导出中…' : checkingExport ? (inspectProgress?.phase || '体检中…') : '导出 MP4'}
          </button>
          {busy && exportProgress ? (
            <button className="btn sm ghost" type="button" onClick={() => void cancelExport()}>取消导出</button>
          ) : null}
          <button
            className="btn sm ghost"
            type="button"
            disabled={busy || inspecting || !settings.ffmpegAvailable || !done.length}
            onClick={() => void inspectAssets()}
          >
            {inspecting ? (inspectProgress?.phase || '体检中…') : '素材体检'}
          </button>
        </div>
        {report ? (
          <div className={`asset-report ${report.issues.length ? 'has-issues' : ''}`} role="status">
            <div className="asset-report-head">
              <span>
                体检了 {report.checked} 条素材
                {report.issues.length ? ` · 发现 ${report.issues.length} 条问题` : ` · ${report.note || '没问题'}`}
              </span>
              {report.issues.some((issue) => issue.kind === 'overflow') ? (
                <button className="btn xs" type="button" disabled={busy} onClick={() => void fitToVoice()}>
                  按旁白延长
                </button>
              ) : null}
              <button className="btn xs ghost" type="button" onClick={() => setReport(null)}>收起</button>
            </div>
            {report.issues.length ? (
              <ul className="asset-issues">
                {report.issues.map((issue) => (
                  <li key={`${issue.shotId}-${issue.kind}`} className={`asset-issue ${issue.kind}`}>
                    <b>#{padNo(issue.index)} {issue.title}</b>
                    <span>{ISSUE_LABELS[issue.kind]}：{issue.detail}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {exportProgress ? (
          <div className="export-progress" role="status" aria-live="polite">
            <div className="export-progress-head">
              <span>{exportProgress.phase || '正在导出'}</span>
              <span className="mono">{Math.round(exportProgress.progress * 100)}%</span>
            </div>
            <div className="export-progress-track">
              <span style={{ width: `${Math.round(exportProgress.progress * 100)}%` }} />
            </div>
          </div>
        ) : null}
        {confirmExport ? (
          <div className="export-confirm" role="dialog" aria-modal="true" aria-label="导出前体检">
            <b>这 {confirmExport.issues.length} 处问题要一起导进去吗？</b>
            <ul className="asset-issues">
              {confirmExport.issues.slice(0, 4).map((issue) => (
                <li key={`${issue.shotId}-${issue.kind}`} className={`asset-issue ${issue.kind}`}>
                  <b>#{padNo(issue.index)} {issue.title}</b>
                  <span>{ISSUE_LABELS[issue.kind]}：{issue.detail}</span>
                </li>
              ))}
              {confirmExport.issues.length > 4 ? (
                <li className="asset-issue"><span>还有 {confirmExport.issues.length - 4} 处…</span></li>
              ) : null}
            </ul>
            <div className="export-confirm-actions">
              <button className="btn sm ghost" type="button" onClick={() => setConfirmExport(null)}>先去修</button>
              <button className="btn sm primary" type="button" onClick={() => void startExport()}>仍然导出</button>
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  )
}
