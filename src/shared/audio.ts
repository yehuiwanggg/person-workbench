import type { VideoShot } from './video'

/**
 * 配音相关的纯函数：读 WAV 时长、排配音段。
 *
 * 配音文件是本地 TTS 生成的 PCM WAV，头部就带采样率和字节率，不需要再起一次
 * FFmpeg 去探测；这段逻辑放在 shared 里，不依赖 Electron 就能测。
 */

export interface WavInfo {
  durationSec: number
  sampleRate: number
  channels: number
  bitsPerSample: number
}

const ascii = (bytes: Uint8Array, offset: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(offset, offset + length))

/**
 * 解析 WAV 头，返回时长和格式。
 * @returns 不是 PCM WAV 时返回 null。
 */
export function wavInfo(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 44) return null
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let sampleRate = 0
  let channels = 0
  let bitsPerSample = 0
  let byteRate = 0
  let dataSize = -1
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      byteRate = view.getUint32(body + 8, true)
      bitsPerSample = view.getUint16(body + 14, true)
    } else if (id === 'data') {
      // 有些写入器在流式输出时把 data size 写成 0 或超过实际长度，按实际剩余字节收敛。
      dataSize = Math.min(size, bytes.length - body)
    }
    offset = body + size + (size % 2)
    if (dataSize >= 0 && sampleRate > 0) break
  }
  if (!sampleRate || !channels || dataSize <= 0) return null
  const rate = byteRate > 0 ? byteRate : sampleRate * channels * Math.max(1, bitsPerSample / 8)
  if (!rate) return null
  return {
    durationSec: Math.round((dataSize / rate) * 1000) / 1000,
    sampleRate,
    channels,
    bitsPerSample,
  }
}

export interface VoiceSegmentPlan {
  /** 分镜在成片里的顺序（1 起）。 */
  index: number
  /** 该镜在成片里占的时长；配音按这个长度截断或补静音。 */
  durationSec: number
  /** 已生成的配音文件（相对 assets/）；没有就是 null，导出时按静音填。 */
  voiceFile: string | null
  /** 配音实际时长，用于提示「配音比镜头长」。 */
  voiceDurationSec: number
}

/**
 * 排出导出的配音时间轴：只处理已完成镜头，顺序与合成时一致。
 * 没有配音的镜头照样占一条，导出时用等长静音补，保证音画对位。
 */
export function planVoiceSegments(
  shots: readonly Pick<VideoShot, 'index' | 'durationSec' | 'voiceFile' | 'voiceDurationSec' | 'status'>[],
): VoiceSegmentPlan[] {
  return shots
    .filter((shot) => shot.status === 'done')
    .sort((left, right) => left.index - right.index)
    .map((shot) => ({
      index: shot.index,
      durationSec: Math.max(0.2, Number.isFinite(shot.durationSec) ? shot.durationSec : 3),
      voiceFile: shot.voiceFile && shot.voiceFile !== '' ? shot.voiceFile : null,
      voiceDurationSec: Number.isFinite(shot.voiceDurationSec) ? Math.max(0, shot.voiceDurationSec) : 0,
    }))
}

/** 配音比镜头长、导出时会被截断的镜头。 */
export function overflowShots(segments: readonly VoiceSegmentPlan[]): VoiceSegmentPlan[] {
  return segments.filter((segment) => segment.voiceFile !== null && segment.voiceDurationSec > segment.durationSec + 0.05)
}

/**
 * 配乐该做多长。
 *
 * 优先按已完成镜头的总时长来，成片多长音乐就多长；一镜都没有时退回项目目标时长，
 * 免得用户先在「音乐」节点点生成却拿到一条 0 秒的音轨。
 */
export function musicTrackSeconds(
  shots: readonly Pick<VideoShot, 'durationSec' | 'status'>[],
  fallbackSeconds: number,
): number {
  const total = shots
    .filter((shot) => shot.status === 'done')
    .reduce((sum, shot) => sum + (Number.isFinite(shot.durationSec) ? Math.max(0, shot.durationSec) : 0), 0)
  const value = total > 0 ? total : Number.isFinite(fallbackSeconds) ? fallbackSeconds : 30
  return Math.min(600, Math.max(3, Math.round(value * 10) / 10))
}
