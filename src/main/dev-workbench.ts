import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isSafeHostRoute } from '../shared/dev-workbench-route'
import type { DevGitResult } from '../shared/dev-workbench'

const PREFIX = '/dsh-dev-workbench'

interface RequestInput {
  path?: unknown
  method?: unknown
  body?: unknown
}

interface GitCommitInput {
  path?: unknown
  message?: unknown
}

function outputOf(error: unknown): string {
  const detail = error as { stderr?: string; stdout?: string; message?: string }
  const text = detail.stderr || detail.stdout || detail.message || String(error)
  return text.trim().slice(0, 4000)
}

function runGit(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        windowsHide: true,
        timeout: 60000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout, stderr }))
          return
        }
        resolve({ stdout, stderr })
      },
    )
  })
}

async function assertDirectory(value: unknown): Promise<string> {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path || !isAbsolute(path)) throw new Error('路径无效')
  const info = await stat(path).catch(() => null)
  if (!info?.isDirectory()) throw new Error('文件夹不存在')
  return path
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

  ipcMain.handle('devwb:gitCommit', async (_event, input: unknown): Promise<DevGitResult> => {
    const request = (input ?? {}) as GitCommitInput
    const path = await assertDirectory(request.path)
    const message = typeof request.message === 'string' ? request.message.trim() : ''
    if (!message) throw new Error('提交说明不能为空')
    // 提交说明当作单独参数交给 git，不经过 shell；换行只用于界面展示，进 git 没有意义。
    if (message.length > 200 || /[\r\n]/.test(message)) throw new Error('提交说明过长或包含换行')

    try {
      await runGit(['-C', path, 'add', '-A'])
    } catch (error) {
      throw new Error(outputOf(error) || 'git add 失败')
    }

    try {
      const result = await runGit(['-C', path, 'commit', '-m', message])
      return { ok: true, output: result.stdout.trim() }
    } catch (error) {
      // “没有改动”也是 git 的正常返回，原样交给界面显示，不当作 IPC 异常。
      return { ok: false, output: outputOf(error) }
    }
  })
}