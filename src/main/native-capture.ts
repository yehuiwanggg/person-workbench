import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, type Display } from 'electron'

/**
 * 原生抓屏 helper 的协议。
 *
 * helper 只做“抓一帧”这一件事：stdin 收屏幕物理矩形，stdout 回 PNG。
 * 快捷键、覆盖窗、标注、剪贴板、设置仍由 Electron 负责，避免把整套 UI
 * 复制到第二个进程里。
 */
const REQUEST_MAGIC = Buffer.from('PWREQ001', 'ascii')
const RESPONSE_MAGIC = Buffer.from('PWIMG001', 'ascii')
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const MAX_DISPLAYS = 16
const MAX_PNG_BYTES = 96 * 1024 * 1024
const CAPTURE_TIMEOUT_MS = 4_000

export interface NativeCapture {
  png: Buffer
  width: number
  height: number
}

function helperCandidates(): string[] {
  const names = ['ScreenshotCapture.exe']
  const roots = [
    join(app.getAppPath(), 'native', 'screenshot-capture', 'bin'),
    join(process.resourcesPath, 'native', 'screenshot-capture', 'bin'),
    join(__dirname, '..', '..', 'native', 'screenshot-capture', 'bin'),
  ]
  return roots.flatMap(root => names.map(name => join(root, name)))
}

/** 找不到 helper 时返回 null，让截图走原来的 desktopCapturer 路径。 */
export function nativeCapturePath(): string | null {
  const explicit = process.env.PERSON_WORKBENCH_NATIVE_CAPTURE
  if (explicit && existsSync(explicit)) return explicit
  return helperCandidates().find(candidate => existsSync(candidate)) ?? null
}

function encodeRequest(displays: Display[]): Buffer {
  const items = displays.map(display => {
    const id = Buffer.from(String(display.id), 'utf8')
    // Electron 的 display.bounds 是 DIP；helper 是 per-monitor DPI aware，按 scaleFactor 换物理像素。
    return {
      id,
      x: Math.round(display.bounds.x * display.scaleFactor),
      y: Math.round(display.bounds.y * display.scaleFactor),
      width: Math.max(1, Math.round(display.size.width * display.scaleFactor)),
      height: Math.max(1, Math.round(display.size.height * display.scaleFactor)),
    }
  })
  const total = REQUEST_MAGIC.length
    + 4
    + items.reduce((sum, item) => sum + 4 + item.id.length + 16, 0)
  const buffer = Buffer.allocUnsafe(total)
  let offset = 0
  REQUEST_MAGIC.copy(buffer, offset)
  offset += REQUEST_MAGIC.length
  buffer.writeInt32LE(items.length, offset)
  offset += 4
  for (const item of items) {
    buffer.writeInt32LE(item.id.length, offset)
    offset += 4
    item.id.copy(buffer, offset)
    offset += item.id.length
    buffer.writeInt32LE(item.x, offset)
    offset += 4
    buffer.writeInt32LE(item.y, offset)
    offset += 4
    buffer.writeInt32LE(item.width, offset)
    offset += 4
    buffer.writeInt32LE(item.height, offset)
    offset += 4
  }
  return buffer
}

function parseResponse(buffer: Buffer): Map<string, NativeCapture> | null {
  if (buffer.length < RESPONSE_MAGIC.length + 4) return null
  if (!buffer.subarray(0, RESPONSE_MAGIC.length).equals(RESPONSE_MAGIC)) return null
  let offset = RESPONSE_MAGIC.length
  const count = buffer.readInt32LE(offset)
  offset += 4
  if (count <= 0 || count > MAX_DISPLAYS) return null
  const images = new Map<string, NativeCapture>()
  for (let index = 0; index < count; index += 1) {
    if (offset + 4 > buffer.length) return null
    const idLength = buffer.readInt32LE(offset)
    offset += 4
    if (idLength <= 0 || idLength > 256 || offset + idLength + 12 > buffer.length) return null
    const id = buffer.subarray(offset, offset + idLength).toString('utf8')
    offset += idLength
    const width = buffer.readInt32LE(offset)
    offset += 4
    const height = buffer.readInt32LE(offset)
    offset += 4
    const length = buffer.readInt32LE(offset)
    offset += 4
    if (
      width <= 0
      || height <= 0
      || length <= 0
      || length > MAX_PNG_BYTES
      || offset + length > buffer.length
    ) return null
    const png = buffer.subarray(offset, offset + length)
    offset += length
    if (!png.subarray(0, 4).equals(PNG_MAGIC)) return null
    images.set(id, { png, width, height })
  }
  return images
}

/**
 * 一次 helper 调用抓所有屏幕，避免每屏启动一个进程。
 * 返回 null 表示 helper 不可用或输出损坏，调用方应回退 desktopCapturer。
 */
export async function captureDisplaysNative(displays: Display[]): Promise<Map<string, NativeCapture> | null> {
  if (process.platform !== 'win32' || displays.length === 0 || displays.length > MAX_DISPLAYS) return null
  const helper = nativeCapturePath()
  if (!helper) return null

  let child: ReturnType<typeof spawn>
  try {
    child = spawn(helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch {
    return null
  }
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  let stdoutLength = 0
  const done = new Promise<{ ok: boolean; timedOut: boolean }>((resolve) => {
    let settled = false
    const finish = (ok: boolean, timedOut = false): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ ok, timedOut })
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 已退出时忽略。
      }
      finish(false, true)
    }, CAPTURE_TIMEOUT_MS)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutLength += chunk.length
      if (stdoutLength > MAX_PNG_BYTES + 4096) {
        try {
          child.kill()
        } catch {
          // 已退出时忽略。
        }
        finish(false, true)
        return
      }
      stdout.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
  })
  try {
    child.stdin?.end(encodeRequest(displays))
  } catch {
    return null
  }
  const result = await done
  if (!result.ok) {
    if (process.env.PERSON_WORKBENCH_DEBUG) {
      const message = Buffer.concat(stderr).toString('utf8').trim()
      console.log(`[native-capture] fallback${result.timedOut ? ' timeout' : ''}${message ? `: ${message}` : ''}`)
    }
    return null
  }
  return parseResponse(Buffer.concat(stdout))
}