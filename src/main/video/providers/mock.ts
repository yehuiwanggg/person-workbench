import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderPosterPng } from '../render/poster'
import { encodeImageClip, resolveFfmpeg } from '../render/ffmpeg'
import type { ProviderRuntimeConfig, VideoGenerationContext, VideoGenerationInput, VideoGenerationResult, VideoProviderAdapter } from './types'

/**
 * 内置本地演示 Provider：不依赖任何网络/模型，生成一张占位 PNG；如果本机
 * 有 FFmpeg，再把它编码成指定时长的视频，用于在未配置真实模型时走通全流程。
 */
export const mockProvider: VideoProviderAdapter = {
  id: 'mock',
  capability: 'video',

  async test() {
    return { ok: true, message: '内置本地演示可用，无需配置' }
  },

  async generate(
    input: VideoGenerationInput,
    config: ProviderRuntimeConfig,
    context: VideoGenerationContext,
  ): Promise<VideoGenerationResult> {
    context.onProgress(0.1, '生成本地占位首帧')
    const seed = input.seed
    const png = renderPosterPng(input.width, input.height, seed)
    const imagePath = join(context.tempDir, `${input.shotId}-${Date.now()}.png`)
    await writeFile(imagePath, png)
    context.onProgress(0.35, '已生成首帧，等待 FFmpeg')
    const ffmpeg = config.ffmpegPath && existsSync(config.ffmpegPath)
      ? resolveFfmpeg(config.ffmpegPath)
      : resolveFfmpeg('')
    if (!ffmpeg) {
      context.onProgress(1, '仅生成预览帧（未找到 FFmpeg）')
      return {
        kind: 'image',
        filePath: imagePath,
        previewPath: imagePath,
        ext: 'png',
        cost: 0,
      }
    }
    const videoPath = join(context.tempDir, `${input.shotId}-${Date.now()}.mp4`)
    await encodeImageClip(ffmpeg, imagePath, videoPath, input.durationSec, {
      width: input.width,
      height: input.height,
      fps: 30,
    })
    context.onProgress(1, '本地演示片段已生成')
    return {
      kind: 'video',
      filePath: videoPath,
      previewPath: imagePath,
      ext: 'mp4',
      cost: 0,
    }
  },
}
