import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { BootTracker } from './boot'
import { DshEngine } from './dsh-engine'
import { registerDevWorkbenchIpc } from './dev-workbench'
import { EnvironmentService, registerEnvironmentIpc } from './environment'
import { HotReloadService } from './hot-reload'
import { registerHotReloadIpc } from './hot-reload-ipc'
import { SshService } from './ssh'
import { registerSshIpc } from './ssh-ipc'
import type { DshState } from '../shared/types'
import type { HotReloadStatus } from '../shared/hot-reload'

const isDev = !app.isPackaged
let mainWindow: BrowserWindow | null = null
let engine: DshEngine | null = null
let boot: BootTracker | null = null
let sshService: SshService | null = null
let hotReloadService: HotReloadService | null = null

app.setName('Person Workbench')

if (process.env.PERSON_WORKBENCH_DEBUG === '1') {
  app.commandLine.appendSwitch('remote-debugging-port', '9334')
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    boot = new BootTracker((progress) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('boot:progress', progress)
    })
    ipcMain.handle('boot:get-state', () => boot?.get() ?? null)
    ipcMain.handle('dsh:get-state', () => engine?.state() ?? null)
    ipcMain.handle('dsh:restart', () => {
      // 重启时启动层要重新走一遍真实阶段，不能沿用上一次的 100%。
      boot?.reset()
      return engine?.restart() ?? null
    })
    engine = new DshEngine(broadcast, (event) => boot?.update(event))
    registerDevWorkbenchIpc(
      () => engine?.state().port ?? null,
      () => mainWindow,
    )
    // 环境配置独立于 DSH 端口：即使引擎没起来，用户也能先选本地仓库/工具链。
    const environmentService = new EnvironmentService(app.getPath('userData'))
    registerEnvironmentIpc(environmentService, () => mainWindow)
    hotReloadService = new HotReloadService(environmentService, (status: HotReloadStatus) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('hot:status', status)
    })
    registerHotReloadIpc(hotReloadService)
    sshService = new SshService(app.getPath('userData'), (channel, payload) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send(channel, payload)
    })
    registerSshIpc(sshService, () => mainWindow)

    await createWindow()
    boot?.update({
      phase: 'idle',
      progress: 10,
      label: '准备工作台',
      detail: '窗口已就绪，正在连接本地引擎',
    })
    void engine.start()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    engine?.stop(true)
    hotReloadService?.dispose()
    sshService?.dispose()
  })

  const shutdown = (): void => {
    // 开发时 main 热重启会发 SIGTERM；这里不阻塞清理，正常退出由 dev wrapper 兜底。
    if (isDev) {
      app.exit(0)
      return
    }
    engine?.stop(true)
    hotReloadService?.dispose()
    app.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

function broadcast(state: DshState): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('dsh:state', state)
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    backgroundColor: '#f6f7f6',
    title: 'Person Workbench',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true
    }
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // 只把 http(s) 交给系统浏览器；file://、javascript: 等协议不能从页面直接拉起。
    try {
      const target = new URL(url)
      if (target.protocol === 'http:' || target.protocol === 'https:') void shell.openExternal(url)
    } catch {
      // 非法 URL 直接丢弃
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    // 只允许嵌本次拉起的 DSH 端口，避免页面把任意本机服务装进 webview。
    const port = engine?.state().port ?? null
    const source = params.src ?? ''
    const allowed =
      port !== null &&
      (source.startsWith(`http://127.0.0.1:${port}/`) ||
        source === `http://127.0.0.1:${port}` ||
        source.startsWith(`http://localhost:${port}/`) ||
        source === `http://localhost:${port}`)
    if (!allowed) event.preventDefault()
  })

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    await mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}