import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BootTracker } from './boot'
import { DshEngine } from './dsh-engine'
import { registerDevWorkbenchIpc } from './dev-workbench'
import { EnvironmentService, registerEnvironmentIpc } from './environment'
import { HotReloadService } from './hot-reload'
import { registerHotReloadIpc } from './hot-reload-ipc'
import { registerFilesIpc } from './files'
import { registerNetworkIpc } from './network'
import { SshService } from './ssh'
import { registerSshIpc } from './ssh-ipc'
import { SystemService } from './system'
import { registerSystemIpc } from './system-ipc'
import type { DshState } from '../shared/types'
import type { HotReloadStatus } from '../shared/hot-reload'

const isDev = !app.isPackaged
const exeDir = dirname(app.getPath('exe'))
// 便携版把 data 放在 exe 同级，升级/搬目录都不会碰用户 AppData。
const portableMode = existsSync(join(exeDir, 'portable.flag'))
const portableData = join(exeDir, 'data')
if (portableMode) {
  mkdirSync(portableData, { recursive: true })
  app.setPath('userData', portableData)
  app.setPath('sessionData', join(portableData, 'session'))
}
let mainWindow: BrowserWindow | null = null
let engine: DshEngine | null = null

/**
 * 便携版首次启动时准备一个干净 DSH profile。
 *
 * 普通开发版靠 link:dev-workbench 把插件 junction 进 profile；便携包没有仓库外路径，
 * 所以这里直接复制插件，并补齐 bundle 声明。已存在的 profile 只做合并，不覆盖会话/登录。
 */
function preparePortableProfile(): void {
  if (!portableMode) return
  const dshHome = process.env.PERSON_WORKBENCH_DSH_HOME || join(portableData, 'dsh')
  const profile = join(dshHome, 'profiles', 'web')
  const pluginSource = join(app.getAppPath(), 'plugins', 'dsh-dev-workbench')
  const pluginTarget = join(profile, 'node_modules', 'dsh-dev-workbench')
  mkdirSync(profile, { recursive: true })

  if (!existsSync(join(profile, 'cordis.yml'))) {
    writeFileSync(
      join(profile, 'cordis.yml'),
      '# dsh profile root — an empty entry list. The tree is composed as patches.\n[]\n',
      'utf8',
    )
  }
  const patchFile = join(profile, 'cordis.patch.yml')
  if (!existsSync(patchFile) || readFileSync(patchFile, 'utf8').trim() === '') {
    writeFileSync(patchFile, '[]\n', 'utf8')
  }
  if (!existsSync(join(profile, 'pnpm-workspace.yaml'))) {
    writeFileSync(
      join(profile, 'pnpm-workspace.yaml'),
      'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n',
      'utf8',
    )
  }

  if (existsSync(pluginSource)) {
    cpSync(pluginSource, pluginTarget, { recursive: true, force: true })
  }

  let packageJson: Record<string, unknown> = {}
  const profilePackage = join(profile, 'package.json')
  if (existsSync(profilePackage)) {
    try {
      packageJson = JSON.parse(readFileSync(profilePackage, 'utf8')) as Record<string, unknown>
    } catch {
      packageJson = {}
    }
  }
  const dependencies = { ...(packageJson.dependencies as Record<string, string> | undefined) }
  dependencies['dsh-dev-workbench'] = '0.35.2'
  const dsh = (packageJson.dsh as { profile?: { bundles?: string[] } } | undefined) ?? {}
  const bundles = new Set(dsh.profile?.bundles ?? [])
  bundles.add('@deepseek-ai/dsh-base')
  bundles.add('@deepseek-ai/dsh-web-app')
  bundles.add('dsh-dev-workbench')
  packageJson.name = packageJson.name ?? 'dsh-profile-web'
  packageJson.private = true
  packageJson.dependencies = dependencies
  packageJson.dsh = { ...dsh, profile: { ...dsh.profile, bundles: [...bundles] } }
  writeFileSync(profilePackage, `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8')
}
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
    preparePortableProfile()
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
    registerSystemIpc(new SystemService())
    registerNetworkIpc()
    registerFilesIpc()
    // 手机访问地址需要在点击后复制；走主进程剪贴板，避免 file:// 页面
    // 因窗口未聚焦时 navigator.clipboard 被浏览器拒绝。
    ipcMain.handle('clipboard:write', (_event, text: unknown) => {
      if (typeof text !== 'string' || !text || text.length > 10_000) return
      clipboard.writeText(text)
    })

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