// 原生 helper 协议冒烟：不需要 Electron，抓到左上角 320×240 后校验 PNG。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

// 原生抓屏只在 Windows 实现；其它平台明确跳过，避免 npm run check 被平台差异卡死。
if (process.platform !== 'win32') {
  console.log(JSON.stringify({ ok: true, skipped: true, reason: 'native capture is Windows-only' }))
  process.exit(0)
}

const helper = process.env.SCREENSHOT_HELPER
  ?? join(import.meta.dirname, 'bin', 'ScreenshotCapture.exe')
if (!existsSync(helper)) {
  console.error(`helper not found: ${helper}`)
  process.exit(1)
}

const id = Buffer.from('smoke', 'utf8')
const request = Buffer.alloc(8 + 4 + 4 + id.length + 16)
request.write('PWREQ001', 0, 'ascii')
request.writeInt32LE(1, 8)
request.writeInt32LE(id.length, 12)
id.copy(request, 16)
let offset = 16 + id.length
request.writeInt32LE(0, offset); offset += 4
request.writeInt32LE(0, offset); offset += 4
request.writeInt32LE(320, offset); offset += 4
request.writeInt32LE(240, offset)

const child = spawn(helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
const stdout = []
const stderr = []
child.stdout.on('data', (chunk) => stdout.push(chunk))
child.stderr.on('data', (chunk) => stderr.push(chunk))
child.stdin.end(request)
const code = await new Promise((resolve) => child.on('close', resolve))
const output = Buffer.concat(stdout)
if (code !== 0) {
  console.error(`helper exited ${code}: ${Buffer.concat(stderr).toString('utf8')}`)
  process.exit(1)
}
if (output.subarray(0, 8).toString('ascii') !== 'PWIMG001') {
  console.error('bad response magic')
  process.exit(1)
}
let pos = 8
const count = output.readInt32LE(pos); pos += 4
if (count !== 1) {
  console.error(`expected 1 capture, got ${count}`)
  process.exit(1)
}
const idLength = output.readInt32LE(pos); pos += 4
const name = output.subarray(pos, pos + idLength).toString('utf8'); pos += idLength
const width = output.readInt32LE(pos); pos += 4
const height = output.readInt32LE(pos); pos += 4
const pngLength = output.readInt32LE(pos); pos += 4
const pngMagic = output.subarray(pos, pos + 8).toString('hex')
if (name !== 'smoke' || width !== 320 || height !== 240 || pngMagic !== '89504e470d0a1a0a') {
  console.error(JSON.stringify({ name, width, height, pngLength, pngMagic }))
  process.exit(1)
}
console.log(JSON.stringify({ ok: true, width, height, pngBytes: pngLength }))