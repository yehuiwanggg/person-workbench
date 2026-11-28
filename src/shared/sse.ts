/**
 * SSE 分帧只做一件事：把网络分片拼回完整事件。
 * 单独放在 shared 里是为了能在 node:test 里覆盖“一帧被拆成两个 chunk”的情况，
 * 不依赖 Electron 或真实 DSH 进程。
 */
export interface SseChunkResult {
  frames: string[]
  buffer: string
}

export function consumeSseChunk(buffer: string, chunk: string): SseChunkResult {
  const next = buffer + chunk
  const parts = next.split(/\r?\n\r?\n/)
  return { frames: parts.slice(0, -1), buffer: parts[parts.length - 1] ?? '' }
}

export function sseFrameData(frame: string): string | null {
  const lines = frame.split(/\r?\n/).filter((line) => line.startsWith('data:'))
  if (!lines.length) return null
  return lines.map((line) => line.slice(5).replace(/^ /, '')).join('\n')
}