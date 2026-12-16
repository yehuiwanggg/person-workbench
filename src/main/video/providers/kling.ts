import { createHmac } from 'node:crypto'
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
 * 可灵 AI（Kling）文本生成视频适配器。
 *
 * 鉴权按官方开发者接口：Access Key 作为 JWT 的 iss，Secret Key 做 HS256 签名，
 * 有效期 30 分钟；请求体/轮询结构可能与新版本有差异，所以 baseUrl、模型名
 * 都允许在「模型」页修改，接口错误会原样截断展示便于排查。
 */

interface KlingEnvelope<T> {
  code?: number
  message?: string
  msg?: string
  data?: T
}

interface KlingSubmitData {
  task_id?: string
  task_status?: string
}

interface KlingTaskData {
  task_id?: string
  task_status?: string
  task_status_msg?: string
  task_result?: {
    videos?: Array<{ url?: string; duration?: string }>
  }
}

function base64Url(value: string | Buffer): string {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
  return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function klingJwt(accessKey: string, secretKey: string, now = Date.now()): string {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64Url(JSON.stringify({
    iss: accessKey,
    nbf: Math.floor(now / 1000) - 5,
    exp: Math.floor(now / 1000) + 1800,
  }))
  const signature = createHmac('sha256', secretKey)
    .update(`${header}.${payload}`)
    .digest()
  return `${header}.${payload}.${base64Url(signature)}`
}

function credentialsOf(config: ProviderRuntimeConfig): { accessKey: string; secretKey: string } {
  const accessKey = config.secrets.accessKey?.trim() ?? ''
  const secretKey = config.secrets.secretKey?.trim() ?? ''
  if (!accessKey || !secretKey) {
    throw new ProviderError('可灵 AI 未配置完整：请在「模型」页填写 Access Key 与 Secret Key')
  }
  return { accessKey, secretKey }
}

function klingDuration(seconds: number): '5' | '10' {
  return seconds >= 7.5 ? '10' : '5'
}

function errorFromEnvelope<T>(data: KlingEnvelope<T>, label: string): void {
  if (typeof data.code === 'number' && data.code !== 0) {
    throw new ProviderError(`${label}：${data.message || data.msg || `错误码 ${data.code}`}`.slice(0, 220))
  }
}

export const klingProvider: VideoProviderAdapter = {
  id: 'kling',
  capability: 'video',

  async test(config) {
    if (!config.baseUrl.trim()) return { ok: false, message: '请填写可灵 API 地址' }
    try {
      const { accessKey, secretKey } = credentialsOf(config)
      const response = await fetch(
        joinUrl(config.baseUrl, '/v1/videos/text2video?pageNum=1&pageSize=1'),
        {
          headers: { authorization: `Bearer ${klingJwt(accessKey, secretKey)}` },
          signal: requestSignal(undefined, 8000),
        },
      )
      const data = await readJsonResponse<KlingEnvelope<unknown>>(response, '可灵 AI')
      errorFromEnvelope(data, '可灵 AI')
      return { ok: true, message: '可灵 AI 鉴权成功 · 接口可用' }
    } catch (error) {
      return { ok: false, message: `可灵 AI 连接失败：${error instanceof Error ? error.message : String(error)}` }
    }
  },

  async generate(
    input: VideoGenerationInput,
    config: ProviderRuntimeConfig,
    context: VideoGenerationContext,
  ): Promise<VideoGenerationResult> {
    if (!config.baseUrl.trim()) throw new ProviderError('未填写可灵 API 地址')
    const { accessKey, secretKey } = credentialsOf(config)
    const token = klingJwt(accessKey, secretKey)
    const duration = klingDuration(input.durationSec)
    context.onProgress(0.05, '提交可灵任务')
    const submitResponse = await fetch(joinUrl(config.baseUrl, '/v1/videos/text2video'), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model_name: config.model.trim() || 'kling-v1-6',
        prompt: input.prompt,
        negative_prompt: input.negativePrompt,
        cfg_scale: 0.5,
        mode: 'std',
        duration,
        aspect_ratio: input.aspect,
      }),
      signal: requestSignal(context.signal, 30_000),
    })
    const submitted = await readJsonResponse<KlingEnvelope<KlingSubmitData>>(submitResponse, '可灵 AI')
    errorFromEnvelope(submitted, '可灵 AI')
    const taskId = submitted.data?.task_id
    if (!taskId) throw new ProviderError('可灵 AI 未返回 task_id')
    const startedAt = Date.now()
    const timeoutMs = 30 * 60 * 1000
    let videoUrl = ''
    for (;;) {
      throwIfAborted(context.signal)
      if (Date.now() - startedAt > timeoutMs) throw new ProviderError('可灵 AI 生成超时（30 分钟）')
      await wait(config.pollIntervalMs ?? 3000, context.signal)
      throwIfAborted(context.signal)
      const pollResponse = await fetch(
        joinUrl(config.baseUrl, `/v1/videos/text2video/${encodeURIComponent(taskId)}`),
        {
          headers: { authorization: `Bearer ${token}` },
          signal: requestSignal(context.signal, 20_000),
        },
      )
      const polled = await readJsonResponse<KlingEnvelope<KlingTaskData>>(pollResponse, '可灵 AI')
      errorFromEnvelope(polled, '可灵 AI')
      const status = polled.data?.task_status ?? ''
      if (status === 'succeed') {
        videoUrl = polled.data?.task_result?.videos?.[0]?.url ?? ''
        if (!videoUrl) throw new ProviderError('可灵 AI 任务成功但没有返回视频地址')
        break
      }
      if (status === 'failed') {
        throw new ProviderError(`可灵 AI 生成失败：${polled.data?.task_status_msg || '未知原因'}`)
      }
      const elapsed = Date.now() - startedAt
      context.onProgress(Math.min(0.9, 0.15 + (elapsed / 180_000) * 0.7), `可灵任务进行中（${status || 'processing'}）`)
    }
    context.onProgress(0.94, '下载可灵视频')
    const downloaded = await downloadBuffer(videoUrl, context.signal, 300_000)
    const filePath = join(context.tempDir, `${input.shotId}-${Date.now()}.mp4`)
    await writeFile(filePath, downloaded.bytes)
    context.onProgress(1, '可灵片段已生成')
    return {
      kind: 'video',
      filePath,
      ext: 'mp4',
      cost: Math.round(config.pricing.amount * (Number(duration) / 5) * 100) / 100,
      remoteTaskId: taskId,
    }
  },
}
