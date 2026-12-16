import { randomUUID } from 'node:crypto'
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
import { comfyDimensions } from '../../../shared/video'
import {
  errorMessage,
  type ProviderRuntimeConfig,
  type VideoGenerationContext,
  type VideoGenerationInput,
  type VideoGenerationResult,
  type VideoProviderAdapter,
} from './types'

const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'mkv', 'gif'])
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp'])

interface ComfyPromptResponse {
  prompt_id?: string
  error?: { message?: string } | string
  node_errors?: Record<string, unknown>
}

interface ComfyHistoryFile {
  filename?: string
  subfolder?: string
  type?: string
}

interface ComfyHistoryEntry {
  outputs?: Record<string, Record<string, unknown>>
  status?: { status_str?: string; messages?: unknown }
}

type PlaceholderValue = string | number

function placeholderVars(input: VideoGenerationInput): Record<string, PlaceholderValue> {
  // ComfyUI / Pony XL 按 SDXL 的 1024 级分辨率桶生成，再由 FFmpeg 缩放到项目导出分辨率。
  const dims = comfyDimensions(input.aspect)
  return {
    prompt: input.prompt,
    negative_prompt: input.negativePrompt,
    negativePrompt: input.negativePrompt,
    duration: input.durationSec,
    width: dims.width,
    height: dims.height,
    seed: input.seed,
    model: input.model,
  }
}

/**
 * 递归替换工作流里的占位符。
 * 整段就是 `{{seed}}`/`{{width}}` 这类数字占位符时保留 number 类型，
 * 否则 ComfyUI 的整数输入节点会拒收字符串；嵌在长文本里的占位符按字符串替换。
 */
export function substitutePlaceholders(
  value: unknown,
  vars: Record<string, PlaceholderValue>,
): unknown {
  if (Array.isArray(value)) return value.map((item) => substitutePlaceholders(item, vars))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = substitutePlaceholders(item, vars)
    }
    return out
  }
  if (typeof value !== 'string') return value
  const exact = /^\{\{(\w+)\}\}$/.exec(value)
  if (exact && Object.hasOwn(vars, exact[1])) return vars[exact[1]]
  return value.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    if (!Object.hasOwn(vars, key)) return match
    return String(vars[key])
  })
}

function extOf(file: string): string {
  return file.toLowerCase().split('.').pop() ?? ''
}

function collectFiles(node: unknown, out: ComfyHistoryFile[]): void {
  if (Array.isArray(node)) {
    node.forEach((item) => collectFiles(item, out))
    return
  }
  if (!node || typeof node !== 'object') return
  const record = node as Record<string, unknown>
  if (typeof record.filename === 'string' && record.filename) {
    out.push({
      filename: record.filename,
      subfolder: typeof record.subfolder === 'string' ? record.subfolder : '',
      type: typeof record.type === 'string' ? record.type : 'output',
    })
  }
  Object.values(record).forEach((item) => collectFiles(item, out))
}

function pickOutput(entry: ComfyHistoryEntry): ComfyHistoryFile | null {
  const files: ComfyHistoryFile[] = []
  collectFiles(entry.outputs ?? {}, files)
  const unique = files.filter((file, index) => files.findIndex((item) => item.filename === file.filename && item.subfolder === file.subfolder) === index)
  const video = unique.find((file) => VIDEO_EXT.has(extOf(file.filename ?? '')))
  if (video) return video
  return unique.find((file) => IMAGE_EXT.has(extOf(file.filename ?? ''))) ?? null
}

function parseWorkflow(config: ProviderRuntimeConfig): Record<string, unknown> {
  if (!config.workflowJson.trim()) {
    throw new ProviderError('ComfyUI 未配置工作流 JSON：请在「模型」页填写 API 格式工作流，并用 {{prompt}}、{{width}}、{{height}}、{{seed}}、{{duration}} 作为占位符')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(config.workflowJson)
  } catch {
    throw new ProviderError('ComfyUI 工作流 JSON 无法解析，请检查是否粘贴了完整的 API 格式 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProviderError('ComfyUI 工作流必须是 API 格式的节点对象（nodeId → { class_type, inputs }）')
  }
  return parsed as Record<string, unknown>
}

export const comfyuiProvider: VideoProviderAdapter = {
  id: 'comfyui',
  capability: 'video',

  async test(config) {
    if (!config.baseUrl.trim()) return { ok: false, message: '请填写 ComfyUI 地址' }
    try {
      const response = await fetch(joinUrl(config.baseUrl, '/system_stats'), {
        signal: requestSignal(undefined, 5000),
      })
      const data = await readJsonResponse<Record<string, unknown>>(response, 'ComfyUI')
      const device = Array.isArray(data.devices)
        ? data.devices
          .map((item) => item && typeof item === 'object' ? String((item as Record<string, unknown>).name ?? '') : '')
          .filter(Boolean)
          .slice(0, 2)
          .join(' / ')
        : ''
      const warning = config.workflowJson.trim() ? '' : '；尚未配置工作流 JSON，生成前需填写'
      return { ok: true, message: `ComfyUI 在线${device ? ` · ${device}` : ''}${warning}` }
    } catch (error) {
      return { ok: false, message: `ComfyUI 连接失败：${error instanceof Error ? error.message : String(error)}` }
    }
  },

  async generate(
    input: VideoGenerationInput,
    config: ProviderRuntimeConfig,
    context: VideoGenerationContext,
  ): Promise<VideoGenerationResult> {
    if (!config.baseUrl.trim()) throw new ProviderError('未填写 ComfyUI 地址')
    const workflow = substitutePlaceholders(parseWorkflow(config), placeholderVars(input)) as Record<string, unknown>
    context.onProgress(0.05, '提交 ComfyUI 工作流')
    let response: Response
    try {
      response = await fetch(joinUrl(config.baseUrl, '/prompt'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: randomUUID() }),
        signal: requestSignal(context.signal, 30_000),
      })
    } catch (error) {
      throwIfAborted(context.signal)
      throw new ProviderError(`无法连接 ComfyUI（${config.baseUrl}）。请先启动本机 ComfyUI：D:\\AI\\ComfyUI\\start_comfyui.bat（8188 端口，--lowvram --fp16-vae）。${errorMessage(error)}`)
    }
    const submitted = await readJsonResponse<ComfyPromptResponse>(response, 'ComfyUI')
    if (!submitted.prompt_id) {
      const nodeErrors = submitted.node_errors ? `（节点错误 ${Object.keys(submitted.node_errors).length} 个）` : ''
      const message = typeof submitted.error === 'string'
        ? submitted.error
        : submitted.error?.message || '未返回 prompt_id'
      throw new ProviderError(`ComfyUI 拒绝了工作流：${message}${nodeErrors}`)
    }
    const promptId = submitted.prompt_id
    const startedAt = Date.now()
    const timeoutMs = 30 * 60 * 1000
    let entry: ComfyHistoryEntry | null = null
    for (;;) {
      throwIfAborted(context.signal)
      if (Date.now() - startedAt > timeoutMs) throw new ProviderError('ComfyUI 生成超时（30 分钟）')
      const elapsed = Date.now() - startedAt
      context.onProgress(Math.min(0.85, 0.12 + (elapsed / 120_000) * 0.7), '等待 ComfyUI 生成')
      await wait(1500, context.signal)
      throwIfAborted(context.signal)
      let historyResponse: Response
      try {
        historyResponse = await fetch(joinUrl(config.baseUrl, `/history/${encodeURIComponent(promptId)}`), {
          signal: requestSignal(context.signal, 15_000),
        })
      } catch (error) {
        throwIfAborted(context.signal)
        throw new ProviderError(`ComfyUI 连接中断（${config.baseUrl}）：${errorMessage(error)}`)
      }
      const history = await readJsonResponse<Record<string, ComfyHistoryEntry>>(historyResponse, 'ComfyUI')
      const found = history[promptId]
      if (!found) continue
      if (found.status?.status_str === 'error') {
        const detail = Array.isArray(found.status.messages)
          ? found.status.messages
            .flat()
            .filter((item): item is string => typeof item === 'string')
            .slice(0, 2)
            .join(' / ')
          : ''
        throw new ProviderError(`ComfyUI 执行失败${detail ? `：${detail.slice(0, 200)}` : ''}`)
      }
      entry = found
      break
    }
    const file = entry ? pickOutput(entry) : null
    if (!file?.filename) {
      throw new ProviderError('ComfyUI 工作流已完成，但没有找到视频/图片输出文件')
    }
    const ext = extOf(file.filename)
    const kind = VIDEO_EXT.has(ext) ? 'video' : 'image'
    context.onProgress(0.9, '下载 ComfyUI 输出')
    const params = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder ?? '',
      type: file.type ?? 'output',
    })
    const downloaded = await downloadBuffer(
      joinUrl(config.baseUrl, `/view?${params.toString()}`),
      context.signal,
    )
    const filePath = join(context.tempDir, `${input.shotId}-${Date.now()}.${ext || 'bin'}`)
    await writeFile(filePath, downloaded.bytes)
    context.onProgress(1, 'ComfyUI 片段已生成')
    return {
      kind,
      filePath,
      previewPath: kind === 'image' ? filePath : undefined,
      ext: ext || 'bin',
      cost: 0,
      remoteTaskId: promptId,
    }
  },
}
