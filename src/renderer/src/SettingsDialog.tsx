import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  isModifierOnlyKey,
  keyEventToAccelerator,
  NOTIFICATION_PRESETS,
  SHORTCUT_DEFINITIONS,
  type NotificationPreset,
  type NotificationSettings,
  type SettingsState,
  type ShortcutAction,
} from '../../shared/settings'
import {
  DEFAULT_HINDSIGHT_API_URL,
  DEFAULT_HINDSIGHT_BANK,
  DEFAULT_HINDSIGHT_DAEMON_API_URL,
  type HindsightServerMode,
  type HindsightSettingsView,
} from '../../shared/hindsight'

interface SettingsDialogProps {
  open: boolean
  state: SettingsState | null
  onState: (state: SettingsState) => void
  onClose: () => void
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // Electron 会把主进程异常包成 "Error invoking remote method ..."，
  // 设置界面只需要给用户看真正的错误原因。
  return text.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function SettingsDialog({ open, state, onState, onClose }: SettingsDialogProps): ReactElement | null {
  const [recording, setRecording] = useState<ShortcutAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hindsight, setHindsight] = useState<HindsightSettingsView | null>(null)
  const [hindsightApiUrl, setHindsightApiUrl] = useState(DEFAULT_HINDSIGHT_API_URL)
  const [hindsightBankId, setHindsightBankId] = useState(DEFAULT_HINDSIGHT_BANK)
  const [hindsightServerMode, setHindsightServerMode] = useState<HindsightServerMode>('cloud')
  const [hindsightToken, setHindsightToken] = useState('')
  const [hindsightBusy, setHindsightBusy] = useState(false)
  const [hindsightError, setHindsightError] = useState<string | null>(null)
  const [hindsightNotice, setHindsightNotice] = useState<string | null>(null)
  const [notifications, setNotifications] = useState<NotificationSettings>(DEFAULT_NOTIFICATION_SETTINGS)
  const [notificationVolume, setNotificationVolume] = useState(
    Math.round(DEFAULT_NOTIFICATION_SETTINGS.volume * 100),
  )
  const [notificationBusy, setNotificationBusy] = useState(false)
  const [notificationError, setNotificationError] = useState<string | null>(null)
  const [notificationNotice, setNotificationNotice] = useState<string | null>(null)
  const panelRef = useRef<HTMLElement>(null)

  const close = (): void => {
    if (recording) {
      setRecording(null)
      void window.personWorkbench.settings.setCaptureMode(false).catch(() => undefined)
    }
    setError(null)
    onClose()
  }

  useEffect(() => {
    if (open) panelRef.current?.focus()
    else setRecording(null)
  }, [open])

  useEffect(() => {
    if (!open || !state) return
    setNotifications(state.notifications)
    setNotificationVolume(Math.round(state.notifications.volume * 100))
  }, [open, state])

  useEffect(() => {
    if (!open) return
    let alive = true
    setHindsightError(null)
    setHindsightNotice(null)
    void window.personWorkbench.hindsight
      .getSettings()
      .then((next) => {
        if (!alive) return
        setHindsight(next)
        setHindsightApiUrl(next.apiUrl)
        setHindsightBankId(next.bankId)
        setHindsightServerMode(next.serverMode)
        setHindsightToken('')
      })
      .catch((caught) => {
        if (alive) setHindsightError(errorText(caught))
      })
    return () => {
      alive = false
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || recording) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // close 只依赖当前 recording，随 recording 重建监听即可。
  }, [open, recording])

  useEffect(() => {
    if (!recording) return
    const action = recording
    let committing = false

    const commit = async (accelerator: string): Promise<void> => {
      if (committing) return
      committing = true
      setBusy(true)
      setError(null)
      try {
        await window.personWorkbench.settings.setCaptureMode(false)
        const next = await window.personWorkbench.settings.setShortcut(action, accelerator)
        onState(next)
        setRecording(null)
      } catch (caught) {
        setError(errorText(caught))
        setRecording(null)
        void window.personWorkbench.settings.setCaptureMode(false).catch(() => undefined)
      } finally {
        committing = false
        setBusy(false)
      }
    }

    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(null)
        void window.personWorkbench.settings.setCaptureMode(false).catch(() => undefined)
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        void commit('')
        return
      }
      if (isModifierOnlyKey(event.key)) return
      const accelerator = keyEventToAccelerator(event)
      if (!accelerator) {
        setError('快捷键至少需要 Ctrl、Alt、Shift 或 Win 修饰键')
        return
      }
      void commit(accelerator)
    }

    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, onState])

  const startRecording = async (action: ShortcutAction): Promise<void> => {
    if (busy || recording) return
    setError(null)
    try {
      // 录制期间必须先摘掉全局快捷键，否则按 Alt+A 会先触发截图。
      await window.personWorkbench.settings.setCaptureMode(true)
      setRecording(action)
    } catch (caught) {
      setError(errorText(caught))
    }
  }

  const reset = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await window.personWorkbench.settings.setCaptureMode(false)
      const next = await window.personWorkbench.settings.resetShortcuts()
      onState(next)
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  const saveNotifications = async (next: NotificationSettings): Promise<void> => {
    if (notificationBusy) return
    setNotificationBusy(true)
    setNotificationError(null)
    setNotificationNotice(null)
    try {
      const saved = await window.personWorkbench.settings.setNotifications(next)
      onState(saved)
      setNotifications(saved.notifications)
      setNotificationVolume(Math.round(saved.notifications.volume * 100))
      setNotificationNotice('已保存')
    } catch (caught) {
      setNotificationError(errorText(caught))
    } finally {
      setNotificationBusy(false)
    }
  }

  const testNotification = async (): Promise<void> => {
    if (notificationBusy) return
    setNotificationBusy(true)
    setNotificationError(null)
    setNotificationNotice(null)
    try {
      // 试听按当前滑块值先保存，再播放；这样听到的就是实际会用的音量/预设。
      const saved = await window.personWorkbench.settings.setNotifications({
        ...notifications,
        volume: notificationVolume / 100,
      })
      onState(saved)
      setNotifications(saved.notifications)
      const ok = await window.personWorkbench.settings.testNotification()
      setNotificationNotice(ok ? '已试听' : '试听失败')
    } catch (caught) {
      setNotificationError(errorText(caught))
    } finally {
      setNotificationBusy(false)
    }
  }

  const saveHindsight = async (): Promise<void> => {
    if (hindsightBusy) return
    setHindsightBusy(true)
    setHindsightError(null)
    setHindsightNotice(null)
    try {
      const next = await window.personWorkbench.hindsight.saveSettings({
        apiUrl: hindsightApiUrl,
        bankId: hindsightBankId,
        serverMode: hindsightServerMode,
        ...(hindsightToken.trim() ? { token: hindsightToken } : {}),
      })
      setHindsight(next)
      setHindsightApiUrl(next.apiUrl)
      setHindsightBankId(next.bankId)
      setHindsightServerMode(next.serverMode)
      setHindsightToken('')
      const overview = await window.personWorkbench.hindsight.overview(true)
      setHindsightNotice(
        overview.status === 'ready'
          ? '已连接'
          : overview.status === 'unconfigured'
            ? '已保存，尚未配置 Token'
            : '已保存，连接失败',
      )
    } catch (caught) {
      setHindsightError(errorText(caught))
    } finally {
      setHindsightBusy(false)
    }
  }

  if (!open) return null

  return (
    <div
      className="settings-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <section
        ref={panelRef}
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
      >
        <header className="settings-head">
          <h2 id="settings-title">设置</h2>
          <button type="button" className="settings-close" onClick={close} title="关闭设置">
            ×
          </button>
        </header>

        <div className="settings-body">
          <div className="settings-section-title">快捷键</div>
          <div className="shortcut-list">
            {SHORTCUT_DEFINITIONS.map((definition) => {
              const value = state?.shortcuts[definition.action] ?? ''
              const status = state?.status[definition.action]
              const isRecording = recording === definition.action
              return (
                <div className="shortcut-row" key={definition.action}>
                  <div className="shortcut-name">
                    <strong>{definition.label}</strong>
                    <span className={`scope scope-${definition.scope}`}>
                      {definition.scope === 'global' ? '全局' : '应用内'}
                    </span>
                  </div>
                  <div className="shortcut-control">
                    <button
                      type="button"
                      className={`shortcut-key ${isRecording ? 'is-recording' : ''}`}
                      onClick={() => void startRecording(definition.action)}
                      disabled={busy || (recording !== null && !isRecording)}
                      title="点击后按下新的快捷键；Esc 取消，Delete 清除"
                    >
                      {isRecording ? '按下快捷键…' : value || '未绑定'}
                    </button>
                    <button
                      type="button"
                      className="shortcut-clear"
                      onClick={() => {
                        if (busy) return
                        setBusy(true)
                        setError(null)
                        void window.personWorkbench.settings
                          .setCaptureMode(false)
                          .then(() => window.personWorkbench.settings.setShortcut(definition.action, ''))
                          .then(onState)
                          .catch((caught) => setError(errorText(caught)))
                          .finally(() => setBusy(false))
                      }}
                      disabled={busy || !value}
                      title="清除这个快捷键"
                    >
                      清除
                    </button>
                  </div>
                  {isRecording ? <div className="shortcut-hint">Esc 取消 · Delete 清除</div> : null}
                  {!isRecording && status && !status.ok ? (
                    <div className="shortcut-error">{status.error}</div>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="settings-section-title settings-section-gap">任务完成提示音</div>
          <div className="notification-settings">
            <label className="notification-toggle">
              <input
                type="checkbox"
                checked={notifications.enabled}
                disabled={notificationBusy}
                onChange={(event) => {
                  void saveNotifications({ ...notifications, enabled: event.target.checked })
                }}
              />
              <span>任务完成时播放</span>
            </label>
            <label className="hindsight-field notification-preset">
              <span>提示音</span>
              <select
                value={notifications.preset}
                disabled={notificationBusy || !notifications.enabled}
                onChange={(event) => {
                  void saveNotifications({
                    ...notifications,
                    preset: event.target.value as NotificationPreset,
                  })
                }}
              >
                {NOTIFICATION_PRESETS.map((preset) => (
                  <option value={preset.id} key={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="hindsight-field notification-volume">
              <span>音量 {notificationVolume}%</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={notificationVolume}
                disabled={notificationBusy || !notifications.enabled}
                onChange={(event) => setNotificationVolume(Number(event.target.value))}
                onPointerUp={() => {
                  void saveNotifications({ ...notifications, volume: notificationVolume / 100 })
                }}
                onKeyUp={() => {
                  void saveNotifications({ ...notifications, volume: notificationVolume / 100 })
                }}
                onBlur={() => {
                  void saveNotifications({ ...notifications, volume: notificationVolume / 100 })
                }}
              />
            </label>
            <button
              type="button"
              className="notification-test"
              onClick={() => void testNotification()}
              disabled={notificationBusy}
            >
              试听
            </button>
          </div>
          {notificationError ? <div className="settings-error">{notificationError}</div> : null}

          <div className="settings-section-title settings-section-gap">Hindsight</div>
          <div className="hindsight-settings">
            <label className="hindsight-field">
              <span>API 地址</span>
              <input
                value={hindsightApiUrl}
                onChange={(event) => setHindsightApiUrl(event.target.value)}
                placeholder="https://api.hindsight.vectorize.io"
                spellCheck={false}
                disabled={hindsightServerMode === 'daemon'}
                title={hindsightServerMode === 'daemon' ? '本机 daemon 地址由 apiPort 决定（默认 9077）' : undefined}
              />
            </label>
            <label className="hindsight-field">
              <span>记忆库</span>
              <input
                value={hindsightBankId}
                onChange={(event) => setHindsightBankId(event.target.value)}
                placeholder={DEFAULT_HINDSIGHT_BANK}
                spellCheck={false}
              />
            </label>
            <label className="hindsight-field">
              <span>服务模式</span>
              <select
                value={hindsightServerMode}
                onChange={(event) => {
                  const mode = event.target.value as HindsightServerMode
                  setHindsightServerMode(mode)
                  // daemon 的地址由 Hindsight 插件按 apiPort 解析，界面跟随切到本机地址，
                  // 避免保存后仍显示 Cloud 地址、实际却连 127.0.0.1 的错位。
                  if (mode === 'daemon') {
                    setHindsightApiUrl(DEFAULT_HINDSIGHT_DAEMON_API_URL)
                  } else if (
                    hindsightApiUrl.replace(/\/+$/, '') === DEFAULT_HINDSIGHT_DAEMON_API_URL
                  ) {
                    setHindsightApiUrl(DEFAULT_HINDSIGHT_API_URL)
                  }
                }}
              >
                <option value="cloud">Cloud</option>
                <option value="self-hosted">自建服务</option>
                <option value="daemon">本机 daemon</option>
              </select>
            </label>
            <label className="hindsight-field">
              <span>API Token</span>
              <input
                type="password"
                value={hindsightToken}
                onChange={(event) => setHindsightToken(event.target.value)}
                placeholder={hindsight?.tokenPresent ? '已配置，留空保持不变' : '未配置'}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          {hindsightError ? <div className="settings-error">{hindsightError}</div> : null}

          {error ? <div className="settings-error">{error}</div> : null}

          <footer className="settings-footer">
            <span className="settings-state">
              {notificationNotice ?? hindsightNotice ?? (state ? '' : '正在读取设置…')}
            </span>
            <button type="button" onClick={() => void saveHindsight()} disabled={hindsightBusy}>
              {hindsightBusy ? '保存中…' : '保存 Hindsight'}
            </button>
            <button type="button" onClick={() => void reset()} disabled={busy || recording !== null}>
              恢复默认
            </button>
          </footer>
        </div>
      </section>
    </div>
  )
}