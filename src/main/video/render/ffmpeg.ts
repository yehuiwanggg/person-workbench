import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * FFmpeg 检测与导出。
 *
 * 不自动下载二进制：用户可能没装 FFmpeg，也可能有自己的版本；优先使用
 * 视频设置里的路径 / 环境变量 / 系统 PATH，找不到时由调用方给出可操作提示。
 */

export interface ExportOptions {
  width: number
  height: number
  fps: number
  /** x264 恒定质量；缺省 20。 */
  crf?: number
  /** x264 preset；缺省 veryfast。 */
  preset?: string
}

/** 画质相关的默认值集中在这里，导出各阶段保持一致。 */
const DEFAULT_CRF = 20
const DEFAULT_PRESET = 'veryfast'

/** 单次 FFmpeg 调用上报进度的回调（0–1）。 */
export interface ProgressSink {
  onProgress: (ratio: number) => void
  /** 本次调用处理的总时长，用来把 out_time 换算成比例。 */
  durationSec: number
}

export function resolveFfmpeg(preferred: string, extras: string[] = []): string | null {
  const candidates: string[] = []
  const add = (value: string | undefined): void => {
    const trimmed = value?.trim()
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed)
  }
  add(preferred)
  add(process.env.PERSON_WORKBENCH_FFMPEG)
  for (const extra of extras) add(extra)
  add(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  add('ffmpeg')
  for (const candidate of candidates) {
    if (candidate.includes('\\') || candidate.includes('/')) {
      if (!existsSync(candidate)) continue
    }
    const probe = spawnSync(candidate, ['-version'], {
      timeout: 6000,
      windowsHide: true,
      encoding: 'utf8',
    })
    if (!probe.error && probe.status === 0) return candidate
  }
  return null
}

function tail(value: string, max = 600): string {
  const text = value.trim()
  return text.length > max ? text.slice(text.length - max) : text
}

/**
 * 从 FFmpeg `-progress` 的输出片段里取最新进度。
 *
 * FFmpeg 每 ~0.5 秒写一批 `key=value` 行，其中 `out_time_ms` 实际单位是微秒
 * （历史命名，至今没改）。解析成 0–1 的比例，供进度条使用。
 * @returns 解析不到或时长无效时返回 null。
 */
export function parseFfmpegProgress(chunk: string, durationSec: number): number | null {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null
  const matches = [...chunk.matchAll(/out_time_ms=(\d+)/g)]
  if (!matches.length) return null
  const latest = Number(matches[matches.length - 1][1])
  if (!Number.isFinite(latest)) return null
  return Math.min(1, Math.max(0, latest / 1_000_000 / durationSec))
}

export function runFfmpeg(
  executable: string,
  args: string[],
  timeoutMs = 30 * 60 * 1000,
  signal?: AbortSignal,
  options: {
    cwd?: string
    /** 需要进度时传入：FFmpeg 会把 `-progress` 的输出写到 stdout。 */
    onProgress?: (ratio: number) => void
    /** 进度分母：成片总时长（秒）。 */
    durationSec?: number
  } = {},
): Promise<{ stderr: string }> {
  return new Promise((resolve, reject) => {
    const wantsProgress = typeof options.onProgress === 'function'
    // -progress 是输出选项，必须放在输出路径前面。
    const finalArgs = wantsProgress
      ? [...args.slice(0, -1), '-progress', 'pipe:1', '-nostats', args[args.length - 1]]
      : args
    const child = spawn(executable, finalArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.cwd ? { cwd: options.cwd } : {}),
    })
    let stderr = ''
    let stdout = ''
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      try { child.kill() } catch { /* 进程可能已退出 */ }
      finish(() => reject(new Error('导出已取消')))
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      finish(() => reject(new Error('FFmpeg 执行超时')))
    }, timeoutMs)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 40_000) stderr = stderr.slice(-20_000)
    })
    if (wantsProgress) {
      // FFmpeg 的 -progress 是 key=value 行流；out_time_ms 实际是微秒（历史命名）。
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
        if (stdout.length > 8000) stdout = stdout.slice(-4000)
        const ratio = parseFfmpegProgress(stdout, options.durationSec ?? 0)
        if (ratio === null) return
        try { options.onProgress?.(ratio) } catch { /* 进度回调不能影响导出 */ }
      })
    }
    child.on('error', (error) => {
      finish(() => reject(new Error(`启动 FFmpeg 失败：${error.message}`)))
    })
    child.on('close', (code) => {
      finish(() => {
        if (code === 0) resolve({ stderr })
        else reject(new Error(`FFmpeg 执行失败（退出码 ${String(code)}）：${tail(stderr)}`))
      })
    })
  })
}

/** 把一张 PNG 首帧编码成指定时长的视频，并统一到目标尺寸/帧率。 */
export async function encodeImageClip(
  ffmpegPath: string,
  imagePath: string,
  outputPath: string,
  durationSec: number,
  options: ExportOptions,
  signal?: AbortSignal,
): Promise<void> {
  const duration = Math.max(0.5, Math.min(60, Number(durationSec) || 3))
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-loop', '1', '-i', imagePath,
    '-t', duration.toFixed(2),
    '-vf', `scale=${options.width}:${options.height}:force_original_aspect_ratio=decrease,pad=${options.width}:${options.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${options.fps},format=yuv420p`,
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
    outputPath,
  ]
  await runFfmpeg(ffmpegPath, args, 10 * 60 * 1000, signal)
}

/**
 * 直接构造 filter_complex：每个输入先各自缩放/补边/统一帧率再 concat。
 * 这样不同 Provider 编码参数不一致的片段也能导出，不依赖 concat demuxer 对输入参数相同的要求。
 */
export function buildConcatArgs(
  inputs: string[],
  outputPath: string,
  options: ExportOptions,
): string[] {
  if (!inputs.length) throw new Error('没有可导出的镜头素材')
  const filters: string[] = []
  const labels: string[] = []
  inputs.forEach((_, index) => {
    filters.push(
      `[${index}:v]scale=${options.width}:${options.height}:force_original_aspect_ratio=decrease,` +
      `pad=${options.width}:${options.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${options.fps},format=yuv420p[v${index}]`,
    )
    labels.push(`[v${index}]`)
  })
  filters.push(`${labels.join('')}concat=n=${inputs.length}:v=1:a=0[outv]`)
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    ...inputs.flatMap((file) => ['-i', file]),
    '-filter_complex', filters.join(';'),
    '-map', '[outv]',
    '-an', '-c:v', 'libx264',
    '-preset', options.preset ?? DEFAULT_PRESET,
    '-crf', String(options.crf ?? DEFAULT_CRF),
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
    outputPath,
  ]
}

/** 顺序拼接镜头成片；MVP 先只输出视频轨。 */
export async function exportConcat(
  ffmpegPath: string,
  inputs: string[],
  outputPath: string,
  options: ExportOptions,
  progress?: ProgressSink,
  signal?: AbortSignal,
): Promise<void> {
  if (!inputs.length) throw new Error('没有可导出的镜头素材')
  const args = buildConcatArgs(inputs, outputPath, options)
  await runFfmpeg(ffmpegPath, args, 45 * 60 * 1000, signal, progress
    ? { onProgress: progress.onProgress, durationSec: progress.durationSec }
    : {})
}

/**
 * 把 SRT 烧进成片。
 *
 * 字幕文件名用「相对路径 + 工作目录」交给 FFmpeg：Windows 路径里的盘符冒号在
 * filter 参数里必须转义，写错就是一条难懂的 libass 报错；把 cwd 设成字幕所在目录、
 * 只传文件名可以完全绕开这层转义。
 *
 * @param srtName - 相对 `cwd` 的字幕文件名。
 * @param cwd - 字幕所在目录，同时作为 FFmpeg 工作目录。
 */
export interface SubtitleStyle {
  /** ASS 的 FontSize，libass 按 PlayRes 缩放，所以换画幅不用重设。 */
  fontSize: number
  /** 字幕离画面底部的距离。 */
  marginV: number
  /** 是否描边（深色背景上不开会糊）。 */
  outline: boolean
  /** 贴底（默认）还是贴顶；贴顶时 marginV 变成离顶距离。 */
  position?: 'bottom' | 'top'
  /** 水平对齐。 */
  align?: 'left' | 'center' | 'right'
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = { fontSize: 18, marginV: 24, outline: true }

/** 拼 `force_style` 参数。抽成纯函数，方便单测和界面预览同源。 */
export function subtitleForceStyle(style?: Partial<SubtitleStyle> | null): string {
  const fontSize = Math.min(48, Math.max(8, Math.round(style?.fontSize ?? DEFAULT_SUBTITLE_STYLE.fontSize)))
  const marginV = Math.min(200, Math.max(0, Math.round(style?.marginV ?? DEFAULT_SUBTITLE_STYLE.marginV)))
  const outline = style?.outline ?? DEFAULT_SUBTITLE_STYLE.outline
  // ASS 的 Alignment：1–3 贴底左/中/右，7–9 贴顶左/中/右。
  const column = style?.align === 'left' ? 1 : style?.align === 'right' ? 3 : 2
  const alignment = style?.position === 'top' ? column + 6 : column
  return [
    'FontName=Microsoft YaHei',
    `FontSize=${String(fontSize)}`,
    `Outline=${outline ? '1' : '0'}`,
    'Shadow=0',
    `MarginV=${String(marginV)}`,
    `Alignment=${String(alignment)}`,
  ].join(',')
}

export async function burnSubtitles(
  ffmpegPath: string,
  videoPath: string,
  srtName: string,
  outputPath: string,
  options: ExportOptions & { cwd: string } & {
    progress?: ProgressSink
    signal?: AbortSignal
    /** 字幕样式；不传时用下面这组默认值（和早期版本一致）。 */
    subtitleStyle?: SubtitleStyle
  },
): Promise<void> {
  const style = subtitleForceStyle(options.subtitleStyle)
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', videoPath,
    '-vf', `subtitles='${srtName.replace(/'/g, "'\\''")}':force_style='${style}'`,
    // 只重编码画面：配音已经在上一步合进去了，这里不能把音轨丢掉。
    '-c:a', 'copy',
    '-c:v', 'libx264',
    '-preset', options.preset ?? DEFAULT_PRESET,
    '-crf', String(options.crf ?? DEFAULT_CRF),
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
    outputPath,
  ]
  await runFfmpeg(ffmpegPath, args, 45 * 60 * 1000, options.signal, {
    cwd: options.cwd,
    ...(options.progress
      ? { onProgress: options.progress.onProgress, durationSec: options.progress.durationSec }
      : {}),
  })
}

/**
 * 把各镜配音拼成一条与成片等长的音轨。
 *
 * 每一段先对齐到该镜的时长：配音短了补静音、长了截断，这样音画始终对得上；
 * 没有配音的镜头补等长静音，不会把后面的配音整体提前。
 */
export async function buildVoiceTrack(
  ffmpegPath: string,
  segments: Array<{ voicePath: string | null; durationSec: number }>,
  outputPath: string,
  tempDir: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!segments.length) throw new Error('没有可用的配音片段')
  const files: string[] = []
  for (const [index, segment] of segments.entries()) {
    const target = join(tempDir, `voice-${String(index + 1).padStart(2, '0')}.wav`)
    const duration = Math.max(0.2, segment.durationSec).toFixed(3)
    const args = segment.voicePath
      ? [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-i', segment.voicePath,
          // apad 无限补静音，交给 -t 截到镜头时长：老版本 FFmpeg 也认这两个参数。
          '-af', 'apad', '-ac', '1', '-ar', '44100', '-t', duration,
          target,
        ]
      : [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono',
          '-t', duration, '-ac', '1', '-ar', '44100',
          target,
        ]
    await runFfmpeg(ffmpegPath, args, 5 * 60 * 1000, signal)
    files.push(target)
  }
  const listPath = join(tempDir, 'voice-list.txt')
  const listBody = files.map((file) => `file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n')
  await writeFile(listPath, `${listBody}\n`, 'utf8')
  await runFfmpeg(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-c:a', 'pcm_s16le',
    outputPath,
  ], 10 * 60 * 1000, signal)
}

/**
 * 把旁白和配乐混成一条最终音轨。
 *
 * 老版本 FFmpeg 的 amix 会按输入数自动衰减（两个输入各减半），所以先把两路
 * 各乘 2 再混，混完正好回到原音量；配乐再按 `musicVolume` 额外压低。
 * 只有一路时直接转码/调音量，不做混音。
 */
export async function buildAudioMix(
  ffmpegPath: string,
  input: { voicePath: string | null; musicPath: string | null; musicVolume: number; durationSec: number },
  outputPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const volume = Math.min(1, Math.max(0, Number.isFinite(input.musicVolume) ? input.musicVolume : 0.4))
  const duration = Math.max(0.2, input.durationSec).toFixed(3)
  if (input.voicePath && input.musicPath) {
    const filter = [
      '[0:a]volume=2[voice]',
      `[1:a]volume=${(volume * 2).toFixed(3)}[music]`,
      '[voice][music]amix=inputs=2:duration=first[out]',
    ].join(',')
    await runFfmpeg(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', input.voicePath,
      '-i', input.musicPath,
      '-filter_complex', filter,
      '-map', '[out]', '-ac', '1', '-ar', '44100', '-t', duration,
      outputPath,
    ], 10 * 60 * 1000, signal)
    return
  }
  if (input.musicPath) {
    await runFfmpeg(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', input.musicPath,
      '-af', `volume=${volume.toFixed(3)},apad`,
      '-ac', '1', '-ar', '44100', '-t', duration,
      outputPath,
    ], 10 * 60 * 1000, signal)
    return
  }
  if (input.voicePath) {
    await runFfmpeg(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', input.voicePath,
      '-af', 'apad', '-ac', '1', '-ar', '44100', '-t', duration,
      outputPath,
    ], 10 * 60 * 1000, signal)
    return
  }
  throw new Error('没有可混合的音轨')
}

/** 把音轨合进成片；画面直接拷贝，不重新编码。 */
export async function muxAudio(
  ffmpegPath: string,
  videoPath: string,
  audioPath: string,
  outputPath: string,
  audioKbps = 128,
  signal?: AbortSignal,
): Promise<void> {
  await runFfmpeg(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', videoPath,
    '-i', audioPath,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', `${Math.min(320, Math.max(64, Math.round(audioKbps)))}k`,
    '-shortest', '-movflags', '+faststart',
    outputPath,
  ], 30 * 60 * 1000, signal)
}

/**
 * 从成片里抽一帧当封面。
 * @param atSec 取第几秒的帧；默认 1 秒，避开开头的黑场/淡入。
 */
export async function extractCover(
  ffmpegPath: string,
  videoPath: string,
  outputPath: string,
  atSec = 1,
  signal?: AbortSignal,
): Promise<void> {
  await runFfmpeg(ffmpegPath, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-ss', Math.max(0, atSec).toFixed(2),
    '-i', videoPath,
    '-frames:v', '1', '-q:v', '2',
    outputPath,
  ], 60 * 1000, signal)
}
