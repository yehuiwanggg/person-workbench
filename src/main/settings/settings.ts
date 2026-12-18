import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { logMainError } from '../log'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SettingsState, ShortcutAction } from '../../shared/settings'
import {
  createDefaultSettings,
  DEFAULT_SHORTCUTS,
  hasAnyModifier,
  hasStrongModifier,
  normalizeAccelerator,
  normalizeChatSettings,
  normalizeNotificationSettings,
  normalizeStartupSettings,
  SHORTCUT_DEFINITIONS,
  shortcutScope,
  validateAccelerator,
} from '../../shared/settings'

interface StoredSettings {
  version?: number
  shortcuts?: Partial<Record<ShortcutAction, string>>
  notifications?: unknown
  chat?: unknown
  startup?: unknown
}

function isShortcutAction(value: string): value is ShortcutAction {
  return SHORTCUT_DEFINITIONS.some((item) => item.action === value)
}

/**
 * 设置持久化与全局快捷键注册。
 *
 * 快捷键是系统级资源：注册失败不能把界面写成成功，否则用户以为能用。
 * 因此这里把“配置文件”和“实际注册结果”分开，state.status 反映运行时结果。
 */
export class SettingsService {
  private readonly file: string
  private state: SettingsState
  private registeredScreenshot: string | null = null
  private captureMode = false
  private readonly onScreenshot: () => void

  constructor(userData: string, onScreenshot: () => void) {
    this.file = join(userData, 'settings.json')
    this.onScreenshot = onScreenshot
    this.state = this.load()
  }

  private load(): SettingsState {
    const defaults = createDefaultSettings()
    if (!existsSync(this.file)) return defaults
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as StoredSettings
      const shortcuts = { ...DEFAULT_SHORTCUTS }
      for (const definition of SHORTCUT_DEFINITIONS) {
        const stored = raw.shortcuts?.[definition.action]
        if (typeof stored !== 'string') continue
        if (stored === '') {
          shortcuts[definition.action] = ''
          continue
        }
        const valid = validateAccelerator(stored, definition.action)
        if (valid) shortcuts[definition.action] = valid
      }
      // 手改配置文件可能写出重复绑定，先出现的那项保留，后面的清空。
      const used = new Set<string>()
      for (const definition of SHORTCUT_DEFINITIONS) {
        const value = shortcuts[definition.action]
        if (!value) continue
        if (used.has(value)) shortcuts[definition.action] = ''
        else used.add(value)
      }
      return {
        ...defaults,
        shortcuts,
        notifications: normalizeNotificationSettings(raw.notifications),
        chat: normalizeChatSettings(raw.chat),
        startup: normalizeStartupSettings(raw.startup),
      }
    } catch (error) {
      logMainError('settings.load', error)
      return defaults
    }
  }

  start(): void {
    const accelerator = this.state.shortcuts.screenshot
    const ok = this.registerScreenshot(accelerator)
    this.state.status.screenshot = ok
      ? { ok: true, error: null }
      : { ok: false, error: `${accelerator} 无法注册，可能已被其他程序占用` }
    // 登录项是系统里的独立状态（用户可能重装过、清过 Run 项、换过目录），
    // 每次启动按配置重新落一次，保证设置页显示“开”就真的会开机启动。
    this.applyLoginItem(this.state.startup.openAtLogin, false)
  }

  getState(): SettingsState {
    return {
      version: 1,
      shortcuts: { ...this.state.shortcuts },
      status: {
        screenshot: { ...this.state.status.screenshot },
        openSettings: { ...this.state.status.openSettings },
      },
      notifications: { ...this.state.notifications },
      chat: { ...this.state.chat },
      startup: { ...this.state.startup },
    }
  }

  setShortcut(action: ShortcutAction, input: string): SettingsState {
    if (!isShortcutAction(action)) throw new Error('未知的快捷键动作')
    const trimmed = input.trim()
    const normalized = trimmed === '' ? '' : (normalizeAccelerator(trimmed) ?? '')

    if (trimmed !== '' && !normalized) throw new Error('快捷键格式无效')
    if (normalized && !hasAnyModifier(normalized)) {
      throw new Error('快捷键至少需要 Ctrl、Alt、Shift 或 Win 修饰键')
    }
    if (normalized && shortcutScope(action) === 'global' && !hasStrongModifier(normalized)) {
      throw new Error('全局快捷键需要 Ctrl、Alt 或 Win 修饰键')
    }

    if (normalized) {
      for (const other of SHORTCUT_DEFINITIONS) {
        if (other.action === action) continue
        if (this.state.shortcuts[other.action] === normalized) {
          throw new Error(`快捷键已被「${other.label}」占用`)
        }
      }
    }

    const previous = this.state.shortcuts[action]
    if (action === 'screenshot') {
      const ok = this.registerScreenshot(normalized)
      if (!ok) {
        // 注册失败时恢复旧键，避免界面显示新键但系统里还是旧键在生效。
        this.registerScreenshot(previous)
        throw new Error(`${normalized} 无法注册，可能已被其他程序占用`)
      }
      this.state.status.screenshot = { ok: true, error: null }
    }

    this.state.shortcuts[action] = normalized
    this.persist()
    this.broadcast()
    return this.getState()
  }

  setNotifications(input: unknown): SettingsState {
    // 提示音只影响“任务完成后播不播、播哪个”，不涉及系统注册，
    // 因此不需要像快捷键那样回滚；统一在这里夹紧音量与预设。
    this.state.notifications = normalizeNotificationSettings(input)
    this.persist()
    this.broadcast()
    return this.getState()
  }

  /**
   * 对话页外观：只影响壳往 webview 里注入的 CSS，不重启引擎，
   * 所以不需要像快捷键那样回滚，保存后直接广播给渲染进程。
   */
  setChat(input: unknown): SettingsState {
    this.state.chat = normalizeChatSettings(input)
    this.persist()
    this.broadcast()
    return this.getState()
  }

  /**
   * 开机自启：先真正写入系统登录项，成功后才改配置文件。
   *
   * 登录项可能被安全软件拦截或注册表权限不足，这时必须报错并保持关闭，
   * 不能像普通开关那样先存值，否则用户会以为已开启、开机却不启动。
   */
  setStartup(input: unknown): SettingsState {
    const next = normalizeStartupSettings(input)
    this.applyLoginItem(next.openAtLogin, true)
    this.state.startup = next
    this.persist()
    this.broadcast()
    return this.getState()
  }

  /**
   * 设置弹窗录制键位时先暂停全局快捷键。
   *
   * 否则用户按 Alt+A 想把它录进输入框，系统会先触发一次截图，弹窗被覆盖层挡住。
   * 录制结束后重新注册当前配置，并把真实注册结果写回 status。
   */
  setCaptureMode(active: boolean): SettingsState {
    if (this.captureMode === active) return this.getState()
    this.captureMode = active
    if (active) {
      this.unregisterScreenshot()
    } else {
      const accelerator = this.state.shortcuts.screenshot
      const ok = this.registerScreenshot(accelerator)
      this.state.status.screenshot = ok
        ? { ok: true, error: null }
        : { ok: false, error: `${accelerator} 无法注册，可能已被其他程序占用` }
      this.broadcast()
    }
    return this.getState()
  }

  resetShortcuts(): SettingsState {
    const previous = this.state.shortcuts.screenshot
    const ok = this.registerScreenshot(DEFAULT_SHORTCUTS.screenshot)
    if (!ok) {
      this.registerScreenshot(previous)
      throw new Error(`${DEFAULT_SHORTCUTS.screenshot} 无法注册，可能已被其他程序占用`)
    }
    this.state.shortcuts = { ...DEFAULT_SHORTCUTS }
    this.state.status.screenshot = { ok: true, error: null }
    this.state.status.openSettings = { ok: true, error: null }
    this.persist()
    this.broadcast()
    return this.getState()
  }

  dispose(): void {
    this.unregisterScreenshot()
  }

  private unregisterScreenshot(): void {
    if (this.registeredScreenshot) {
      globalShortcut.unregister(this.registeredScreenshot)
      this.registeredScreenshot = null
    }
  }

  private registerScreenshot(accelerator: string): boolean {
    this.unregisterScreenshot()
    if (!accelerator) return true
    try {
      if (!globalShortcut.register(accelerator, this.onScreenshot)) return false
      this.registeredScreenshot = accelerator
      return true
    } catch {
      return false
    }
  }

  /**
   * 登录项要拉起的命令。
   *
   * 打包后就是应用自身 exe；源码运行时是 electron.exe 加应用目录，
   * 因为用户平时用「启动.cmd」跑的是 out/ 里的构建产物，登录项必须指向同一份。
   */
  private loginItemCommand(): { path: string; args: string[] } {
    if (app.isPackaged) return { path: process.execPath, args: [] }
    return { path: process.execPath, args: [app.getAppPath()] }
  }

  /** 源码运行没有打包自检：out/ 没构建时开机启动会白屏，先在这里拦下。 */
  private assertLaunchable(): void {
    if (app.isPackaged) return
    const entry = join(app.getAppPath(), 'out', 'renderer', 'index.html')
    if (!existsSync(entry)) {
      throw new Error('缺少构建产物 out/，请先用「启动.cmd」或 npm start 构建一次再开启开机自启')
    }
  }

  /**
   * 把开机自启落到系统登录项。
   *
   * strict 为 true 时设置完立刻回读比对：系统没接受（被拦截、权限不足）
   * 就抛出，让界面显示真实原因；启动时同步则不打扰用户，失败只记日志。
   */
  private applyLoginItem(enabled: boolean, strict: boolean): void {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      if (strict && enabled) throw new Error('当前系统不支持设置开机自启')
      return
    }
    try {
      if (enabled) this.assertLaunchable()
      const command = process.platform === 'win32' ? this.loginItemCommand() : null
      if (command) {
        app.setLoginItemSettings({
          openAtLogin: enabled,
          path: command.path,
          args: command.args,
        })
      } else {
        app.setLoginItemSettings({ openAtLogin: enabled })
      }
      if (!strict) return
      const actual = command
        ? app.getLoginItemSettings({ path: command.path, args: command.args })
        : app.getLoginItemSettings()
      if (actual.openAtLogin !== enabled) {
        throw new Error(
          enabled
            ? '系统没有接受开机自启设置，可能被安全软件拦截'
            : '系统没有移除开机自启，可能被安全软件锁定',
        )
      }
    } catch (error) {
      if (strict) throw error
      logMainError('settings.startup', error)
    }
  }

  private persist(): void {
    const payload = {
      version: 1,
      shortcuts: this.state.shortcuts,
      notifications: this.state.notifications,
      chat: this.state.chat,
      startup: this.state.startup,
    }
    const text = `${JSON.stringify(payload, null, 2)}\n`
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      // 直接覆盖 settings.json 时如果进程崩溃，会留下空文件或半个 JSON，
      // 下次启动全部快捷键回默认。先写同目录临时文件，再原子替换。
      writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600 })
      renameSync(temp, this.file)
    } catch (error) {
      try {
        rmSync(temp, { force: true })
      } catch {
        // 临时文件清理失败不应掩盖真正的写入错误。
      }
      throw error
    }
  }

  private broadcast(): void {
    const state = this.getState()
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('settings:changed', state)
    }
  }
}

export function registerSettingsIpc(service: SettingsService): void {
  ipcMain.handle('settings:get', () => service.getState())
  ipcMain.handle('settings:set-shortcut', (_event, action: unknown, accelerator: unknown) => {
    if (typeof action !== 'string' || typeof accelerator !== 'string') throw new Error('参数无效')
    return service.setShortcut(action as ShortcutAction, accelerator)
  })
  ipcMain.handle('settings:reset-shortcuts', () => service.resetShortcuts())
  ipcMain.handle('settings:set-notifications', (_event, input: unknown) =>
    service.setNotifications(input),
  )
  ipcMain.handle('settings:set-chat', (_event, input: unknown) => service.setChat(input))
  ipcMain.handle('settings:set-startup', (_event, input: unknown) => service.setStartup(input))
  ipcMain.handle('settings:set-capture-mode', (_event, active: unknown) =>
    service.setCaptureMode(active === true),
  )
}
