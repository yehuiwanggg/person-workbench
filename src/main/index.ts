import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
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
import { ScreenshotService, registerScreenshotIpc } from './screenshot'
import { SettingsService, registerSettingsIpc } from './settings'
import { NotificationSoundService, registerNotificationIpc } from './notifications'
import { TaskNotificationWatcher } from './task-notifications'
import { SshService } from './ssh'
import { registerSshIpc } from './ssh-ipc'
import { SystemService } from './system'
import { registerSystemIpc } from './system-ipc'
import { registerWorkbenchIpc, WorkbenchMemoryService } from './workbench'
import type { DshState } from '../shared/types'
import type { HotReloadStatus } from '../shared/hot-reload'
import { matchesAccelerator, DEFAULT_NOTIFICATION_SETTINGS } from '../shared/settings'

const isDev = !app.isPackaged
const exeDir = dirname(app.getPath('exe'))
// 便携版把 data 放在 exe 同级，升级/搬目录都不会碰用户 AppData。
const portableMode = existsSync(join(exeDir, 'portable.flag'))
const portableData = join(exeDir, 'data')
let mainWindow: BrowserWindow | null = null
let engine: DshEngine | null = null
let secondInstancePending = false
let windowPromise: Promise<void> | null = null
let screenshotPrewarmTimer: NodeJS.Timeout | null = null
let notificationService: NotificationSoundService | null = null
let taskWatcher: TaskNotificationWatcher | null = null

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
let settingsService: SettingsService | null = null
let screenshotService: ScreenshotService | null = null
let workbenchService: WorkbenchMemoryService | null = null

app.setName('Person Workbench')

if (process.env.PERSON_WORKBENCH_DEBUG === '1') {
  app.commandLine.appendSwitch('remote-debugging-port', '9334')
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  // 便携版切数据目录必须放在拿到锁之后：Electron 的单实例锁按当前 userData
  // 定位，先切到 exe 同级 data 再申请，会让开发版和每个便携副本各拿一把锁，
  // 结果就是能同时开多个窗口。现在所有副本先按默认 userData 竞争同一把锁。
  if (portableMode) {
    mkdirSync(portableData, { recursive: true })
    app.setPath('userData', portableData)
    app.setPath('sessionData', join(portableData, 'session'))
  }

  app.on('second-instance', () => {
    // 首个实例可能还在启动（窗口未建好），先记下来，窗口创建后再把焦点拿过去，
    // 否则第二次点击会静默退出、用户以为没反应。
    if (!mainWindow || mainWindow.isDestroyed()) {
      secondInstancePending = true
      // 老实例可能已经关掉主窗，却因为隐藏的截图覆盖窗还活着而占着单实例锁；
      // 这时必须真的重建窗口，不能只记 pending 等一个永远不会到来的 createWindow。
      if (app.isReady()) {
        void ensureMainWindow()
          .then(() => {
            if (!secondInstancePending) return
            secondInstancePending = false
            focusMainWindow()
          })
          .catch(() => undefined)
      }
      return
    }
    focusMainWindow()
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

    // 记忆页的读模型放在主进程：活动日志、项目记忆文件和壳内工作区目录
    // 都由这里统一管理，渲染层只经 IPC 读写，不直接碰用户目录。
    workbenchService = new WorkbenchMemoryService(app.getPath('userData'), {
      // 提炼请求走 DSH 插件：模型调用必须在宿主里完成，主进程只保存候选。
      enginePort: () => engine?.state().port ?? null,
    })
    registerWorkbenchIpc(workbenchService)

    screenshotService = new ScreenshotService({
      isDev,
      rendererUrl: process.env.ELECTRON_RENDERER_URL ?? null,
      preload: join(__dirname, '../preload/index.js'),
      mainWindow: () => mainWindow,
      onCaptured: (kind, path) => {
        workbenchService?.record({
          workbenchId: 'shell',
          title: kind === 'copy' ? '截图已复制' : '截图已保存',
          ...(path ? { detail: path } : {}),
          capabilityId: 'shell.screenshot',
        })
      },
    })
    registerScreenshotIpc(screenshotService)
    const startScreenshot = (): void => {
      const service = screenshotService
      if (!service) return
      void service.start().then((result) => {
        if (result.ok || !result.error || result.error === '截图已在进行中') return
        notifyScreenshotError(result.error)
      })
    }
    settingsService = new SettingsService(app.getPath('userData'), startScreenshot)
    registerSettingsIpc(settingsService)
    settingsService.start()

    // 任务完成音：DSH 的 turn/end 由插件 SSE 广播，主进程订阅后直接播，
    // 不依赖渲染层是否在前台。设置里只改预设/音量，音频窗口按需创建。
    notificationService = new NotificationSoundService(
      () => settingsService?.getState().notifications ?? DEFAULT_NOTIFICATION_SETTINGS,
    )
    registerNotificationIpc(notificationService)
    taskWatcher = new TaskNotificationWatcher(
      () => engine?.state().port ?? null,
      (sessionId) => {
        // 开发时留一行可见日志，便于确认 SSE 到提示音的整条链路；
        // 正式启动不输出，避免刷屏。
        if (process.env.PERSON_WORKBENCH_DEBUG) {
          console.log('[task-notification] DSH turn completed')
        }
        // 渲染层用它点亮对应工作台 tab 的完成绿点；窗口最小化也保留提示音。
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('task:turn-end', { sessionId, at: Date.now() })
        }
        notificationService?.notifyTaskComplete()
        // 自动记忆候选与提示音共用 turn end；服务内部会检查开关/冷却，
        // 失败也不影响这一轮的提示音和输入框。
        void workbenchService?.maybeAutoExtract(sessionId)
      },
    )
    taskWatcher.start()
    // 手机访问地址需要在点击后复制；走主进程剪贴板，避免 file:// 页面
    // 因窗口未聚焦时 navigator.clipboard 被浏览器拒绝。
    ipcMain.handle('clipboard:write', (_event, text: unknown) => {
      if (typeof text !== 'string' || !text || text.length > 10_000) return
      clipboard.writeText(text)
    })

    await ensureMainWindow()
    if (secondInstancePending) {
      secondInstancePending = false
      focusMainWindow()
    }
    boot?.update({
      phase: 'idle',
      progress: 10,
      label: '准备工作台',
      detail: '窗口已就绪，正在连接本地引擎',
    })
    // 截图缓存由渲染层在启动画面退出后通过 shot:prewarm 通知；
    // 这里不能在窗口刚创建时抓帧，否则首次截图会拿启动页当底图。
    void engine.start()

    app.on('activate', () => {
      // 隐藏的截图覆盖窗也会算在 getAllWindows() 里，不能再用它判断主窗是否存在。
      if (!mainWindow || mainWindow.isDestroyed()) void ensureMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    if (screenshotPrewarmTimer) clearTimeout(screenshotPrewarmTimer)
    screenshotPrewarmTimer = null
    engine?.stop(true)
    hotReloadService?.dispose()
    sshService?.dispose()
    taskWatcher?.stop()
    notificationService?.dispose()
    settingsService?.dispose()
    screenshotService?.dispose()
  })

  const shutdown = (): void => {
    // 开发时 main 热重启会发 SIGTERM；这里不阻塞清理，正常退出由 dev wrapper 兜底。
    if (screenshotPrewarmTimer) clearTimeout(screenshotPrewarmTimer)
    screenshotPrewarmTimer = null
    if (isDev) {
      app.exit(0)
      return
    }
    engine?.stop(true)
    hotReloadService?.dispose()
    taskWatcher?.stop()
    notificationService?.dispose()
    settingsService?.dispose()
    screenshotService?.dispose()
    app.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

function broadcast(state: DshState): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('dsh:state', state)
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  // 无条件 restore：Windows 下被 ShowWindow(SW_MINIMIZE) 收起的窗口，
  // Electron 的 isMinimized() 偶尔仍报 false，只 show() 不会恢复。
  mainWindow.restore()
  mainWindow.show()
  mainWindow.moveTop()
  mainWindow.focus()
}

/** 同一时间只建一个主窗；second-instance 和 activate 都可能触发重建。 */
function ensureMainWindow(): Promise<void> {
  if (mainWindow && !mainWindow.isDestroyed()) return Promise.resolve()
  if (!windowPromise) {
    windowPromise = createWindow().finally(() => {
      windowPromise = null
    })
  }
  return windowPromise
}

/**
 * 焦点切换后刷新截图缓存。
 *
 * 缓存帧只用于“按下快捷键立刻有画面”，抓新帧要 ~0.6s；如果缓存停留在
 * 上一次截图/启动，切到别的应用再截图会先看到旧桌面。主窗 focus/blur
 * 后各预热一次，让缓存尽量贴近当前前台；预热本身不显示、不抢焦点。
 */
function scheduleScreenshotPrewarm(delay = 700): void {
  if (screenshotPrewarmTimer) clearTimeout(screenshotPrewarmTimer)
  screenshotPrewarmTimer = setTimeout(() => {
    screenshotPrewarmTimer = null
    screenshotService?.prewarm()
  }, delay)
}

/** 全局快捷键触发截图失败时没有渲染层可提示，直接弹系统对话框。 */
function notifyScreenshotError(message: string): void {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (win) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  const options = {
    type: 'warning' as const,
    title: '截图',
    message: '无法开始截图',
    detail: message,
  }
  if (win) void dialog.showMessageBox(win, options)
  else void dialog.showMessageBox(options)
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

  mainWindow.on('closed', () => {
    mainWindow = null
    // 截图覆盖窗是隐藏窗，不会触发 window-all-closed；不显式清理的话，
    // 关掉主窗后进程还占着单实例锁，下次双击启动器会静默无反应。
    if (process.platform !== 'darwin') {
      screenshotService?.dispose()
      app.quit()
    }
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

  // DSH 在 webview 里时，快捷键事件不会冒泡到壳页面；设置键由主进程转给壳一次。
  // 只监听 guest，不监听主窗口，避免录制快捷键时被主进程提前拦截。
  mainWindow.webContents.on('did-attach-webview', (_event, contents) => {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const accelerator = settingsService?.getState().shortcuts.openSettings
      if (!accelerator) return
      const matched = matchesAccelerator(
        {
          key: input.key,
          ctrlKey: input.control,
          altKey: input.alt,
          shiftKey: input.shift,
          metaKey: input.meta,
        },
        accelerator,
      )
      if (!matched) return
      event.preventDefault()
      mainWindow?.webContents.send('settings:open-requested')
    })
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

  // 焦点的变化通常意味着用户切到了目标应用；稍后预热一帧，减少
  // “按下快捷键先看到上一次桌面”的窗口期。
  mainWindow.on('focus', () => scheduleScreenshotPrewarm())
  mainWindow.on('blur', () => scheduleScreenshotPrewarm())
}