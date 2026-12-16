import type { StoryboardDraft, VideoShotDraft, VideoTextInput } from './providers/types'

/**
 * 本地模板分镜：没有配置 Ollama 或模型调用失败时的兜底。
 * 它保证任何项目都能先生成一份可编辑的分镜表，再逐镜替换成真实画面。
 */

const SHOT_ANGLES = [
  { size: '远景', camera: '缓慢推近', scene: '开场环境与氛围', line: '先看见场景，再看见故事' },
  { size: '特写', camera: '固定机位', scene: '主体细节与质感', line: '把最打动人的细节放到眼前' },
  { size: '中景', camera: '横移', scene: '主体与环境的关系', line: '让它出现在熟悉的生活里' },
  { size: '特写', camera: '微距推近', scene: '动作与瞬间变化', line: '一个动作，说明全部' },
  { size: '中景', camera: '跟随', scene: '使用过程与节奏', line: '顺着节奏往下看' },
  { size: '全景', camera: '缓慢拉远', scene: '完整场景与情绪', line: '把视野交给更大的画面' },
  { size: '近景', camera: '固定机位', scene: '人物神态与反应', line: '情绪比台词更先到达' },
  { size: '中景', camera: '低位上摇', scene: '产品与品牌露出', line: '记住这个瞬间' },
  { size: '特写', camera: '焦点转移', scene: '核心卖点字幕卡', line: '把理由说清楚' },
  { size: '全景', camera: '环绕', scene: '场景收束与余味', line: '把氛围留在最后' },
  { size: '中景', camera: '缓慢推近', scene: '行动号召', line: '现在，轮到你' },
  { size: '特写', camera: '淡出', scene: '品牌落版', line: '记住名字，下次再见' },
]

export function clampShotCount(value: unknown): number {
  const n = Math.round(Number(value) || 0)
  return Math.min(30, Math.max(3, n))
}

export function splitDurations(total: number, count: number): number[] {
  const safeTotal = Math.min(600, Math.max(3, Number(total) || 12))
  // 这里允许 1-2 镜：模型返回少量镜头时也要保证镜头时长之和等于目标时长。
  const safeCount = Math.min(30, Math.max(1, Math.round(Number(count) || 1)))
  const raw = safeTotal / safeCount
  const durations = Array.from({ length: safeCount }, () => Math.round(raw * 10) / 10)
  fixDurationSum(durations, safeTotal)
  return durations
}

function fixDurationSum(values: number[], target: number): void {
  const sum = values.reduce((acc, value) => acc + value, 0)
  const diff = Math.round((target - sum) * 10) / 10
  if (!values.length || !diff) return
  const last = values.length - 1
  values[last] = Math.max(0.5, Math.round((values[last] + diff) * 10) / 10)
}

export function buildTemplateStoryboard(input: VideoTextInput): StoryboardDraft {
  const count = clampShotCount(input.shotCount)
  const topic = input.topic.trim() || '未命名视频'
  const style = input.style.trim() || '自然 · 温暖 · 治愈'
  const durations = splitDurations(input.targetDuration, count)
  const shots: VideoShotDraft[] = []
  for (let index = 0; index < count; index += 1) {
    const angle = SHOT_ANGLES[index % SHOT_ANGLES.length]
    const title = `${angle.scene} ${String(index + 1).padStart(2, '0')}`
    const prompt = `${topic}，${angle.scene}；${angle.size}，${angle.camera}；${style}，画面干净有层次，适合短视频镜头。`
    const narration = index === 0
      ? `${topic}，${angle.line}。`
      : index === count - 1
        ? `${angle.line}。`
        : `${angle.line}。`
    shots.push({
      title,
      prompt,
      negativePrompt: '模糊，低清，文字水印，畸形手指，过曝',
      durationSec: durations[index] ?? durations[durations.length - 1],
      shotSize: angle.size,
      cameraMove: angle.camera,
      narration,
      subtitle: narration,
    })
  }
  return { shots, source: 'template' }
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return fenced ? fenced[1].trim() : trimmed
}

export function parseJsonLoose(text: string): unknown {
  const cleaned = stripCodeFence(text)
  try {
    return JSON.parse(cleaned)
  } catch {
    // 某些模型会在 JSON 前后加解释，只截取最外层大括号再试一次。
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

/** 把模型输出收敛成合法分镜；字段缺失时用本地模板补齐，绝不让坏 JSON 冲掉已有分镜。 */
export function normalizeStoryboardDraft(raw: unknown, input: VideoTextInput): StoryboardDraft | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const list = Array.isArray(record.shots) ? record.shots : Array.isArray(raw) ? raw : null
  if (!list) return null
  const sourceShots = list.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
  if (!sourceShots.length) return null
  const count = clampShotCount(sourceShots.length)
  const fallback = buildTemplateStoryboard({ ...input, shotCount: count })
  const durations = splitDurations(input.targetDuration, count)
  const topic = input.topic.trim() || '未命名视频'
  const style = input.style.trim() || '自然 · 温暖 · 治愈'
  const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
  // 模型返回少于 3 镜时用模板补齐，保证最终镜头数与时长拆分一致。
  const shots: VideoShotDraft[] = Array.from({ length: count }, (_, index) => {
    const item = sourceShots[index] ?? {}
    const base = fallback.shots[index]
    const rawDuration = Number(item.durationSec ?? item.duration)
    return {
      title: clean(item.title, 40) || base.title,
      prompt: clean(item.prompt, 800) || base.prompt,
      negativePrompt: clean(item.negativePrompt, 300) || base.negativePrompt,
      durationSec: Number.isFinite(rawDuration) && rawDuration >= 0.5 && rawDuration <= 30
        ? Math.round(rawDuration * 10) / 10
        : durations[index] ?? base.durationSec,
      shotSize: clean(item.shotSize, 20) || base.shotSize,
      cameraMove: clean(item.cameraMove, 30) || base.cameraMove,
      narration: clean(item.narration, 200) || base.narration,
      subtitle: clean(item.subtitle, 120) || clean(item.narration, 120) || base.subtitle,
    }
  })
  // 模型偶尔不返回时长或总时长偏离，统一按目标时长重排，避免时间线越拼越长。
  if (shots.length) {
    const durations2 = splitDurations(input.targetDuration, shots.length)
    shots.forEach((shot, index) => { shot.durationSec = durations2[index] })
  }
  if (!shots.length) return null
  // 确保提示词里带上主题，方便 Mock/ComfyUI 直接使用。
  shots.forEach((shot, index) => {
    if (!shot.prompt.includes(topic) && !shot.prompt.includes(style)) {
      shot.prompt = `${topic}，${style}；${shot.prompt}`
    }
    if (!shot.title) shot.title = `镜头 ${String(index + 1).padStart(2, '0')}`
  })
  return { shots, source: 'ollama' }
}
