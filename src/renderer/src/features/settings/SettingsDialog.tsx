import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  DEFAULT_CHAT_SETTINGS,
  DEFAULT_NOTIFICATION_SETTINGS,
  DEFAULT_STARTUP_SETTINGS,
  isModifierOnlyKey,
  keyEventToAccelerator,
  NOTIFICATION_PRESETS,
  SHORTCUT_DEFINITIONS,
  type ChatAppearanceSettings,
  type NotificationPreset,
  type NotificationSettings,
  type SettingsState,
  type ShortcutAction,
  type StartupSettings,
} from '../../../../shared/settings'
import { MobileRemoteSection } from './MobileRemoteSection'
import { RemoteGatewaySection } from './RemoteGatewaySection'

interface SettingsDialogProps {
  open: boolean
  state: SettingsState | null
  onState: (state: SettingsState) => void
  onClose: () => void
}

type SettingsTab = 'notice' | 'view' | 'startup' | 'keys' | 'mobile'

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // Electron 会把主进程异常包成 "Error invoking remote method ..."，
  // 设置界面只需要给用户看真正的错误原因。
  return text.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

/** accelerator 转成键盘上的按键序列；空值表示未绑定。 */
function acceleratorParts(value: string): string[] {
  if (!value) return []
  return value.split('+').filter(Boolean)
}

export function SettingsDialog({ open, state, onState, onClose }: SettingsDialogProps): ReactElement | null {
  const [tab, setTab] = useState<SettingsTab>('notice')
  const [recording, setRecording] = useState<ShortcutAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notifications, setNotifications] = useState<NotificationSettings>(DEFAULT_NOTIFICATION_SETTINGS)
  const [notificationVolume, setNotificationVolume] = useState(
    Math.round(DEFAULT_NOTIFICATION_SETTINGS.volume * 100),
  )
  const [notificationBusy, setNotificationBusy] = useState(false)
  const [notificationError, setNotificationError] = useState<string | null>(null)
  const [notificationNotice, setNotificationNotice] = useState<string | null>(null)
  const [chat, setChat] = useState<ChatAppearanceSettings>(DEFAULT_CHAT_SETTINGS)
  const [chatBusy, setChatBusy] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)
  const [startup, setStartup] = useState<StartupSettings>(DEFAULT_STARTUP_SETTINGS)
  const [startupBusy, setStartupBusy] = useState(false)
  const [startupError, setStartupError] = useState<string | null>(null)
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
    setChat(state.chat)
    setStartup(state.startup)
  }, [open, state])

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const saveChat = async (next: ChatAppearanceSettings): Promise<void> => {
    if (chatBusy) return
    setChatBusy(true)
    setChatError(null)
    try {
      // 保存后主进程会广播 settings:changed，壳按新值重注 CSS，右侧立即生效。
      const saved = await window.personWorkbench.settings.setChat(next)
      onState(saved)
      setChat(saved.chat)
    } catch (caught) {
      setChatError(errorText(caught))
    } finally {
      setChatBusy(false)
    }
  }

  const saveStartup = async (next: StartupSettings): Promise<void> => {
    if (startupBusy) return
    setStartupBusy(true)
    setStartupError(null)
    try {
      // 主进程真正写系统登录项并回读校验，失败时这里拿到具体原因。
      const saved = await window.personWorkbench.settings.setStartup(next)
      onState(saved)
      setStartup(saved.startup)
    } catch (caught) {
      setStartupError(errorText(caught))
    } finally {
      setStartupBusy(false)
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

  if (!open) return null

  const shortcutCount = SHORTCUT_DEFINITIONS.length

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
          <nav className="settings-nav" role="tablist" aria-label="设置分区">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'notice'}
              className={`settings-nav-row ${tab === 'notice' ? 'is-on' : ''}`}
              onClick={() => setTab('notice')}
            >
              通知
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'view'}
              className={`settings-nav-row ${tab === 'view' ? 'is-on' : ''}`}
              onClick={() => setTab('view')}
            >
              界面
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'startup'}
              className={`settings-nav-row ${tab === 'startup' ? 'is-on' : ''}`}
              onClick={() => setTab('startup')}
            >
              启动
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'keys'}
              className={`settings-nav-row ${tab === 'keys' ? 'is-on' : ''}`}
              onClick={() => setTab('keys')}
            >
              快捷键<span className="settings-nav-count">{shortcutCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'mobile'}
              className={`settings-nav-row ${tab === 'mobile' ? 'is-on' : ''}`}
              onClick={() => setTab('mobile')}
            >
              手机
            </button>
          </nav>

          <div className="settings-main">
            {tab === 'notice' ? (
              <section role="tabpanel" aria-label="通知">
                <div className="settings-row">
                  <div className="settings-label">
                    <span className="settings-label-title">任务完成提示音</span>
                    <span className="settings-label-desc">只在窗口不在前台时响</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notifications.enabled}
                    aria-label="任务完成提示音"
                    disabled={notificationBusy}
                    className={`settings-switch ${notifications.enabled ? 'is-on' : ''}`}
                    onClick={() =>
                      void saveNotifications({ ...notifications, enabled: !notifications.enabled })
                    }
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-label">
                    <span className="settings-label-title">提示音</span>
                  </div>
                  <div className="settings-presets" role="radiogroup" aria-label="提示音">
                    {NOTIFICATION_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={notifications.preset === preset.id}
                        disabled={notificationBusy || !notifications.enabled}
                        className={`settings-preset ${notifications.preset === preset.id ? 'is-on' : ''}`}
                        onClick={() =>
                          void saveNotifications({
                            ...notifications,
                            preset: preset.id as NotificationPreset,
                          })
                        }
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="settings-mini"
                    disabled={notificationBusy || !notifications.enabled}
                    onClick={() => void testNotification()}
                  >
                    试听
                  </button>
                </div>

                <div className="settings-row">
                  <div className="settings-label">
                    <span className="settings-label-title">音量</span>
                  </div>
                  <div className="settings-volume">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={notificationVolume}
                      disabled={notificationBusy || !notifications.enabled}
                      aria-label="音量"
                      style={{ ['--fill' as string]: `${notificationVolume}%` }}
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
                    <span className="settings-volume-value">{notificationVolume}%</span>
                  </div>
                </div>

                {notificationError ? <div className="settings-error">{notificationError}</div> : null}
              </section>
            ) : tab === 'view' ? (
              <section role="tabpanel" aria-label="界面">
                <div className="settings-row">
                  <div className="settings-label">
                    <span className="settings-label-title">显示 DSH 侧边栏</span>
                    <span className="settings-label-desc">
                      关闭时右侧只留对话；开着可以直接在 DSH 里切会话、进插件面板
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!chat.hideSidebar}
                    aria-label="显示 DSH 侧边栏"
                    disabled={chatBusy}
                    className={`settings-switch ${!chat.hideSidebar ? 'is-on' : ''}`}
                    onClick={() => void saveChat({ ...chat, hideSidebar: !chat.hideSidebar })}
                  />
                </div>

                <div className="settings-row">
                  <div className="settings-label">
                    <span className="settings-label-title">说明</span>
                    <span className="settings-label-desc">
                      改动立即作用于右侧对话，不需要重启引擎
                    </span>
                  </div>
                </div>

                {chatError ? <div className="settings-error">{chatError}</div> : null}
              </section>
            ) : tab === 'startup' ? (
              <section role="tabpanel" aria-label="启动">
                <div className="settings-row">
                  <div className="settings-label">
                    <span className="settings-label-title">登录时自动启动</span>
                    <span className="settings-label-desc">登录 Windows 后自动打开工作台</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={startup.openAtLogin}
                    aria-label="登录时自动启动"
                    disabled={startupBusy}
                    className={`settings-switch ${startup.openAtLogin ? 'is-on' : ''}`}
                    onClick={() =>
                      void saveStartup({ ...startup, openAtLogin: !startup.openAtLogin })
                    }
                  />
                </div>

                {startupError ? <div className="settings-error">{startupError}</div> : null}
              </section>
            ) : tab === 'keys' ? (
              <section role="tabpanel" aria-label="快捷键">
                {SHORTCUT_DEFINITIONS.map((definition) => {
                  const value = state?.shortcuts[definition.action] ?? ''
                  const status = state?.status[definition.action]
                  const isRecording = recording === definition.action
                  const parts = acceleratorParts(value)
                  return (
                    <div className="settings-row settings-key-row" key={definition.action}>
                      <div className="settings-label settings-label-inline">
                        <span className="settings-label-title">{definition.label}</span>
                        <span className={`settings-scope ${definition.scope === 'global' ? 'is-global' : 'is-local'}`}>
                          {definition.scope === 'global' ? '全局' : '应用内'}
                        </span>
                      </div>
                      <div className="settings-kbd" aria-label={value || '未绑定'}>
                        {isRecording ? (
                          <span className="settings-recording">按下快捷键…</span>
                        ) : parts.length ? (
                          parts.map((part, index) => <kbd key={`${part}-${index}`}>{part}</kbd>)
                        ) : (
                          <span className="settings-unbound">未绑定</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="settings-mini"
                        onClick={() => void startRecording(definition.action)}
                        disabled={busy || (recording !== null && !isRecording)}
                        title="点击后按下新的快捷键；Esc 取消，Delete 清除"
                      >
                        {isRecording ? '取消' : '修改'}
                      </button>
                      <button
                        type="button"
                        className="settings-mini is-ghost"
                        disabled={busy || !value || isRecording}
                        title="清除这个快捷键"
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
                      >
                        清除
                      </button>
                      {!isRecording && status && !status.ok ? (
                        <div className="settings-key-error">{status.error}</div>
                      ) : null}
                    </div>
                  )
                })}
              </section>
            ) : (
              <section role="tabpanel" aria-label="手机远程">
                <RemoteGatewaySection />
                <MobileRemoteSection />
              </section>
            )}

            {error ? <div className="settings-error">{error}</div> : null}
          </div>
        </div>

        <footer className="settings-foot">
          <button type="button" className="settings-mini is-ghost" onClick={() => void reset()} disabled={busy || recording !== null}>
            恢复默认
          </button>
          <span className="settings-state">{notificationNotice ?? (state ? '' : '正在读取设置…')}</span>
          <button type="button" className="settings-mini is-primary" onClick={close}>
            完成
          </button>
        </footer>
      </section>
    </div>
  )
}
