import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  downloadBuffer,
  joinUrl,
  ProviderError,
  readJsonResponse,
  requestSignal,
  throwIfAborted,
  wait,
} from '../http'
import type {
  ProviderRuntimeConfig,
  VideoGenerationContext,
  VideoGenerationInput,
  VideoGenerationResult,
  VideoProviderAdapter,
} from './types'

/**
 * 即梦 Seedance（火山方舟 Ark 视频生成任务接口）。
 *
 * 不同账号可用的模型版本不同，model 在「模型」页可改；生成参数通过文本
 * 指令里的 --ratio/--resolution/--duration 传入，兼容 Ark 的
 * /api/v3/contents/generations/tasks 接口。若实际接口版本有变化，错误会
 * 以可读消息返回，便于调整 baseUrl/模型名。
 */

interface ArkTaskResponse {
  id?: string
  status?: string
  content?: { video_url?: string } | Array<{ video_url?: string; type?: string }>
  error?: { message?: string; code?: string | number } | string
  message?: string
}

function apiKeyOf(config: ProviderRuntimeConfig): string {
  const key = config.secrets.apiKey?.trim() ?? ''
  if (!key) throw new ProviderError('即梦 Seedance 未配置 API Key，请在「模型」页填写')
  return key
}

function arkDuration(seconds: number): string {
  return seconds >= 7.5 ? '10' : '5'
}

function resolutionLabel(resolution: string): string {
  return /1080/i.test(resolution) ? '1080p' : '720p'
}

function errorText(data: ArkTaskResponse): string {
  if (typeof data.error === 'string') return data.error
  if (data.error && typeof data.error === 'object' && data.error.message) return data.error.message
  return data.message ?? ''
}

function videoUrlOf(data: ArkTaskResponse): string {
  if (Array.isArray(data.content)) {
    const found = data.content.find((item) => typeof item?.video_url === 'string' && item.video_url)
    return found?.video_url ?? ''
  }
  return typeof data.content?.video_url === 'string' ? data.content.video_url : ''
}

export const jimengProvider: VideoProviderAdapter = {
  id: 'jimeng',
  capability: 'video',

  async test(config) {
    if (!config.baseUrl.trim()) return { ok: false, message: '请填写方舟 API 地址' }
    try {
      const apiKey = apiKeyOf(config)
      const response = await fetch(
        joinUrl(config.baseUrl, '/contents/generations/tasks?page_num=1&page_size=1'),
        {
          headers: { authorization: `Bearer ${apiKey}` },
          signal: requestSignal(undefined, 8000),
        },
      )
      const data = await readJsonResponse<ArkTaskResponse>(response, '即梦 Seedance')
      if (errorText(data) && !data.id) return { ok: false, message: `即梦 Seedance：${errorText(data)}` }
      return { ok: true, message: '即梦 Seedance 鉴权成功 · 接口可用' }
    } catch (error) {
      return { ok: false, message: `即梦 Seedance 连接失败：${error instanceof Error ? error.message : String(error)}` }
    }
  },

  async generate(
    input: VideoGenerationInput,
    config: ProviderRuntimeConfig,
    context: VideoGenerationContext,
  ): Promise<VideoGenerationResult> {
    if (!config.baseUrl.trim()) throw new ProviderError('未填写方舟 API 地址')
    const apiKey = apiKeyOf(config)
    const model = config.model.trim() || 'doubao-seedance-1-0-pro-250528'
    const duration = arkDuration(input.durationSec)
    const prompt = `${input.prompt}${input.negativePrompt ? `\n避免：${input.negativePrompt}` : ''}\n--ratio ${input.aspect} --resolution ${resolutionLabel(input.resolution)} --duration ${duration}`
    context.onProgress(0.05, '提交即梦任务')
    const submitResponse = await fetch(joinUrl(config.baseUrl, '/contents/generations/tasks'), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        content: [{ type: 'text', text: prompt }],
      }),
      signal: requestSignal(context.signal, 30_000),
    })
    const submitted = await readJsonResponse<ArkTaskResponse>(submitResponse, '即梦 Seedance')
    if (errorText(submitted) && !submitted.id) {
      throw new ProviderError(`即梦 Seedance 拒绝了任务：${errorText(submitted)}`)
    }
    if (!submitted.id) throw new ProviderError('即梦 Seedance 未返回任务 id')
    const taskId = submitted.id
    const startedAt = Date.now()
    const timeoutMs = 30 * 60 * 1000
    let videoUrl = ''
    for (;;) {
      throwIfAborted(context.signal)
      if (Date.now() - startedAt > timeoutMs) throw new ProviderError('即梦 Seedance 生成超时（30 分钟）')
      await wait(config.pollIntervalMs ?? 3000, context.signal)
      throwIfAborted(context.signal)
      const pollResponse = await fetch(
        joinUrl(config.baseUrl, `/contents/generations/tasks/${encodeURIComponent(taskId)}`),
        {
          headers: { authorization: `Bearer ${apiKey}` },
          signal: requestSignal(context.signal, 20_000),
        },
      )
      const polled = await readJsonResponse<ArkTaskResponse>(pollResponse, '即梦 Seedance')
      const status = (polled.status ?? '').toLowerCase()
      if (status === 'succeeded' || status === 'success') {
        videoUrl = videoUrlOf(polled)
        if (!videoUrl) throw new ProviderError('即梦 Seedance 任务成功但没有返回视频地址')
        break
      }
      if (status === 'failed' || status === 'cancelled' || status === 'error') {
        throw new ProviderError(`即梦 Seedance 生成失败：${errorText(polled) || status}`)
      }
      const elapsed = Date.now() - startedAt
      context.onProgress(Math.min(0.9, 0.15 + (elapsed / 180_000) * 0.7), `即梦任务进行中（${status || 'running'}）`)
    }
    context.onProgress(0.94, '下载即梦视频')
    const downloaded = await downloadBuffer(videoUrl, context.signal, 300_000)
    const filePath = join(context.tempDir, `${input.shotId}-${Date.now()}.mp4`)
    await writeFile(filePath, downloaded.bytes)
    context.onProgress(1, '即梦片段已生成')
    return {
      kind: 'video',
      filePath,
      ext: 'mp4',
      cost: Math.round(config.pricing.amount * (Number(duration) / 5) * 100) / 100,
      remoteTaskId: taskId,
    }
  },
}
