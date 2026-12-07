import type { RecordEvent } from '../../../../shared/development-record'

export type RecordTone = 'brand' | 'amber' | 'red' | 'green'

export interface RecordTurn {
  id: string
  at: number
  prompt: string
  tools: string[]
  files: string[]
  results: string[]
  end: string
  running: boolean
}

/**
 * 开发记录的事件是「会话原始事件」的投影，一条工具调用就是一条记录。
 * 直接平铺会把 100 条工具名堆在抽屉里，看不出这一轮到底做了什么；
 * 这里按会话把 prompt → start → tool/files/result → end 收成一个回合。
 */
export function groupRecordEvents(events: RecordEvent[]): RecordTurn[] {
  const bySession = new Map<string, RecordEvent[]>()
  for (const event of events) {
    const list = bySession.get(event.sessionId) ?? []
    list.push(event)
    bySession.set(event.sessionId, list)
  }
  const turns: RecordTurn[] = []
  for (const [sessionId, list] of bySession) {
    const sorted = [...list].sort((left, right) => left.at - right.at || left.sequence - right.sequence)
    let current: RecordTurn | null = null
    let turnIndex = 0
    const flush = (): void => {
      if (!current) return
      turns.push(current)
      current = null
    }
    for (const event of sorted) {
      if (event.kind === 'prompt') {
        // 上一个回合还在执行或已经有回复时，新指令视为下一轮；否则视为同一轮补充。
        if (current && (current.running || current.results.length || current.end)) flush()
        current ??= { id: `${sessionId}:${turnIndex++}`, at: event.at, prompt: '', tools: [], files: [], results: [], end: '', running: false }
        current.prompt = event.text
        continue
      }
      if ((event.kind === 'tool' || event.kind === 'files' || event.kind === 'result') &&
        !current && event.text) {
        // 有些会话从工具/回复开始记录（没有 prompt 事件），也要能落成一个回合。
        current = { id: `${sessionId}:${turnIndex++}`, at: event.at, prompt: '', tools: [], files: [], results: [], end: '', running: false }
        current.at = event.at
      }
      if (!current) continue
      if (event.kind === 'start') current.running = true
      else if (event.kind === 'tool' && event.text) current.tools.push(event.text)
      else if (event.kind === 'files' && event.text) current.files.push(event.text)
      else if (event.kind === 'result' && event.text) current.results.push(event.text)
      else if (event.kind === 'end') {
        current.end = event.text
        current.running = false
        flush()
      }
    }
    flush()
  }
  return turns.sort((left, right) => left.at - right.at)
}

export function summarizeTools(names: string[]): string {
  const counts = new Map<string, number>()
  for (const name of names) {
    const key = name.trim() || '工具'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 4)
    .map(([name, count]) => count > 1 ? `${name} ×${count}` : name)
    .join(' · ')
}

export function branchTone(title: string, placement: 'main' | 'branch'): RecordTone {
  if (placement === 'main') return 'brand'
  if (/修复|bug|问题|回归|异常|失败/i.test(title)) return 'red'
  if (/优化|性能|提速|重构|瘦身/i.test(title)) return 'green'
  return 'amber'
}

export function clipText(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function formatRecordTime(at: number): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}