import { joinUrl, ProviderError, readJsonResponse, requestSignal, trimBaseUrl } from '../http'
import { normalizeStoryboardDraft, parseJsonLoose } from '../storyboard'
import type {
  ProviderRuntimeConfig,
  StoryboardDraft,
  VideoProviderAdapter,
  VideoTextInput,
} from './types'

interface TagsResponse {
  models?: Array<{ name?: string }>
}

interface ChatResponse {
  message?: { content?: string }
}

function modelNames(data: TagsResponse): string[] {
  return Array.isArray(data.models)
    ? data.models.map((item) => (typeof item?.name === 'string' ? item.name : '')).filter(Boolean)
    : []
}

export const ollamaProvider: VideoProviderAdapter = {
  id: 'ollama',
  capability: 'text',

  async test(config) {
    if (!config.baseUrl.trim()) return { ok: false, message: '请填写 Ollama 地址' }
    try {
      const response = await fetch(joinUrl(config.baseUrl, '/api/tags'), {
        signal: requestSignal(undefined, 6000),
      })
      const data = await readJsonResponse<TagsResponse>(response, 'Ollama')
      const names = modelNames(data)
      if (config.model.trim() && names.length && !names.some((name) => name === config.model || name.startsWith(`${config.model}:`))) {
        return { ok: true, message: `Ollama 在线，但本地模型列表里没找到 ${config.model}（现有 ${names.length} 个）` }
      }
      return { ok: true, message: `Ollama 在线 · ${names.length} 个模型可用` }
    } catch (error) {
      return { ok: false, message: `Ollama 连接失败：${error instanceof Error ? error.message : String(error)}` }
    }
  },

  async generateStoryboard(
    input: VideoTextInput,
    config: ProviderRuntimeConfig,
    signal: AbortSignal,
  ): Promise<StoryboardDraft> {
    if (!config.baseUrl.trim()) throw new ProviderError('未填写 Ollama 地址')
    if (!config.model.trim()) throw new ProviderError('未填写 Ollama 模型名')
    const prompt = [
      `请为短视频生成 ${input.shotCount} 个分镜，总时长约 ${input.targetDuration} 秒，画幅 ${input.aspect}。`,
      `主题：${input.topic}`,
      `风格：${input.style}`,
      '只返回一个 JSON 对象，结构必须是 {"shots":[{"title":"...","prompt":"...","negativePrompt":"...","durationSec":3.5,"shotSize":"中景","cameraMove":"缓慢推近","narration":"...","subtitle":"..."}]}。',
      '要求：镜头之间景别/运镜有变化；prompt 写成可直接用于图生视频模型的画面描述；narration 简短自然；不要输出 Markdown 代码块以外的解释。',
    ].join('\n')
    const response = await fetch(joinUrl(config.baseUrl, '/api/chat'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        stream: false,
        format: 'json',
        options: { temperature: 0.5 },
        messages: [
          { role: 'system', content: '你是短视频分镜编导。只输出 JSON，不要解释。' },
          { role: 'user', content: prompt },
        ],
      }),
      signal: requestSignal(signal, 180_000),
    })
    const data = await readJsonResponse<ChatResponse>(response, 'Ollama')
    const content = data.message?.content ?? ''
    const parsed = parseJsonLoose(content)
    const normalized = normalizeStoryboardDraft(parsed, input)
    if (!normalized) throw new ProviderError('Ollama 返回的内容不是有效的分镜 JSON')
    return normalized
  },
}

/** 测试时用于展示 tag 数量；避免 trimBaseUrl 未使用。 */
export function normalizedOllamaBase(baseUrl: string): string {
  return trimBaseUrl(baseUrl)
}
