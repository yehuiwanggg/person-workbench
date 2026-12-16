import { shotVoiceOverflow } from './video'

/**
 * 一键成片的「排期」：决定这次要点哪些步骤、哪些镜头能跳过、哪些要先修。
 *
 * 抽成纯函数是为了让「跳过规则」可测——这类判断写在服务里只能靠真机跑一遍才知道
 * 对不对，而它恰好是用户最容易困惑的部分（「为什么它又给我重生成了一遍？」）。
 */

export interface PipelinePlanShot {
  id: string
  index: number
  status: 'idle' | 'queued' | 'running' | 'done' | 'error'
  locked: boolean
  assetFile: string | null
  voiceFile: string | null
  subtitle: string
  durationSec: number
  voiceDurationSec: number
}

export interface PipelinePlanInput {
  shots: readonly PipelinePlanShot[]
  /** 项目里已经生成过配乐。 */
  hasMusic: boolean
  /** 至少要有一条字幕文本才值得整理字幕。 */
  hasSubtitleText: boolean
}

export interface PipelinePlan {
  /** 需要生成画面的镜头序号（从 1 开始，给提示文案用）。 */
  images: number[]
  /** 需要配音的镜头序号。 */
  voice: number[]
  /** 需要重新生成的配乐。 */
  music: boolean
  /** 需要重新整理的字幕。 */
  subtitles: boolean
  /** 旁白超出镜头时长、建议先「按旁白对齐」的镜头序号。 */
  overflow: number[]
  /** 已经被锁定的镜头序号（不会重生成，提示里说明一下）。 */
  locked: number[]
  /** 给用户看的一句话摘要。 */
  notes: string[]
}

export function planPipeline(input: PipelinePlanInput): PipelinePlan {
  const images: number[] = []
  const voice: number[] = []
  const overflow: number[] = []
  const locked: number[] = []
  const notes: string[] = []

  for (const shot of input.shots) {
    if (shot.locked) {
      locked.push(shot.index)
      // 锁定的镜头除非还没有素材，否则一律不动。
      if (shot.status !== 'done' && !shot.assetFile) images.push(shot.index)
    } else if (shot.status === 'idle' || shot.status === 'error') {
      images.push(shot.index)
    }
    // 有旁白文案但还没有音频的镜头都要配音——不管它现在是不是还没生成画面。
    const hasNarration = shot.subtitle.trim().length > 0 || shot.voiceFile !== null
    if (hasNarration && !shot.voiceFile) voice.push(shot.index)
    if (shotVoiceOverflow(shot)) overflow.push(shot.index)
  }

  const music = !input.hasMusic
  const subtitles = input.hasSubtitleText

  if (images.length) notes.push(`先生成 ${String(images.length)} 镜画面`)
  else notes.push('画面都齐了，跳过生成')
  if (voice.length) notes.push(`${String(voice.length)} 镜需要配音`)
  else notes.push('配音用现有的')
  if (music) notes.push('生成配乐')
  if (overflow.length) notes.push(`${String(overflow.length)} 镜旁白超出时长，导出前会先按旁白对齐`)
  if (locked.length) notes.push(`${String(locked.length)} 镜已锁定，不会重生成`)

  return { images, voice, music, subtitles, overflow, locked, notes }
}
