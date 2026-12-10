import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { RemoteGatewayState } from '../../../../shared/remote-gateway'
import { DEFAULT_PUBLIC_GATEWAY_URL } from '../../../../shared/mobile-remote'

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function RemoteGatewaySection(): ReactElement {
  const [state, setState] = useState<RemoteGatewayState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [publicUrl, setPublicUrl] = useState('')

  useEffect(() => {
    let alive = true
    void window.personWorkbench.remoteGateway
      .getState()
      .then((next) => {
        if (alive) {
          setState(next)
          setPublicUrl((current) => current || next.publicUrl)
        }
      })
      .catch((caught) => {
        if (alive) setError(errorText(caught))
      })
    return () => {
      alive = false
    }
  }, [])

  const run = async (action: () => Promise<RemoteGatewayState>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setState(await action())
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(false)
    }
  }

  const copy = async (label: string, value: string): Promise<void> => {
    try {
      await window.personWorkbench.clipboard.writeText(value)
      setCopied(label)
      setTimeout(() => setCopied((current) => (current === label ? null : current)), 1500)
    } catch (caught) {
      setError(errorText(caught))
    }
  }

  if (!state) return <div className="settings-state">正在读取…</div>

  return (
    <div className="remote-gateway">
      <div className="settings-group">本机网关</div>
      <div className="settings-row">
        <div className="settings-label">
          <span className="settings-label-title">公网网关地址</span>
          <span className="settings-label-desc">
            {state.publicUrl || '手机远程经隧道访问时填这个地址'}
          </span>
        </div>
        <input
          className="settings-input mobile-remote-name"
          value={publicUrl}
          placeholder={DEFAULT_PUBLIC_GATEWAY_URL || 'http://公网地址:8792/remote-gateway'}
          aria-label="公网网关地址"
          onChange={(event) => setPublicUrl(event.target.value)}
        />
        <button
          type="button"
          className="settings-mini is-ghost"
          disabled={busy || publicUrl.trim() === state.publicUrl}
          onClick={() => void run(() => window.personWorkbench.remoteGateway.setPublicUrl(publicUrl))}
        >
          保存
        </button>
      </div>
      <div className="settings-row">
        <div className="settings-label">
          <span className="settings-label-title">手机绑定</span>
          <span className="settings-label-desc">
            {state.workbenchId ? `${state.workbenchId} · ${state.pairedDevices} 台设备` : '未绑定控制面工作台'}
          </span>
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-label">
          <span className="settings-label-title">局域网访问</span>
          <span className="settings-label-desc">
            {state.lanEnabled ? '手机可通过局域网连接' : '只接受本机连接'}
          </span>
        </div>
        <button
          type="button"
          className={`settings-mini ${state.lanEnabled ? 'is-ghost' : 'is-primary'}`}
          disabled={busy}
          onClick={() => void run(() => window.personWorkbench.remoteGateway.setLanEnabled(!state.lanEnabled))}
        >
          {state.lanEnabled ? '关闭' : '开启'}
        </button>
      </div>

      {state.lanEnabled ? (
        <>
          <div className="settings-row remote-gateway-token-row">
            <div className="settings-label">
              <span className="settings-label-title">访问令牌</span>
              <span className="settings-label-desc">App 里填同一个令牌</span>
            </div>
            <code className="remote-gateway-token">{state.token}</code>
            <button
              type="button"
              className="settings-mini is-ghost"
              disabled={busy}
              onClick={() => void copy('token', state.token)}
            >
              {copied === 'token' ? '已复制' : '复制'}
            </button>
            <button
              type="button"
              className="settings-mini is-ghost"
              disabled={busy}
              onClick={() => void run(() => window.personWorkbench.remoteGateway.rotateToken())}
            >
              重置
            </button>
          </div>

          <div className="remote-gateway-addresses">
            {state.urls.length === 0 ? (
              <div className="mobile-remote-empty">没有检测到局域网地址</div>
            ) : (
              state.urls.map((url) => (
                <div className="settings-row" key={url}>
                  <div className="settings-label">
                    <span className="settings-label-title">网关地址</span>
                    <span className="settings-label-desc">{url}</span>
                  </div>
                  <button
                    type="button"
                    className="settings-mini is-ghost"
                    onClick={() => void copy(url, url)}
                  >
                    {copied === url ? '已复制' : '复制'}
                  </button>
                </div>
              ))
            )}
          </div>
        </>
      ) : null}

      {error ? <div className="settings-error">{error}</div> : null}
    </div>
  )
}
