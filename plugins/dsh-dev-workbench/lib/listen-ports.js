import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * 解析 `netstat -ano -p tcp` 里处于 LISTENING 的本地端口。
 *
 * 纯函数，方便单测：一行形如
 *   `  TCP    0.0.0.0:8080    0.0.0.0:0    LISTENING    9736`
 * 只取第二列（本地地址）冒号后的端口。
 */
export function parseListeningPorts(text) {
  const ports = new Set()
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue
    const cols = line.trim().split(/\s+/)
    const local = cols[1] || ''
    const idx = local.lastIndexOf(':')
    if (idx === -1) continue
    const port = Number(local.slice(idx + 1))
    if (Number.isInteger(port) && port > 0 && port < 65536) ports.add(port)
  }
  return ports
}

/**
 * 当前所有监听端口。
 *
 * 用来做「启动后新出现的监听端口」发现：宿主的 subprocess 不返回真实 pid，
 * 拿不到进程树，所以只能比较启动前后的端口集合，再挑新出现的那个去探测。
 * 失败返回 null（调用方据此跳过这一步，不影响主流程）。
 */
export async function listeningPorts() {
  if (process.platform !== 'win32') return null
  try {
    const { stdout } = await run('netstat', ['-ano', '-p', 'tcp'], {
      windowsHide: true,
      timeout: 4000,
      maxBuffer: 8 * 1024 * 1024,
    })
    return parseListeningPorts(stdout)
  } catch {
    return null
  }
}