import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isSafeHostRoute } from '../shared/dev-workbench-route'

const PREFIX = '/dsh-dev-workbench'

interface RequestInput {
  path?: unknown
  method?: unknown
  body?: unknown
}

async function assertPath(value: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('路径无效')
  const info = await stat(path).catch(() => null)
  if (!info) throw new Error('路径不存在')
  return path
}

function hostError(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const message = (data as { error?: unknown }).error
    if (typeof message === 'string' && message.trim()) return message
  }
  return `工作台返回 HTTP ${status}`
}

/**
 * 只有壳自己知道 DSH 的端口，所以浏览器侧不直接访问 3180：
 * 主进程按“固定前缀 + 仅本机端口”代理，避免渲染层拿到 token 或去连任意地址。
 */
export function registerDevWorkbenchIpc(
  getPort: () => number | null,
  getWindow: () => BrowserWindow | null,
): void {
  ipcMain.handle('devwb:request', async (_event, input: unknown) => {
    const request = (input ?? {}) as RequestInput
    const route = typeof request.path === 'string' ? request.path : ''
    // 路由校验集中在纯函数里，测试覆盖误杀与双重编码穿越。
    if (!isSafeHostRoute(route)) {
      throw new Error('无效的工作台接口')
    }
    const port = getPort()
    if (!port) throw new Error('DSH 还没启动')

    const method = request.method === 'POST' ? 'POST' : 'GET'
    const init: RequestInit = { method, signal: AbortSignal.timeout(120000) }
    if (method === 'POST') {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(request.body ?? {})
    }

    const response = await fetch(`http://127.0.0.1:${port}${PREFIX}${route}`, init)
    const text = await response.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      throw new Error(`工作台返回了非 JSON（HTTP ${response.status}）`)
    }
    if (!response.ok) throw new Error(hostError(data, response.status))
    if (data && typeof data === 'object' && (data as { ok?: boolean }).ok === false) {
      throw new Error(hostError(data, response.status))
    }
    return data
  })

  ipcMain.handle('devwb:openPath', async (_event, value: unknown) => {
    const path = await assertPath(value)
    const error = await shell.openPath(path)
    if (error) throw new Error(error)
    return null
  })

  ipcMain.handle('devwb:pickFolder', async () => {
    const window = getWindow()
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
}
