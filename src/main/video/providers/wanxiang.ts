import {
  downloadBuffer,
  joinUrl,
  ProviderError,
  readJsonResponse,
  requestSignal,
  throwIfAborted,
  wait,
  trimBaseUrl,
} from '../http'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ProviderRuntimeConfig,
  VideoGenerationContext,
  VideoGenerationInput,
  VideoGenerationResult,
  VideoProviderAdapter,
} from './types'

const DEFAULT_MODEL = 'wan3.0-video'
const DEFAULT_BASE = 'https://token-plan.cn-beijing.maas.aliyuncs.com'

type UnknownRecord = Record<string, unknown>

interface TokenPlanTaskOutput {
  task_id?: string
  task_status?: string
  video_url?: string
  code?: string
  message?: string
}

interface TokenPlanResponse {
  output?: TokenPlanTaskOutput
  code?: string
  message?: string
}

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function tokenPlanBase(baseUrl: string): string {
  const trimmed = trimBaseUrl(baseUrl || DEFAULT_BASE)
  return trimmed.replace(/\/api\/v1$/i, '')
}

export function tokenPlanModel(model: string): string {
  const trimmed = model.trim()
  return trimmed || DEFAULT_MODEL
}

/** Token Plan 视频生成文档对 HappyHorse 文生视频给出的通用参数：3–15 秒。 */
function tokenPlanDuration(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 5
  return Math.min(15, Math.max(3, Math.round(seconds)))
}

/**
 * Token Plan 异步视频请求体。
 * 官方示例只使用 model / input.prompt / parameters.{resolution,ratio,duration}；
 * 不同模型（wan3.0-video、happyhorse-1.1-t2v、happywan 等）的可选参数不同，
 * 这里保持最小兼容集合，避免给某个模型传入它不认识的字段导致 400。
 */
export function buildTokenPlanVideoRequest(input: VideoGenerationInput, model: string): UnknownRecord {
  return {
    model: tokenPlanModel(model),
    input: {
      prompt: input.prompt,
    },
    parameters: {
      resolution: '720P',
      ratio: input.aspect,
      duration: tokenPlanDuration(input.durationSec),
    },
  }
}

function taskError(payload: TokenPlanResponse, fallback: string): ProviderError {
  const code = typeof payload.code === 'string' && payload.code ? payload.code : ''
  const message = typeof payload.message === 'string' && payload.message ? payload.message : fallback
  return new ProviderError(`Token Plan 视频接口错误${code ? `（${code}）` : ''}：${message.slice(0, 200)}`)
}

function taskOutput(payload: TokenPlanResponse): TokenPlanTaskOutput {
  return isRecord(payload.output) ? payload.output as TokenPlanTaskOutput : {}
}

export const wanxiangProvider: VideoProviderAdapter = {
  id: 'wanxiang',
  capability: 'video',

  async test(config) {
    const apiKey = config.secrets.apiKey?.trim() ?? ''
    if (!apiKey) return { ok: false, message: '缺少 Token Plan API Key（sk-sp- 开头）；请到百炼 Token Plan 页面获取' }
    const base = tokenPlanBase(config.baseUrl)
    // 不提交真实生成任务（会消耗 Credits），用一个不存在的 task_id 只验证鉴权与接口可达性。
    try {
      const response = await fetch(joinUrl(base, '/api/v1/tasks/00000000-0000-4000-8000-000000000000'), {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: requestSignal(undefined, 10_000),
      })
      const text = await response.text()
      let payload: TokenPlanResponse = {}
      try { payload = text ? JSON.parse(text) as TokenPlanResponse : {} } catch { payload = {} }
      const code = typeof payload.code === 'string' ? payload.code : ''
      const message = typeof payload.message === 'string' ? payload.message : ''
      if (response.status === 401 || response.status === 403 || /invalid.?api.?key/i.test(code) || /invalid.*api.?key/i.test(message)) {
        return { ok: false, message: `Token Plan 鉴权失败${code ? `（${code}）` : ''}：${message.slice(0, 160) || `HTTP ${response.status}`}` }
      }
      return {
        ok: true,
        message: `Token Plan 视频接口可达（模型 ${tokenPlanModel(config.model)}）；未提交生成任务，不消耗 Credits`,
      }
    } catch (error) {
      return { ok: false, message: `Token Plan 连接失败：${error instanceof Error ? error.message : String(error)}` }
    }
  },

  async generate(
    input: VideoGenerationInput,
    config: ProviderRuntimeConfig,
    context: VideoGenerationContext,
  ): Promise<VideoGenerationResult> {
    const apiKey = config.secrets.apiKey?.trim() ?? ''
    if (!apiKey) throw new ProviderError('缺少 Token Plan API Key，请在「模型」页填写（sk-sp- 开头）')
    const base = tokenPlanBase(config.baseUrl)
    const model = tokenPlanModel(config.model)
    const request = buildTokenPlanVideoRequest(input, model)
    context.onProgress(0.06, '提交通义万相视频任务')
    let submitted: TokenPlanResponse
    try {
      const response = await fetch(joinUrl(base, '/api/v1/services/aigc/video-generation/video-synthesis'), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'X-DashScope-Async': 'enable',
        },
        body: JSON.stringify(request),
        signal: requestSignal(context.signal, 30_000),
      })
      submitted = await readJsonResponse<TokenPlanResponse>(response, 'Token Plan')
    } catch (error) {
      throwIfAborted(context.signal)
      if (error instanceof ProviderError) throw error
      throw new ProviderError(`Token Plan 视频接口连接失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (typeof submitted.code === 'string' && submitted.code) throw taskError(submitted, '提交失败')
    const taskId = taskOutput(submitted).task_id
    if (!taskId) throw new ProviderError('Token Plan 未返回 task_id')
    context.onProgress(0.12, 'Token Plan 任务已提交，等待万相生成')
    const startedAt = Date.now()
    const timeoutMs = 30 * 60 * 1000
    for (;;) {
      throwIfAborted(context.signal)
      if (Date.now() - startedAt > timeoutMs) throw new ProviderError('Token Plan 视频生成超时（30 分钟）')
      await wait(config.pollIntervalMs ?? 5_000, context.signal)
      throwIfAborted(context.signal)
      let polled: TokenPlanResponse
      try {
        const response = await fetch(joinUrl(base, `/api/v1/tasks/${encodeURIComponent(taskId)}`), {
          headers: { authorization: `Bearer ${apiKey}` },
          signal: requestSignal(context.signal, 20_000),
        })
        polled = await readJsonResponse<TokenPlanResponse>(response, 'Token Plan')
      } catch (error) {
        throwIfAborted(context.signal)
        if (error instanceof ProviderError) throw error
        throw new ProviderError(`Token Plan 查询失败：${error instanceof Error ? error.message : String(error)}`)
      }
      if (typeof polled.code === 'string' && polled.code) throw taskError(polled, '查询失败')
      const output = taskOutput(polled)
      const status = typeof output.task_status === 'string' ? output.task_status : ''
      if (status === 'SUCCEEDED') {
        const videoUrl = typeof output.video_url === 'string' ? output.video_url : ''
        if (!videoUrl) throw new ProviderError('Token Plan 任务成功但没有返回 video_url')
        context.onProgress(0.9, '下载通义万相视频')
        const downloaded = await downloadBuffer(videoUrl, context.signal, 180_000)
        const ext = (() => {
          try {
            const pathname = new URL(videoUrl).pathname
            const match = /\.([a-zA-Z0-9]+)$/.exec(pathname)
            return match ? match[1].toLowerCase() : 'mp4'
          } catch {
            return 'mp4'
          }
        })()
        const filePath = join(context.tempDir, `${input.shotId}-${Date.now()}.${ext || 'mp4'}`)
        await writeFile(filePath, downloaded.bytes)
        context.onProgress(1, '通义万相视频已下载')
        return {
          kind: ext === 'mp4' || ext === 'webm' || ext === 'mov' ? 'video' : 'image',
          filePath,
          ext: ext || 'mp4',
          cost: 0,
          remoteTaskId: taskId,
        }
      }
      if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
        const detail = typeof output.message === 'string' ? output.message : ''
        throw new ProviderError(`Token Plan 视频任务未完成（${status}）${detail ? `：${detail.slice(0, 180)}` : ''}`)
      }
      const elapsed = Date.now() - startedAt
      context.onProgress(Math.min(0.85, 0.15 + (elapsed / 300_000) * 0.7), '万相视频生成中')
    }
  },
}
