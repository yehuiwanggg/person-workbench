import { useEffect, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import type {
  ResourceConnectionInput,
  ResourceConnectionSummary,
  ResourceKind,
} from '../../../../shared/resources'
import { DEFAULT_PORTS, KIND_LABELS } from './resource-utils'

interface ConnectionDialogProps {
  open: boolean
  connection: ResourceConnectionSummary | null
  onClose: () => void
  onSaved: (id: string) => void
}

const KINDS: ResourceKind[] = ['sqlite', 'mysql', 'postgres', 'redis']

type TestState = { tone: 'testing' | 'ok' | 'bad'; message: string }

function errorText(cause: unknown): string {
  return (cause instanceof Error ? cause.message : String(cause))
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '')
}

export function ConnectionDialog(props: ConnectionDialogProps): ReactElement | null {
  const { open, connection, onClose, onSaved } = props
  const [name, setName] = useState('')
  const [kind, setKind] = useState<ResourceKind>('sqlite')
  const [file, setFile] = useState('')
  const [host, setHost] = useState('127.0.0.1')
  const [port, setPort] = useState(String(DEFAULT_PORTS.mysql))
  const [database, setDatabase] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testState, setTestState] = useState<TestState | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setName(connection?.name ?? '')
    setKind(connection?.kind ?? 'sqlite')
    setFile(connection?.file ?? '')
    setHost(connection?.host ?? '127.0.0.1')
    const defaultPort =
      connection && connection.kind !== 'sqlite'
        ? DEFAULT_PORTS[connection.kind]
        : DEFAULT_PORTS.mysql
    setPort(String(connection?.port ?? defaultPort))
    setDatabase(connection?.database ?? (connection?.kind === 'redis' ? '0' : ''))
    setUsername(connection?.username ?? '')
    setPassword('')
    setError(null)
    setTestState(null)
  }, [open, connection])

  // 表单一改，上一次的测试结果就不再可信。
  useEffect(() => {
    setTestState(null)
  }, [name, kind, file, host, port, database, username, password])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const chooseFile = async (): Promise<void> => {
    try {
      const selected = await window.personWorkbench.resources.pickSqliteFile()
      if (selected) setFile(selected)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '选择文件失败')
    }
  }

  const buildInput = (): ResourceConnectionInput => {
    const input: ResourceConnectionInput = {
      id: connection?.id,
      name: name.trim(),
      kind,
    }
    if (kind === 'sqlite') {
      input.file = file.trim()
    } else {
      input.host = host.trim()
      input.port = Number(port)
      input.database = database.trim()
      input.username = username.trim()
      // 编辑时留空表示保持原密码；新建时留空表示无密码。
      if (password) input.password = password
    }
    return input
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (saving || testing) return
    setSaving(true)
    setError(null)
    setTestState(null)
    try {
      const result = await window.personWorkbench.resources.save(buildInput())
      onSaved(result.id)
      onClose()
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setSaving(false)
    }
  }

  const testConnection = async (): Promise<void> => {
    if (saving || testing) return
    setTesting(true)
    setError(null)
    setTestState({ tone: 'testing', message: '正在测试连接…' })
    try {
      const result = await window.personWorkbench.resources.test(buildInput())
      setTestState(
        result.ok
          ? { tone: 'ok', message: '连接成功' }
          : { tone: 'bad', message: result.error ?? '连接失败' },
      )
    } catch (cause) {
      setTestState({ tone: 'bad', message: errorText(cause) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="res-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <form
        className="res-dialog"
        onSubmit={(event) => void submit(event)}
        onMouseDown={(event) => event.stopPropagation()}
        aria-label={connection ? '编辑数据库连接' : '新建数据库连接'}
      >
        <header>
          <div>
            <h2>{connection ? '编辑连接' : '新建连接'}</h2>
          </div>
          <button type="button" className="res-icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>

        <div className="res-kind-tabs" role="tablist" aria-label="数据库类型">
          {KINDS.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={kind === item}
              className={kind === item ? 'is-active' : ''}
              onClick={() => {
                const previous = kind
                setKind(item)
                // 端口是上一个类型的默认值时跟着切换，避免覆盖用户手填的端口；
                // SQLite 没有端口，从 SQLite 切走时直接采用新类型的默认端口。
                const previousDefault = previous === 'sqlite' ? '' : String(DEFAULT_PORTS[previous])
                if (item !== 'sqlite' && (!port || previous === 'sqlite' || port === previousDefault)) {
                  setPort(String(DEFAULT_PORTS[item]))
                }
                // Redis 的库号默认为 0，SQL 的库名保持用户输入。
                if (item === 'redis' && !database.trim()) setDatabase('0')
              }}
            >
              {KIND_LABELS[item]}
            </button>
          ))}
        </div>

        <label className="res-field">
          <span>连接名称</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={kind === 'sqlite' ? '例如 本地样例库' : '例如 订单测试库'}
            autoFocus
          />
        </label>

        {kind === 'sqlite' ? (
          <label className="res-field">
            <span>数据库文件</span>
            <div className="res-file-row">
              <input value={file} onChange={(event) => setFile(event.target.value)} placeholder="选择 .db / .sqlite 文件" />
              <button type="button" className="res-secondary" onClick={() => void chooseFile()}>
                选择
              </button>
            </div>
          </label>
        ) : (
          <>
            <div className="res-field-row">
              <label className="res-field res-field-grow">
                <span>主机</span>
                <input value={host} onChange={(event) => setHost(event.target.value)} placeholder="127.0.0.1" />
              </label>
              <label className="res-field res-field-port">
                <span>端口</span>
                <input
                  value={port}
                  onChange={(event) => setPort(event.target.value.replace(/\D/g, '').slice(0, 5))}
                  inputMode="numeric"
                />
              </label>
            </div>
            <label className="res-field">
              <span>{kind === 'redis' ? '库号' : '数据库'}</span>
              {kind === 'redis' ? (
                <input
                  value={database}
                  onChange={(event) => setDatabase(event.target.value.replace(/\D/g, '').slice(0, 2))}
                  inputMode="numeric"
                  placeholder="0–15，默认 0"
                />
              ) : (
                <input
                  value={database}
                  onChange={(event) => setDatabase(event.target.value)}
                  placeholder="数据库名"
                />
              )}
            </label>
            <div className="res-field-row">
              <label className="res-field res-field-grow">
                <span>{kind === 'redis' ? '用户名（可选）' : '用户名'}</span>
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder={kind === 'redis' ? '留空使用默认用户' : 'root'}
                />
              </label>
              <label className="res-field res-field-grow">
                <span>密码</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={connection?.hasPassword ? '留空保持原密码' : '可选'}
                  autoComplete="new-password"
                />
              </label>
            </div>
            <p className="res-hint">
              {kind === 'redis'
                ? 'Redis 没有用户名密码时都留空；密码通过系统凭据加密后保存在本机。'
                : '密码通过系统凭据加密后保存在本机，不会发送给 DSH。'}
            </p>
          </>
        )}

        {error ? <div className="res-form-error">{error}</div> : null}
        {testState ? (
          <div
            className={`res-test-status is-${testState.tone}`}
            role="status"
            aria-live="polite"
          >
            {testState.message}
          </div>
        ) : null}

        <footer>
          <button
            type="button"
            className="res-secondary res-test-button"
            onClick={() => void testConnection()}
            disabled={saving || testing}
          >
            {testing ? '测试中…' : '测试连接'}
          </button>
          <button type="button" className="res-secondary" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="res-primary" disabled={saving || testing || !name.trim()}>
            {saving ? '保存中…' : '保存连接'}
          </button>
        </footer>
      </form>
    </div>
  )
}