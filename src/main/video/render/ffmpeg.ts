import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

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

export function runFfmpeg(
  executable: string,
  args: string[],
  timeoutMs = 30 * 60 * 1000,
  signal?: AbortSignal,
  options: { cwd?: string } = {},
): Promise<{ stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.cwd ? { cwd: options.cwd } : {}),
    })
    let stderr = ''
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
  await runFfmpeg(ffmpegPath, args, 10 * 60 * 1000)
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
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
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
): Promise<void> {
  if (!inputs.length) throw new Error('没有可导出的镜头素材')
  const args = buildConcatArgs(inputs, outputPath, options)
  await runFfmpeg(ffmpegPath, args, 45 * 60 * 1000)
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
export async function burnSubtitles(
  ffmpegPath: string,
  videoPath: string,
  srtName: string,
  outputPath: string,
  options: ExportOptions & { cwd: string },
): Promise<void> {
  const style = [
    'FontName=Microsoft YaHei',
    'FontSize=18',
    'Outline=1',
    'Shadow=0',
    'MarginV=24',
    'Alignment=2',
  ].join(',')
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', videoPath,
    '-vf', `subtitles='${srtName.replace(/'/g, "'\\''")}':force_style='${style}'`,
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-movflags', '+faststart', '-pix_fmt', 'yuv420p',
    outputPath,
  ]
  await runFfmpeg(ffmpegPath, args, 45 * 60 * 1000, undefined, { cwd: options.cwd })
}
