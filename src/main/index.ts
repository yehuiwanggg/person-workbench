import { app, BrowserWindow, clipboard, dialog, ipcMain, session, shell } from 'electron'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BootTracker } from './boot'
import { DshEngine } from './dsh/dsh-engine'
import { disposeDevWorkbenchIpc, registerDevWorkbenchIpc } from './dev-workbench/dev-workbench'
import { requestWorkbench, stopWorkbenchServers } from './dev-workbench/dev-workbench-request'
import { EnvironmentService, registerEnvironmentIpc } from './environment/environment'
import { HotReloadService } from './hot-reload/hot-reload'
import { registerHotReloadIpc } from './hot-reload/hot-reload-ipc'
import { registerFilesIpc } from './files/files'
import { registerDesignExportIpc } from './design/design-export'
import { registerNetworkIpc } from './network'
import { ScreenshotService, registerScreenshotIpc } from './screenshot/screenshot'
import { SettingsService, registerSettingsIpc } from './settings/settings'
import { MobileRemoteService } from './mobile-remote/service'
import { registerMobileRemoteIpc } from './mobile-remote/ipc'
import { RemoteGatewayService } from './remote-gateway/access'
import { registerRemoteGatewayIpc } from './remote-gateway/ipc'
import { RemoteTunnelAgent } from './remote-tunnel/agent'
import { NotificationSoundService, registerNotificationIpc } from './notifications/notifications'
import { registerPreviewIpc } from './preview/preview-window'
import { PreviewControlService } from './preview/preview-control'
import { SqlStudioManager, registerResourcesIpc } from './resources/sql-studio'
import { PREVIEW_PARTITION, isEngineHttpUrl, isLoopbackHttpUrl } from '../shared/preview'
import { TaskNotificationWatcher } from './notifications/task-notifications'
import { SshService } from './ssh/ssh'
import { registerSshIpc } from './ssh/ssh-ipc'
import { LocalTerminalService } from './terminal/local-terminal'
import { registerLocalTerminalIpc } from './terminal/local-terminal-ipc'
import { SystemService } from './system/system'
import { registerSystemIpc } from './system/system-ipc'
import { registerWorkbenchIpc, WorkbenchMemoryService } from './workbench/workbench'
import { VideoService } from './video/video-service'
import { registerVideoIpc } from './video/video-ipc'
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
let notificationService: NotificationSoundService | null = null
let taskWatcher: TaskNotificationWatcher | null = null
let localTerminalService: LocalTerminalService | null = null
let previewControlService: PreviewControlService | null = null
let resourcesService: SqlStudioManager | null = null
let disposeResourcesIpc: (() => void) | null = null
let videoService: VideoService | null = null
let disposeVideoIpc: (() => void) | null = null
let disposeFilesIpc: (() => Promise<void>) | null = null
let quitStarted = false
let quitCleanupDone = false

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

  // 内置插件都必须随便携包走；漏一个会出现“桌面能开、手机桥缺失”的半残状态。
  // 依赖版本必须从被复制插件的 package.json 读取，不能再硬编码：源码升级后
  // profile 仍会指向旧版本，DSH 首次准备/升级时可能把插件退回旧包。
  const pluginVersions: Record<string, string> = {}
  for (const name of ['dsh-dev-workbench', 'dsh-remote-bridge', 'dsh-remote-gateway']) {
    const source = join(app.getAppPath(), 'plugins', name)
    if (!existsSync(source)) throw new Error(`便携包缺少内置插件：${name}`)
    let version = ''
    try {
      const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as { version?: unknown }
      if (typeof manifest.version === 'string') version = manifest.version
    } catch {
      // 下方统一报错，避免把坏版本写进 profile。
    }
    if (!version) throw new Error(`内置插件缺少合法 version：${name}`)
    pluginVersions[name] = version
    cpSync(source, join(profile, 'node_modules', name), { recursive: true, force: true })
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
  Object.assign(dependencies, pluginVersions)
  const dsh = (packageJson.dsh as { profile?: { bundles?: string[] } } | undefined) ?? {}
  const bundles = new Set(dsh.profile?.bundles ?? [])
  bundles.add('@deepseek-ai/dsh-base')
  bundles.add('@deepseek-ai/dsh-web-app')
  bundles.add('dsh-dev-workbench')
  bundles.add('dsh-remote-bridge')
  bundles.add('dsh-remote-gateway')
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
let mobileRemoteService: MobileRemoteService | null = null
let disposeMobileRemoteIpc: (() => void) | null = null
let remoteTunnelAgent: RemoteTunnelAgent | null = null
let screenshotService: ScreenshotService | null = null
let workbenchService: WorkbenchMemoryService | null = null

/**
 * 退出前先收项目服务，再停 DSH。
 *
 * 顺序不能反：插件跑在 DSH 进程里，DSH 一死，插件的 /server 路由就没了；
 * 项目服务如果经过 cmd/sh 包装，单靠对 DSH 的 taskkill /T 未必能收干净。
 * 停服务失败不阻塞退出，后面 engine.stop 仍会做进程树兜底。
 */
async function cleanupBeforeQuit(): Promise<void> {
  try {
    await stopWorkbenchServers(engine?.state().port ?? null)
  } catch (error) {
    console.warn('[quit] 停止工作台服务失败', error)
  }
  disposeDevWorkbenchIpc()
  if (disposeFilesIpc) {
    await disposeFilesIpc().catch((error: unknown) => console.warn('[files] 退出清理失败', error))
    disposeFilesIpc = null
  }
  disposeVideoIpc?.()
  disposeVideoIpc = null
  if (videoService) {
    await videoService.dispose().catch((error: unknown) => console.warn('[video] 退出清理失败', error))
    videoService = null
  }
  engine?.stop(true)
  hotReloadService?.dispose()
  sshService?.dispose()
  localTerminalService?.dispose()
  previewControlService?.stop()
  disposeResourcesIpc?.()
  resourcesService?.dispose()
  taskWatcher?.stop()
  workbenchService?.dispose()
  notificationService?.dispose()
  settingsService?.dispose()
  disposeMobileRemoteIpc?.()
  mobileRemoteService?.dispose()
  remoteTunnelAgent?.dispose()
  screenshotService?.dispose()
}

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
    engine = new DshEngine(broadcast, (event) => boot?.update(event), async (id) => {
      const options = {
        type: 'warning' as const,
        title: '模型配置同步',
        message: `供应商「${id}」在两边的配置有冲突`,
        detail: '请选择要同步到另一边的版本。会一起应用供应商、接口地址、模型和凭据，包括所选版本里的删除。',
        buttons: ['使用 DSH Desktop', '使用工作台', '暂不同步'],
        defaultId: 2,
        cancelId: 2,
      }
      const result = mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, options)
        : await dialog.showMessageBox(options)
      return result.response === 0 ? 'desktop' : result.response === 1 ? 'workbench' : undefined
    })
    registerDevWorkbenchIpc(
      () => engine?.state().port ?? null,
      () => mainWindow,
      // 预览服务在 DSH 启动后才创建；闭包在事件到达时才读变量，不能用启动时的 null。
      (sessionId) => previewControlService?.sessionEnded(sessionId),
    )
    // 窗口关闭后目录监听没有意义，一起释放（单实例锁和进程都靠 before-quit 收尾）。
    // 不在 before-quit 里直接 dispose：退出流程要先经插件 /server 停项目服务，
    // 提前关掉主进程事件流不影响 HTTP，但把顺序留给 cleanupBeforeQuit 更清楚。
    // 环境配置独立于 DSH 端口：即使引擎没起来，用户也能先选本地仓库/工具链。
    const environmentService = new EnvironmentService(app.getPath('userData'))
    registerEnvironmentIpc(environmentService, () => mainWindow)
    // 资源页不依赖 DSH：DSH 还没起来时也能查看/编辑数据库连接。
    resourcesService = new SqlStudioManager(app.getPath('userData'), (snapshot) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('resources:changed', snapshot)
    })
    disposeResourcesIpc = registerResourcesIpc(resourcesService, () => mainWindow)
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
    localTerminalService = new LocalTerminalService((event) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send(event.channel, event.payload)
    })
    registerLocalTerminalIpc(localTerminalService, () => mainWindow)
    registerSystemIpc(new SystemService())
    registerNetworkIpc()
    // 文件树只允许访问开发工作台已登记的项目根目录，避免任意绝对路径读写。
    disposeFilesIpc = await registerFilesIpc(async () => {
      const port = engine?.state().port
      if (!port) return []
      const response = await requestWorkbench(
        `http://127.0.0.1:${port}/dsh-dev-workbench/state`,
        { method: 'GET', signal: AbortSignal.timeout(5000) },
        true,
      )
      if (!response.ok) return []
      const state = JSON.parse(response.text) as { projects?: Array<{ path?: unknown }> }
      return (state.projects ?? [])
        .map((project) => (typeof project.path === 'string' ? project.path : ''))
        .filter((path) => path.length > 0)
    })
    // 设计稿导出：主进程用隐藏窗口渲染设计服务器页面再截图，渲染层只拿结果路径。
    registerDesignExportIpc(() => mainWindow)

    // 记忆页的读模型放在主进程：活动日志、项目记忆文件和壳内工作区目录
    // 都由这里统一管理，渲染层只经 IPC 读写，不直接碰用户目录。
    workbenchService = new WorkbenchMemoryService(app.getPath('userData'), {
      // 提炼请求走 DSH 插件：模型调用必须在宿主里完成，主进程只保存候选。
      enginePort: () => engine?.state().port ?? null,
    })
    registerWorkbenchIpc(workbenchService)

    // 视频工作台：项目数据和素材落在 <项目>/video/，Provider 配置、密钥和任务队列
    // 落在 userData/video/；真正的 Provider 调用与 FFmpeg 导出都在主进程完成。
    videoService = new VideoService(app.getPath('userData'), (event) => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('video:event', event)
    })
    disposeVideoIpc = registerVideoIpc(videoService, () => mainWindow)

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

    // 手机远程：控制面账号与工作台注册。网关要靠工作台绑定校验手机设备，所以先建网关服务再注入。
    const remoteGatewayService = new RemoteGatewayService(app.getPath('userData'))
    mobileRemoteService = new MobileRemoteService(
      app.getPath('userData'),
      app.getVersion(),
      remoteGatewayService,
    )
    disposeMobileRemoteIpc = registerMobileRemoteIpc(mobileRemoteService)
    // 网关局域网开关写用户目录下的 gateway-access.json，网关每个请求现读，无需重启 DSH。
    registerRemoteGatewayIpc(remoteGatewayService)

    // 默认仅运行按工作台隔离的中继。旧 SSH 隧道仅供显式启用的部署使用。
    if (process.env.PERSON_WORKBENCH_TUNNEL_ENABLED === '1') {
      remoteTunnelAgent = new RemoteTunnelAgent({
        serverUrl: () => mobileRemoteService?.getState().serverUrl ?? '',
        gatewayPort: () => remoteGatewayService.port(),
        guardBaseUrl: () => remoteGatewayService.publicUrl(),
        remoteDir: process.env.PERSON_WORKBENCH_REMOTE_DIR || join(app.getPath('userData'), 'remote'),
        log: (message) => console.log(`[tunnel] ${message}`),
      })
      remoteTunnelAgent.start()
    }

    // 任务完成音：DSH 的 turn/end 由插件 SSE 广播，主进程订阅后直接播，
    // 不依赖渲染层是否在前台。设置里只改预设/音量，音频窗口按需创建。
    notificationService = new NotificationSoundService(
      () => settingsService?.getState().notifications ?? DEFAULT_NOTIFICATION_SETTINGS,
    )
    registerNotificationIpc(notificationService)
    taskWatcher = new TaskNotificationWatcher(
      () => engine?.state().port ?? null,
      (sessionId, cwd) => {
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
        void workbenchService?.maybeAutoExtract(sessionId, cwd)
      },
      (signal) => {
        // 设计信号只负责把右侧画布切过去；是否当前项目由渲染层判断。
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('design:signal', signal)
        }
      },
      (signal) => {
        // 视频信号同理：模型调 video_open 时让左侧切到视频页，不传业务数据。
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('video:signal', signal)
        }
      },
      (event) => workbenchService?.recordInjection(event),
    )
    taskWatcher.start()
    // 预览只剩设备模拟与系统浏览器两个 IPC；窗口生命周期不再由主进程维护。
    registerPreviewIpc()
    // 手机访问地址需要在点击后复制；走主进程剪贴板，避免 file:// 页面
    // 因窗口未聚焦时 navigator.clipboard 被浏览器拒绝。
    ipcMain.handle('clipboard:write', (_event, text: unknown) => {
      if (typeof text !== 'string' || !text || text.length > 10_000) return
      clipboard.writeText(text)
    })
    // 终端粘贴由主进程读剪贴板：渲染进程的 navigator.clipboard.readText()
    // 在窗口未聚焦或权限收紧时会被直接拒绝，导致粘贴静默失败。
    ipcMain.handle('clipboard:read', () => clipboard.readText())

    await ensureMainWindow()
    // 预览控制口要在 DSH 启动前写好，插件读取后面的控制文件；
    // 监听随机端口，避免和用户本机其他服务冲突。
    if (mainWindow && engine) {
      previewControlService = new PreviewControlService(
        mainWindow,
        engine.state().dshHome,
        join(app.getPath('userData'), 'preview-shots')
      )
      await previewControlService.start().catch((error: unknown) => {
        console.error('[preview-control] start failed', error)
        previewControlService = null
      })
    }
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
    // 启动画面退出后，渲染层通过 shot:prewarm 请求预热截图窗口。
    void engine.start()

    app.on('activate', () => {
      // 隐藏的截图覆盖窗也会算在 getAllWindows() 里，不能再用它判断主窗是否存在。
      if (!mainWindow || mainWindow.isDestroyed()) void ensureMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', (event) => {
    if (quitCleanupDone) return
    // 先拦下退出，等插件把项目服务 terminate/taskkill 完；否则 DSH 一死，
    // 插件路由和它记录的 pid 都没了，cmd 包装的孙进程会留成孤儿。
    event.preventDefault()
    if (quitStarted) return
    quitStarted = true
    void cleanupBeforeQuit()
      .catch((error) => console.error('[quit] 清理失败', error))
      .finally(() => {
        quitCleanupDone = true
        app.quit()
      })
  })

  const shutdown = (): void => {
    if (quitCleanupDone) {
      app.exit(0)
      return
    }
    if (quitStarted) return
    quitStarted = true
    // SIGTERM/SIGINT 也走同一套清理；开发时最多等插件几秒，换来不留后台服务。
    void cleanupBeforeQuit()
      .catch((error) => console.error('[quit] 清理失败', error))
      .finally(() => {
        quitCleanupDone = true
        app.exit(0)
      })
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

/**
 * 找窗口/任务栏图标。开发态 out/main 在仓库 out/ 下，图标在 <root>/build；
 * 打包后 app 在 resources/app，图标随 out 一起复制到 app/build。两处都找不到就返回
 * undefined，让 Electron 用可执行文件自带图标兜底，不能因为图标缺失影响启动。
 */
function resolveWindowIcon(): string | undefined {
  const candidates = [
    join(__dirname, '../../build/icon.ico'),
    join(process.resourcesPath || '', 'app/build/icon.ico'),
  ]
  return candidates.find((candidate) => candidate && existsSync(candidate))
}

/**
 * 主窗口只允许停留在应用自己的入口。开发态是 Vite dev server 的 origin，
 * 打包态是 index.html 的 file 路径；任何其他导航都交给系统浏览器。
 *
 * 这不是可选的体验优化：preload 按 BrowserWindow 注入，主窗口一旦被
 * 工作区里的恶意 Markdown 导航到外部页面，外部页面同样能拿到
 * window.personWorkbench，从而越过本机文件/IPC 边界。
 */
function isAppNavigation(url: string): boolean {
  try {
    const target = new URL(url)
    const entry = process.env.ELECTRON_RENDERER_URL
      ? new URL(process.env.ELECTRON_RENDERER_URL)
      : new URL(pathToFileURL(join(__dirname, '../renderer/index.html')).toString())
    if (entry.protocol === 'file:') {
      return target.protocol === 'file:' && target.pathname === entry.pathname
    }
    return target.origin === entry.origin
  } catch {
    return false
  }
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
    // 窗口/任务栏图标：开发态与打包态产物布局不同，按两个候选路径找，找不到就让 Electron 用默认图标。
    icon: resolveWindowIcon(),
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

  // 主窗口自身的页面导航也必须白名单；否则工作区里的 Markdown 链接
  // 可以把带 preload 的窗口导航到外部 HTTPS 页面。
  const guardMainWindowNavigation = (event: Electron.Event, url: string): void => {
    if (isAppNavigation(url)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  }
  mainWindow.webContents.on('will-navigate', guardMainWindowNavigation)
  mainWindow.webContents.on('will-redirect', guardMainWindowNavigation)

  // DSH 在 webview 里时，快捷键事件不会冒泡到壳页面；设置键由主进程转给壳一次。
  // 只监听 guest，不监听主窗口，避免录制快捷键时被主进程提前拦截。
  // 预览页里的 window.open / target=_blank：Electron 默认直接拒绝（点了没反应）。
  // 回环地址打开一个同 partition 的应用内新窗口，外部链接仍然交给系统浏览器；
  // DSH 自己的页面不走新窗口，避免把引擎页面复制出第二份。
  const openPreviewPopup = (url: string): void => {
    if (!mainWindow) return
    const popup = new BrowserWindow({
      width: 1024,
      height: 760,
      parent: mainWindow,
      title: '预览',
      webPreferences: {
        partition: PREVIEW_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    })
    popup.webContents.setWindowOpenHandler(({ url: next }) => {
      if (isLoopbackHttpUrl(next)) openPreviewPopup(next)
      else if (/^https?:\/\//i.test(next)) void shell.openExternal(next)
      return { action: 'deny' }
    })
    popup.webContents.on('will-navigate', (event, next) => {
      if (isLoopbackHttpUrl(next)) return
      event.preventDefault()
      if (/^https?:\/\//i.test(next)) void shell.openExternal(next)
    })
    void popup.loadURL(url).catch(() => undefined)
  }

  mainWindow.webContents.on('did-attach-webview', (_event, contents) => {
    if (contents.session !== session.fromPartition(PREVIEW_PARTITION)) {
      contents.on('did-fail-load', (_event, code, _description, _url, main) => {
        if (main) console.warn('[dsh-view] load failed', code)
      })
      contents.on('render-process-gone', (_event, details) => console.warn('[dsh-view]', details.reason))
    }
    contents.setWindowOpenHandler(({ url }) => {
      const isPreview = contents.session === session.fromPartition(PREVIEW_PARTITION)
      if (isLoopbackHttpUrl(url)) {
        // 预览要的是「新标签页」这个行为，所以开应用内窗口；DSH 页面里的
        // 回环链接只是页面跳转，交回系统浏览器更省事。
        if (isPreview) openPreviewPopup(url)
        else void shell.openExternal(url)
      } else if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })
    // 页面内导航：预览页只允许回环地址；DSH 引擎页额外收紧到本次引擎端口，
    // 避免内嵌页被导航到本机其他服务后仍留在应用窗口里。
    const isPreview = contents.session === session.fromPartition(PREVIEW_PARTITION)
    contents.on('will-navigate', (event, url) => {
      const allowed = isPreview ? isLoopbackHttpUrl(url) : isEngineHttpUrl(url, engine?.state().port ?? null)
      if (allowed) return
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    })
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
    // 内嵌页一律按最小权限初始化：即使页面自己写了 webpreferences，也不允许打开 Node/关闭同源策略。
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    webPreferences.allowRunningInsecureContent = false
    webPreferences.navigateOnDragDrop = false
    // DSH 只允许嵌本次拉起的引擎端口；项目预览 webview 用独立 partition，
    // 额外放行回环 http(s)，仍然拒绝外部站点和带凭据的地址。
    const port = engine?.state().port ?? null
    const source = params.src ?? ''
    // 引擎 webview 必须使用默认 session：自定义 partition 会绕开默认会话里的权限/代理设置。
    const engineAllowed =
      isEngineHttpUrl(source, port) &&
      (params.partition === undefined || params.partition === '')
    const previewAllowed = params.partition === PREVIEW_PARTITION && isLoopbackHttpUrl(source)
    if (!engineAllowed && !previewAllowed) event.preventDefault()
  })

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    await mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // 焦点的变化通常意味着用户切到了目标应用；稍后预热一帧，减少
  // “按下快捷键先看到上一次桌面”的窗口期。
}
