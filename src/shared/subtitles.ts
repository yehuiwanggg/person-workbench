import type { VideoShot } from './video'

/**
 * 字幕轨（SRT）的纯函数部分。
 *
 * 分镜本身已经带 `subtitle`（生成分镜时默认等于旁白），导出时按「已完成镜头」
 * 的顺序和时长拼成一条字幕轨：既可当 sidecar .srt 给外部工具用，也能被 FFmpeg
 * 直接烧进成片。单独放在 shared 里是为了不依赖 Electron 就能测。
 */

/** 一条字幕最多留这么多字符，超出截断，避免一行字幕糊满整个画面。 */
const MAX_LINE = 60

/**
 * 取一条分镜该显示的字幕文本：字幕 → 旁白，压成单行。
 * 不拿分镜标题兜底：标题是结构标签（「开场环境与氛围」），当字幕显示在成片里很怪。
 * @returns 没有可用文本时返回空串。
 */
export function subtitleTextOf(shot: Pick<VideoShot, 'subtitle' | 'narration' | 'title'>): string {
  const source = shot.subtitle || shot.narration || ''
  const single = source.replace(/\s+/g, ' ').trim()
  if (!single) return ''
  return single.length > MAX_LINE ? `${single.slice(0, MAX_LINE - 1)}…` : single
}

/** SRT 时间戳：`HH:MM:SS,mmm`。 */
export function srtTimestamp(totalMs: number): string {
  const clamped = Math.max(0, Math.round(totalMs))
  const hours = Math.floor(clamped / 3_600_000)
  const minutes = Math.floor((clamped % 3_600_000) / 60_000)
  const seconds = Math.floor((clamped % 60_000) / 1000)
  const millis = clamped % 1000
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)},${pad(millis, 3)}`
}

export interface SubtitleCue {
  index: number
  startMs: number
  endMs: number
  text: string
}

/**
 * 按镜头顺序和时长排出字幕条。
 *
 * 只处理传入的镜头（导出时传「已完成且有素材」的那批），时长取 `durationSec`，
 * 与合成时的单镜时长一致；没有文本的镜头只推进时间轴，不产生字幕条。
 */
export function subtitleCues(shots: readonly Pick<VideoShot, 'subtitle' | 'narration' | 'title' | 'durationSec'>[]): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  let cursor = 0
  for (const shot of shots) {
    const seconds = Number.isFinite(shot.durationSec) ? Math.max(0.2, shot.durationSec) : 3
    const durationMs = Math.round(seconds * 1000)
    const text = subtitleTextOf(shot)
    if (text) {
      cues.push({ index: cues.length + 1, startMs: cursor, endMs: cursor + durationMs, text })
    }
    cursor += durationMs
  }
  return cues
}

/** 生成 SRT 文本；没有可用字幕时返回空串。 */
export function buildSrt(shots: readonly Pick<VideoShot, 'subtitle' | 'narration' | 'title' | 'durationSec'>[]): string {
  const cues = subtitleCues(shots)
  if (!cues.length) return ''
  const blocks = cues.map((cue) =>
    `${cue.index}\n${srtTimestamp(cue.startMs)} --> ${srtTimestamp(cue.endMs)}\n${cue.text}\n`,
  )
  return blocks.join('\n')
}
