import { runFfmpeg } from './render/ffmpeg'

/**
 * 本地背景音乐合成。
 *
 * 不接云音乐 Provider：先用 FFmpeg 的合成音源做一条「够用的底噪音乐」——
 * 几个正弦音叠成和弦、加一点粉噪空气感、慢速颤音和淡入淡出。质量谈不上配乐，
 * 但能让「脚本 → 分镜 → 画面 → 配音 → 配乐 → 成片」这条链路在没有任何账号的
 * 机器上完整跑通；后续接真 Provider 时替换本文件即可，导出侧不用动。
 */

export type MusicMood = 'calm' | 'warm' | 'upbeat'

interface MoodPreset {
  label: string
  /** 三个频率叠成的大三和弦/五度。 */
  tones: [number, number, number]
  tremoloHz: number
  tremoloDepth: number
  lowpass: number
}

const MOODS: Record<MusicMood, MoodPreset> = {
  // A3 + E4 + A4：安静的五度，适合口播/产品。
  calm: { label: '舒缓', tones: [220, 330, 440], tremoloHz: 0.12, tremoloDepth: 0.35, lowpass: 1400 },
  // G3 + D4 + G4：低一点的暖色。
  warm: { label: '温暖', tones: [196, 293.66, 392], tremoloHz: 0.16, tremoloDepth: 0.3, lowpass: 1200 },
  // C4 + G4 + C5：亮一些、颤音快一点。
  upbeat: { label: '轻快', tones: [261.63, 392, 523.25], tremoloHz: 0.5, tremoloDepth: 0.4, lowpass: 1800 },
}

export function isMusicMood(value: unknown): value is MusicMood {
  return value === 'calm' || value === 'warm' || value === 'upbeat'
}

export function musicMoodLabel(mood: MusicMood): string {
  return MOODS[mood].label
}

/**
 * 合成一段背景音乐。
 * @param durationSec 目标时长，会限制在 3–600 秒。
 */
export async function synthesizeMusic(
  ffmpegPath: string,
  outputPath: string,
  durationSec: number,
  mood: MusicMood = 'calm',
  signal?: AbortSignal,
): Promise<{ durationSec: number; mood: MusicMood }> {
  const preset = MOODS[mood]
  const duration = Math.min(600, Math.max(3, Number.isFinite(durationSec) ? durationSec : 30))
  const tail = Math.min(2.5, duration / 4)
  // 三路音源各压一次音量再混：老版本 amix 会按输入数自动衰减，混完再提回来。
  const filter = [
    '[0:a]volume=0.9[a]',
    '[1:a]volume=0.6[b]',
    '[2:a]volume=0.12[c]',
    '[a][b][c]amix=inputs=3:duration=longest',
    `tremolo=f=${preset.tremoloHz}:d=${preset.tremoloDepth}`,
    `lowpass=f=${preset.lowpass}`,
    'volume=2.0',
    `afade=t=in:st=0:d=${tail.toFixed(2)}`,
    `afade=t=out:st=${(duration - tail).toFixed(2)}:d=${tail.toFixed(2)}`,
    'aresample=44100[out]',
  ].join(',')
  await runFfmpeg(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${preset.tones[0]}:sample_rate=44100:duration=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${preset.tones[1]}:sample_rate=44100:duration=${duration}`,
    '-f', 'lavfi', '-i', `anoisesrc=color=pink:sample_rate=44100:duration=${duration}:amplitude=0.15`,
    '-filter_complex', filter,
    '-map', '[out]', '-ac', '1', '-ar', '44100',
    outputPath,
  ], 5 * 60 * 1000, signal)
  return { durationSec: duration, mood }
}
