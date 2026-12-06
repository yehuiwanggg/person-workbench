import { BrowserWindow, ipcMain, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NotificationPreset, NotificationSettings } from '../../shared/settings'

/**
 * 提示音由主进程播放，而不是 DSH 页面里的 AudioContext。
 *
 * 原因：任务可能是在窗口最小化、焦点在别的应用时完成的；渲染层会被节流，
 * 页面也可能还没加载。这里用一个隐藏窗口持有音频，主进程收到完成事件就能播。
 */
const SOUND_FILES: Record<NotificationPreset, string[]> = {
  system: ['Windows Notify.wav', 'notify.wav'],
  bright: ['Windows Ding.wav', 'ding.wav'],
  soft: ['chimes.wav', 'Windows Notify Messaging.wav'],
  complete: ['tada.wav', 'Windows Notify.wav'],
}

export class NotificationSoundService {
  private readonly getSettings: () => NotificationSettings
  private audioWindow: BrowserWindow | null = null
  private windowReady: Promise<BrowserWindow> | null = null
  private readonly dataUrls = new Map<NotificationPreset, string | null>()

  constructor(getSettings: () => NotificationSettings) {
    this.getSettings = getSettings
  }

  /** 一次 DSH turn 结束。开关关闭时完全不碰音频窗口。 */
  notifyTaskComplete(): void {
    const settings = this.getSettings()
    if (!settings.enabled) return
    void this.play(settings.preset, settings.volume)
  }

  /** 设置里的试听：即使总开关关着也播放，用户才能确认选中的声音。 */
  async test(): Promise<boolean> {
    const settings = this.getSettings()
    return this.play(settings.preset, settings.volume)
  }

  async play(preset: NotificationPreset, volume: number): Promise<boolean> {
    const dataUrl = this.loadPreset(preset)
    if (!dataUrl) {
      // 系统音频文件缺失（非 Windows 或精简系统）时至少给一个系统提示音，
      // 不能静默失败让用户以为提示音功能坏了。
      try {
        shell.beep()
        return true
      } catch {
        return false
      }
    }

    try {
      const win = await this.ensureWindow()
      const safeVolume = Math.min(1, Math.max(0, volume))
      return (await win.webContents.executeJavaScript(
        `(() => {
          try {
            const audio = new Audio(${JSON.stringify(dataUrl)});
            audio.volume = ${safeVolume};
            const playing = audio.play();
            return playing && typeof playing.then === 'function'
              ? playing.then(() => true).catch(() => false)
              : true;
          } catch {
            return false;
          }
        })()`,
        true,
      )) === true
    } catch {
      return false
    }
  }

  dispose(): void {
    this.windowReady = null
    if (this.audioWindow && !this.audioWindow.isDestroyed()) this.audioWindow.destroy()
    this.audioWindow = null
    this.dataUrls.clear()
  }

  private loadPreset(preset: NotificationPreset): string | null {
    if (this.dataUrls.has(preset)) return this.dataUrls.get(preset) ?? null
    const root = process.env.SystemRoot || 'C:\\Windows'
    for (const name of SOUND_FILES[preset] ?? []) {
      const file = join(root, 'Media', name)
      if (!existsSync(file)) continue
      try {
        const dataUrl = `data:audio/wav;base64,${readFileSync(file).toString('base64')}`
        this.dataUrls.set(preset, dataUrl)
        return dataUrl
      } catch {
        // 继续试下一个候选文件。
      }
    }
    this.dataUrls.set(preset, null)
    return null
  }

  private ensureWindow(): Promise<BrowserWindow> {
    if (this.audioWindow && !this.audioWindow.isDestroyed()) return Promise.resolve(this.audioWindow)
    if (this.windowReady) return this.windowReady

    const win = new BrowserWindow({
      width: 1,
      height: 1,
      show: false,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        // 隐藏窗口不能因为后台节流暂停播放，也不需要用户手势才能出声。
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        contextIsolation: true,
        sandbox: true,
      },
    })
    this.audioWindow = win
    win.on('closed', () => {
      if (this.audioWindow === win) this.audioWindow = null
      this.windowReady = null
    })
    this.windowReady = win
      .loadURL('data:text/html;charset=utf-8,<html><body></body></html>')
      .then(() => win)
      .catch((error) => {
        this.windowReady = null
        if (!win.isDestroyed()) win.destroy()
        throw error
      })
    return this.windowReady
  }
}

export function registerNotificationIpc(service: NotificationSoundService): void {
  ipcMain.handle('settings:test-notification', () => service.test())
}