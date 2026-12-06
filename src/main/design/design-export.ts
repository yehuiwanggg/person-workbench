import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import {
  designExportFileName,
  isLoopbackDesignUrl,
  type DesignExportRequest,
  type DesignExportResult,
} from '../../shared/design'

const LOAD_TIMEOUT_MS = 20_000
const MAX_WIDTH = 4096
const MAX_PAGE_HEIGHT = 12_000
const MIN_SIZE = 200
/** 导出目录记在 userData 里的一个小文件，重启后仍然按上次选的目录导出。 */
const PREFS_FILE = 'design-export.json'

function wait(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

function clampSize(value: unknown, fallback: number, max: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.round(number), MIN_SIZE), max)
}

async function withTimeout<T>(task: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(label)), LOAD_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 同名导出在同一秒内重复触发时不要覆盖上一张，追加 -2、-3。 */
async function uniqueTarget(dir: string, fileName: string): Promise<string> {
  const stem = fileName.replace(/\.png$/i, '')
  for (let index = 1; index < 100; index += 1) {
    const candidate = join(dir, index === 1 ? fileName : `${stem}-${index}.png`)
    const exists = await access(candidate).then(() => true).catch(() => false)
    if (!exists) return candidate
  }
  return join(dir, `${stem}-${Date.now()}.png`)
}

async function readExportDir(): Promise<string | null> {
  const file = join(app.getPath('userData'), PREFS_FILE)
  const raw = await readFile(file, 'utf8').catch(() => null)
  if (!raw) return null
  try {
    const saved = (JSON.parse(raw) as { dir?: unknown }).dir
    return typeof saved === 'string' && saved.trim() ? saved : null
  } catch {
    return null
  }
}

async function saveExportDir(dir: string): Promise<void> {
  const file = join(app.getPath('userData'), PREFS_FILE)
  await mkdir(app.getPath('userData'), { recursive: true }).catch(() => undefined)
  await writeFile(file, JSON.stringify({ dir }, null, 2), 'utf8').catch(() => undefined)
}

/**
 * 导出目录：第一次让用户自己挑，之后一直用这个目录。
 * 已保存的目录被删掉（或移动硬盘拔掉）时不能静默失败，重新弹一次选择。
 */
async function resolveExportDir(window: BrowserWindow | null): Promise<string | null> {
  const saved = await readExportDir()
  if (saved && isAbsolute(saved)) {
    const info = await stat(saved).catch(() => null)
    if (info?.isDirectory()) return saved
  }
  const options: Electron.OpenDialogOptions = {
    title: '选择导出目录',
    buttonLabel: '导出到这里',
    properties: ['openDirectory', 'createDirectory'],
  }
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (result.canceled || !result.filePaths.length) return null
  const dir = result.filePaths[0]
  if (!dir || !isAbsolute(dir)) return null
  await mkdir(dir, { recursive: true })
  await saveExportDir(dir)
  return dir
}

/**
 * 把一屏设计稿渲染成 PNG 存进用户选的导出目录。
 * 用隐藏的 BrowserWindow 打开设计服务器页面再截图，而不是在渲染层画 canvas：
 * 设计稿是 HTML/CSS，只有真实浏览器排版才和画布上看到的一致。
 */
async function exportDesignImage(
  input: DesignExportRequest,
  window: BrowserWindow | null,
): Promise<DesignExportResult | null> {
  const url = String(input?.url ?? '')
  if (!isLoopbackDesignUrl(url)) throw new Error('只能导出本机设计预览')
  const rawRoot = String(input?.root ?? '')
  if (!rawRoot || !isAbsolute(rawRoot)) throw new Error('设计目录无效')
  const root = resolve(rawRoot)
  const info = await stat(root).catch(() => null)
  if (!info || !info.isDirectory()) throw new Error('设计目录不存在')

  const width = clampSize(input.width, 1280, MAX_WIDTH)
  const height = clampSize(input.height, 800, MAX_PAGE_HEIGHT)

  // 目录在选择阶段就确定：用户取消时直接返回 null，不要先渲染再丢结果。
  const exportDir = await resolveExportDir(window)
  if (!exportDir) return null

  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    // 隐藏窗口也要求真正绘制，否则 Windows 上 capturePage 可能拿到空白图。
    paintWhenInitiallyHidden: true,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
    },
  })
  try {
    await withTimeout(win.loadURL(url), '设计稿加载超时')
    await win.webContents
      .executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true')
      .catch(() => undefined)
    const contentHeight = await win.webContents
      .executeJavaScript(
        'Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0, 0)',
      )
      .catch(() => 0)
    // 落地页这类设计稿会超出固定画布，导出整页长图时按内容高度加高窗口。
    const pageHeight = input.fullPage === false
      ? height
      : clampSize(contentHeight, height, MAX_PAGE_HEIGHT)
    const finalHeight = Math.max(height, pageHeight)
    if (finalHeight !== height) {
      win.setContentSize(width, finalHeight)
      await wait(120)
    }
    // 等两帧，避免 resize 之后抓到旧画面。
    await win.webContents
      .executeJavaScript('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))')
      .catch(() => undefined)

    let image = await win.webContents.capturePage({ x: 0, y: 0, width, height: finalHeight })
    if (image.isEmpty()) {
      // 少数显卡驱动下隐藏窗口抓不到画面：短暂显示但不抢焦点，抓完立刻藏回去。
      win.showInactive()
      await wait(240)
      image = await win.webContents.capturePage({ x: 0, y: 0, width, height: finalHeight })
      win.hide()
    }
    if (image.isEmpty()) throw new Error('没能截取设计稿画面')

    const fileName = designExportFileName(String(input.rel ?? 'design'))
    const target = await uniqueTarget(exportDir, fileName)
    const png = image.toPNG()
    await writeFile(target, png)
    return {
      ok: true,
      path: target,
      name: basename(target),
      dir: exportDir,
      width,
      height: finalHeight,
      bytes: png.length,
    }
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

export function registerDesignExportIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('design:export-image', (_event, input: unknown) =>
    exportDesignImage((input ?? {}) as DesignExportRequest, getWindow()),
  )
}
