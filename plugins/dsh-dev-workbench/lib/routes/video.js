import { existsSync, mkdirSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { sendError, sendJson } from '../http.js'
import { readVideoState, videoSummaryText } from '../video/project.js'

/**
 * 视频工作台的 Host API：只读状态 + 打开信号。
 *
 * 和设计工作台的 `/design/*` 对称，放在同一个前缀下。真正的生成/导出在 Electron
 * 主进程里跑，插件不代劳；这里只回答「现在做到哪了」和「把界面切过去」。
 */
function videoRoot(body) {
  const raw = body && typeof body.root === 'string' ? body.root.trim() : ''
  if (!raw || !isAbsolute(raw)) throw new Error('缺少绝对路径的视频工作区')
  const root = resolve(raw)
  if (existsSync(root) && !statSync(root).isDirectory()) throw new Error('视频工作区路径不是目录')
  mkdirSync(root, { recursive: true })
  return root
}

export async function handleVideoRoute({ route, body, res, wb }) {
  if (!route.startsWith('/video/')) return false
  const action = route.slice('/video/'.length)
  let root
  try {
    root = videoRoot(body)
  } catch (error) {
    sendError(res, 400, error instanceof Error ? error.message : '视频工作区不合法')
    return true
  }

  if (action === 'status') {
    const state = readVideoState(root)
    sendJson(res, 200, { ok: true, root, exists: state.exists, text: videoSummaryText(state) })
    return true
  }

  if (action === 'open') {
    try {
      wb.broadcast({ type: 'video', action: 'open', root, reason: 'manual', at: Date.now() })
    } catch {
      // 没有订阅者（壳没启动）时信号丢失无所谓，接口本身仍然成功。
    }
    const state = readVideoState(root)
    sendJson(res, 200, { ok: true, root, shots: state.shots.length, text: videoSummaryText(state) })
    return true
  }

  sendError(res, 404, '没有这个视频接口')
  return true
}
