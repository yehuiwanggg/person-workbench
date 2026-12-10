import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import type { MobileRemoteDevice, MobileRemoteState } from '../../../../shared/mobile-remote'
import { DEFAULT_CONTROL_PLANE_URL } from '../../../../shared/mobile-remote'

type AuthMode = 'login' | 'register'

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // Electron 主进程异常会被包一层 IPC 前缀，这里只留原因。
  return text.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

function formatRemaining(expiresAt: string): string {
  const seconds = Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function MobileRemoteSection(): ReactElement {
  const [state, setState] = useState<MobileRemoteState | null>(null)
  const [devices, setDevices] = useState<MobileRemoteDevice[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [serverUrl, setServerUrl] = useState('')
  const [mode, setMode] = useState<AuthMode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [workbenchName, setWorkbenchName] = useState('')
  const [remaining, setRemaining] = useState('')
  // 配对成功是一个一次性事件：状态里的 pairing 变空时重拉设备列表，否则列表停在配对前的快照。
  const hadPairing = useRef(false)

  const reloadDevices = (): void => {
    void window.personWorkbench.mobileRemote
      .listDevices()
      .then(setDevices)
      .catch(() => undefined)
  }

  useEffect(() => {
    let alive = true
    const apply = (next: MobileRemoteState): void => {
      if (!alive) return
      const wasPairing = hadPairing.current
      hadPairing.current = Boolean(next.pairing)
      setState(next)
      setServerUrl(next.serverUrl)
      setWorkbenchName((current) => current || next.workbench?.name || '')
      if (wasPairing && !next.pairing) reloadDevices()
    }
    void window.personWorkbench.mobileRemote
      .getState()
      .then(apply)
      .catch((caught) => setError(errorText(caught)))
    const off = window.personWorkbench.mobileRemote.onChanged(apply)
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    if (!state?.signedIn) {
      setDevices([])
      return
    }
    let alive = true
    void window.personWorkbench.mobileRemote
      .listDevices()
      .then((next) => {
        if (alive) setDevices(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [state?.signedIn, state?.user?.id])

  useEffect(() => {
    if (!state?.pairing) {
      setRemaining('')
      return
    }
    const expiresAt = state.pairing.expiresAt
    const tick = (): void => setRemaining(formatRemaining(expiresAt))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [state?.pairing, state?.pairing?.pairingId, state?.pairing?.expiresAt])

  const run = async (action: () => Promise<MobileRemoteState>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      setState(await action())
      return true
    } catch (caught) {
      setError(errorText(caught))
      try {
        setState(await window.personWorkbench.mobileRemote.getState())
      } catch {
        // 状态读取失败时保留上一条错误即可。
      }
      return false
    } finally {
      setBusy(false)
    }
  }

  const submitAuth = (event: FormEvent): void => {
    event.preventDefault()
    const action =
      mode === 'register'
        ? () => window.personWorkbench.mobileRemote.register({ username, password, displayName })
        : () => window.personWorkbench.mobileRemote.login({ username, password })
    void run(action).then((ok) => {
      if (ok) setPassword('')
    })
  }

  const revoke = (device: MobileRemoteDevice): void => {
    if (!window.confirm(`吊销设备「${device.name}」？该设备将立即失去全部工作台授权。`)) return
    setBusy(true)
    setError(null)
    void window.personWorkbench.mobileRemote
      .revokeDevice(device.id)
      .then(setDevices)
      .catch((caught) => setError(errorText(caught)))
      .finally(() => setBusy(false))
  }

  if (!state) return <div className="settings-state">正在读取…</div>

  return (
    <div className="mobile-remote">
      <div className="settings-row">
        <div className="settings-label">
          <span className="settings-label-title">控制面地址</span>
        </div>
        <input
          className="settings-input mobile-remote-url"
          value={serverUrl}
          disabled={busy || state.signedIn}
          aria-label="控制面地址"
          placeholder={DEFAULT_CONTROL_PLANE_URL}
          onChange={(event) => setServerUrl(event.target.value)}
        />
        <button
          type="button"
          className="settings-mini"
          disabled={busy || state.signedIn || serverUrl.trim() === state.serverUrl}
          onClick={() => void run(() => window.personWorkbench.mobileRemote.setServerUrl(serverUrl))}
        >
          保存
        </button>
      </div>

      {!state.signedIn ? (
        <form className="mobile-remote-auth" onSubmit={submitAuth}>
          <div className="settings-row">
            <div className="settings-label">
              <span className="settings-label-title">账号</span>
            </div>
            <div className="settings-presets">
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'login'}
                className={`settings-preset ${mode === 'login' ? 'is-on' : ''}`}
                onClick={() => setMode('login')}
              >
                登录
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'register'}
                className={`settings-preset ${mode === 'register' ? 'is-on' : ''}`}
                onClick={() => setMode('register')}
              >
                注册
              </button>
            </div>
          </div>
          <label className="mobile-remote-field">
            <span>用户名</span>
            <input
              className="settings-input"
              value={username}
              autoComplete="username"
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label className="mobile-remote-field">
            <span>密码</span>
            <input
              className="settings-input"
              type="password"
              value={password}
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {mode === 'register' ? (
            <label className="mobile-remote-field">
              <span>显示名</span>
              <input
                className="settings-input"
                value={displayName}
                placeholder={username}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
          ) : null}
          <div className="mobile-remote-actions">
            <button
              type="submit"
              className="settings-mini is-primary"
              disabled={busy || !username.trim() || !password}
            >
              {mode === 'register' ? '注册并登录' : '登录'}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="settings-row">
            <div className="settings-label">
              <span className="settings-label-title">{state.user?.displayName}</span>
              <span className="settings-label-desc">@{state.user?.username}</span>
            </div>
            <button
              type="button"
              className="settings-mini is-ghost"
              disabled={busy}
              onClick={() => void run(() => window.personWorkbench.mobileRemote.logout())}
            >
              退出登录
            </button>
          </div>

          <div className="settings-row">
            <div className="settings-label">
              <span className="settings-label-title">工作台</span>
              <span className="settings-label-desc">
                {state.workbench
                  ? `${state.workbench.name}${state.workbench.online ? ' · 在线' : ' · 离线'}`
                  : '这台电脑还没有注册'}
              </span>
            </div>
            {state.workbench ? (
              <button
                type="button"
                className="settings-mini is-ghost"
                disabled={busy}
                onClick={() => void run(() => window.personWorkbench.mobileRemote.removeWorkbench())}
              >
                移除
              </button>
            ) : (
              <>
                <input
                  className="settings-input mobile-remote-name"
                  value={workbenchName}
                  placeholder="工作台名称"
                  aria-label="工作台名称"
                  onChange={(event) => setWorkbenchName(event.target.value)}
                />
                <button
                  type="button"
                  className="settings-mini is-primary"
                  disabled={busy || !workbenchName.trim()}
                  onClick={() =>
                    void run(() => window.personWorkbench.mobileRemote.registerWorkbench(workbenchName))
                  }
                >
                  注册
                </button>
              </>
            )}
          </div>

          {state.workbench ? (
            <div className="settings-row">
              <div className="settings-label">
                <span className="settings-label-title">配对码</span>
                <span className="settings-label-desc">
                  {state.pairing
                    ? `剩余 ${remaining}`
                    : state.lastPaired?.deviceName
                      ? `已连接 ${state.lastPaired.deviceName}`
                      : ''}
                </span>
              </div>
              {state.pairing ? (
                <>
                  <span className="mobile-remote-code">{state.pairing.code}</span>
                  <button
                    type="button"
                    className="settings-mini is-ghost"
                    disabled={busy}
                    onClick={() => void run(() => window.personWorkbench.mobileRemote.cancelPairing())}
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="settings-mini is-primary"
                  disabled={busy}
                  onClick={() => void run(() => window.personWorkbench.mobileRemote.startPairing())}
                >
                  生成配对码
                </button>
              )}
            </div>
          ) : null}

          <div className="settings-group">设备</div>
          <div className="mobile-remote-devices">
            {devices.length === 0 ? <div className="mobile-remote-empty">没有已配对设备</div> : null}
            {devices.map((device) => (
              <div className="mobile-remote-device" key={device.id}>
                <div className="settings-label">
                  <span className="settings-label-title">
                    {device.name}
                    {device.revoked ? <span className="mobile-remote-badge is-off">已吊销</span> : null}
                  </span>
                  <span className="settings-label-desc">
                    {device.workbenches.length
                      ? device.workbenches.map((item) => item.name).join('、')
                      : '未授权工作台'}
                  </span>
                </div>
                {!device.revoked ? (
                  <button
                    type="button"
                    className="settings-mini is-ghost"
                    disabled={busy}
                    onClick={() => revoke(device)}
                  >
                    吊销
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </>
      )}

      {error ? <div className="settings-error">{error}</div> : null}
    </div>
  )
}
