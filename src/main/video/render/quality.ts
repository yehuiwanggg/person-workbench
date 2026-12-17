/**
 * 素材体检：导出前看看生成的镜头是不是「有画面但其实空的」。
 *
 * 现在只做三件不需要额外工具的事（一次 ffmpeg 就能全拿到）：
 * - 时长：和分镜设定对不上，说明素材被截断或补过；
 * - 黑场：整段都是黑帧（常见的生成失败/超时产物）；
 * - 静音：配音轨平均音量低于 -60 dB，基本等于没声音。
 *
 * 解析逻辑做成纯函数，方便单测；真正跑 ffmpeg 的地方在 video-service。
 */

export interface MediaReport {
  /** 容器里读到的时长（秒）；读不出来是 null。 */
  durationSec: number | null
  /** blackdetect 检出的黑场总时长（秒）。 */
  blackSec: number
  /** volumedetect 的平均音量（dB）；没有音轨或读不出来是 null。 */
  meanVolumeDb: number | null
  /** 有没有音轨。 */
  hasAudio: boolean
}

/** 从 `ffmpeg -i ... -vf blackdetect -af volumedetect -f null -` 的 stderr 里抽信息。 */
export function parseMediaReport(stderr: string): MediaReport {
  const text = String(stderr ?? '')

  let durationSec: number | null = null
  const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
  if (durationMatch) {
    const [, hh, mm, ss] = durationMatch
    durationSec = Number(hh) * 3600 + Number(mm) * 60 + Number(ss)
  }

  let blackSec = 0
  const blackPattern = /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g
  for (const match of text.matchAll(blackPattern)) {
    const start = Number(match[1])
    const end = Number(match[2])
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) blackSec += end - start
  }

  let meanVolumeDb: number | null = null
  const volumeMatch = /mean_volume:\s*(-?[\d.]+|-inf)\s*dB/i.exec(text)
  if (volumeMatch) {
    const raw = volumeMatch[1].toLowerCase()
    meanVolumeDb = raw === '-inf' ? Number.NEGATIVE_INFINITY : Number(raw)
  }

  const hasAudio = /Stream #\d+:\d+.*: Audio:/i.test(text)

  return { durationSec, blackSec, meanVolumeDb, hasAudio }
}

export interface AssetIssue {
  kind: 'blank' | 'silent' | 'duration'
  /** 给用户看的一句话。 */
  detail: string
}

/**
 * 根据体检结果判断这条素材有没有问题。
 * @param expectedSec 分镜设定的时长
 */
export function findAssetIssues(report: MediaReport, expectedSec: number): AssetIssue[] {
  const issues: AssetIssue[] = []
  const duration = report.durationSec
  if (duration !== null && Number.isFinite(expectedSec) && expectedSec > 0) {
    const diff = Math.abs(duration - expectedSec)
    // 允许 0.4 秒误差：编码器补帧/舍入很常见。
    if (diff > 0.4) {
      issues.push({
        kind: 'duration',
        detail: duration < expectedSec
          ? `画面 ${duration.toFixed(1)}s，比设定的 ${expectedSec.toFixed(1)}s 短：导出时结尾会停住，建议按新时长重新生成这一镜`
          : `画面 ${duration.toFixed(1)}s，比设定的 ${expectedSec.toFixed(1)}s 长：导出时多余部分会被裁掉`,
      })
    }
  }
  if (report.blackSec > 0 && duration !== null && duration > 0 && report.blackSec / duration > 0.9) {
    issues.push({ kind: 'blank', detail: `几乎整段都是黑帧（${report.blackSec.toFixed(1)}s）` })
  }
  if (report.hasAudio && report.meanVolumeDb !== null && report.meanVolumeDb < -60) {
    issues.push({ kind: 'silent', detail: `音轨几乎无声（平均 ${Number.isFinite(report.meanVolumeDb) ? report.meanVolumeDb.toFixed(0) : '-∞'} dB）` })
  }
  return issues
}
