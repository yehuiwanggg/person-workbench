import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import type {
  SshConnectSuccess,
  SshEntry,
  SshServer,
  SshServerInput,
  SshUploadProgress,
} from '../../../../shared/ssh'

const EMPTY_SERVER: SshServerInput = {
  name: '',
  host: '',
  port: 22,
  username: '',
  authType: 'password',
  keyPath: '',
  password: '',
  passphrase: '',
}

type UploadRow = SshUploadProgress & { key: string }

/* 文件列占整个并排区域的比例；拖动分隔条时更新，下次打开沿用。 */
const SPLIT_STORAGE_KEY = 'person-workbench:ssh-split-ratio'
const SPLIT_MIN = 0.22
const SPLIT_MAX = 0.78
const SPLIT_DEFAULT = 0.52

function ssh() {
  return window.personWorkbench.ssh
}

function formatSize(value: number): string {
  if (!value) return '0'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`
}

function formatTime(value: number): string {
  if (!value) return ''
  const date = new Date(value * 1000)
  return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function parentPath(path: string): string {
  const clean = path.replace(/\/+$/, '')
  if (!clean || clean === '/') return '/'
  const index = clean.lastIndexOf('/')
  return index <= 0 ? '/' : clean.slice(0, index)
}

function joinRemote(dir: string, name: string): string {
  return `${dir.replace(/\/+$/, '')}/${name}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function SshTerminal({ sessionId, visible }: { sessionId: string; visible: boolean }): ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const [error, setError] = useState('')

  const copySelection = useCallback((): void => {
    const text = termRef.current?.getSelection() ?? ''
    if (text) void window.personWorkbench.clipboard.writeText(text)
  }, [])

  const pasteClipboard = useCallback((): void => {
    void window.personWorkbench.clipboard
      .readText()
      .then((text) => {
        const term = termRef.current
        if (!term || !text) return
        term.paste(text)
        term.focus()
      })
      .catch(() => {
        // 剪贴板被其他程序占用时读不到，静默放弃，不影响继续敲命令。
      })
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "'Cascadia Mono', 'Consolas', monospace",
      fontSize: 12,
      scrollback: 4000,
      theme: {
        background: '#111614',
        foreground: '#d9e4dc',
        cursor: '#9fd8b8',
        selectionBackground: '#2c4a3a',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    termRef.current = term
    fitRef.current = fit
    // 终端默认把 Ctrl+C 当 SIGINT、Ctrl+V 不处理：显式接管复制粘贴，
    // 否则选中的输出拷不出来，外部的命令也粘不进去。
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !(event.ctrlKey || event.metaKey)) return true
      // 用 key 而不是 code：合成输入与部分键盘布局下 event.code 为空，
      // 只认 code 会让粘贴在快捷键路径上直接失效。
      const key = event.key.toLowerCase()
      if (key === 'v' && !event.altKey) {
        // preventDefault：不拦掉浏览器默认的 paste，同一次 Ctrl+V 会插入两遍
        event.preventDefault()
        pasteClipboard()
        return false
      }
      if (key === 'c' && term.hasSelection()) {
        event.preventDefault()
        copySelection()
        return false
      }
      return true
    })
    const resize = (): void => {
      try {
        fit.fit()
        ssh().terminalResize(sessionId, term.cols, term.rows)
      } catch {
        // 容器还没布局时 fit 会抛错，下一次 resize 再试。
      }
    }
    const frame = requestAnimationFrame(resize)
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    const data = term.onData((text) => ssh().terminalInput(sessionId, text))
    const offData = ssh().onTerminalData((payload) => {
      if (payload.sessionId !== sessionId) return
      term.write(payload.data)
    })
    const offClosed = ssh().onTerminalClosed((payload) => {
      if (payload.sessionId !== sessionId) return
      if (payload.reason) setError(payload.reason)
    })
    void ssh()
      .startTerminal(sessionId, term.cols, term.rows)
      .catch((reason: unknown) => setError(errorText(reason)))
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      data.dispose()
      offData()
      offClosed()
      ssh().closeTerminal(sessionId)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [sessionId, copySelection, pasteClipboard])

  useEffect(() => {
    if (!visible) return
    const frame = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
        const term = termRef.current
        if (term) ssh().terminalResize(sessionId, term.cols, term.rows)
      } catch {
        // 忽略布局瞬间的 fit 失败
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [visible, sessionId])

  return (
    <div
      className={`ssh-term-wrap${visible ? '' : ' is-hidden'}`}
      title="选中后 Ctrl+C 复制 · Ctrl+V 粘贴 · 右键复制或粘贴"
      onContextMenu={(event) => {
        event.preventDefault()
        if (termRef.current?.hasSelection()) copySelection()
        else pasteClipboard()
      }}
    >
      <div className="ssh-term" ref={hostRef} />
      {error ? <div className="ssh-term-error">{error}</div> : null}
    </div>
  )
}

export function SshPanel({ active }: { active: boolean }): ReactElement {
  const [servers, setServers] = useState<SshServer[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [session, setSession] = useState<SshConnectSuccess | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [hostPrompt, setHostPrompt] = useState<{ serverId: string; fingerprint: string } | null>(null)
  const [form, setForm] = useState<SshServerInput | null>(null)
  const [editingId, setEditingId] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)

  const [path, setPath] = useState('')
  const [pathDraft, setPathDraft] = useState('')
  const [entries, setEntries] = useState<SshEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [folderOpen, setFolderOpen] = useState(false)
  const [uploads, setUploads] = useState<UploadRow[]>([])
  const [uploading, setUploading] = useState(false)
  const progressAt = useRef<Record<string, number>>({})
  const splitRef = useRef<HTMLDivElement | null>(null)
  const draggingSplit = useRef(false)
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    const stored = Number(window.localStorage.getItem(SPLIT_STORAGE_KEY))
    // 记住上次拖出来的左右比例；夹在 22%–78%，保证文件列表和终端都不会被拖到看不见。
    return Number.isFinite(stored) && stored >= SPLIT_MIN && stored <= SPLIT_MAX ? stored : SPLIT_DEFAULT
  })

  const selected = useMemo(
    () => servers.find((item) => item.id === selectedId) ?? null,
    [servers, selectedId],
  )

  function clampSplit(ratio: number): number {
    return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, ratio))
  }

  function moveSplit(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!draggingSplit.current) return
    const box = splitRef.current?.getBoundingClientRect()
    if (!box || box.width === 0) return
    setSplitRatio(clampSplit((event.clientX - box.left) / box.width))
  }

  function startSplit(event: ReactPointerEvent<HTMLDivElement>): void {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    draggingSplit.current = true
  }

  function endSplit(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!draggingSplit.current) return
    draggingSplit.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    window.localStorage.setItem(SPLIT_STORAGE_KEY, String(splitRatio))
  }

  // 键盘也能调：左右方向键按 2% 步进，避免只能靠鼠标拖。
  function nudgeSplit(delta: number): void {
    setSplitRatio((value) => {
      const next = clampSplit(value + delta)
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(next))
      return next
    })
  }

  // 双击恢复默认比例，并同步写回存储，避免下次打开又回到拖过的宽度。
  function resetSplit(): void {
    window.localStorage.setItem(SPLIT_STORAGE_KEY, String(SPLIT_DEFAULT))
    setSplitRatio(SPLIT_DEFAULT)
  }

  const loadServers = useCallback(async (): Promise<void> => {
    try {
      const list = await ssh().listServers()
      setServers(list)
      setSelectedId((current) => {
        if (current && list.some((item) => item.id === current)) return current
        return list[0]?.id ?? ''
      })
    } catch (reason) {
      setError(errorText(reason))
    }
  }, [])

  useEffect(() => {
    void loadServers()
  }, [loadServers])

  useEffect(() => {
    return ssh().onUploadProgress((payload) => {
      const key = `${payload.uploadId}:${payload.file}`
      const now = Date.now()
      if (!payload.done && now - (progressAt.current[key] ?? 0) < 80) return
      progressAt.current[key] = now
      setUploads((current) => {
        const next = current.findIndex((item) => item.key === key)
        const row: UploadRow = { ...payload, key }
        if (next < 0) return [...current, row].slice(-12)
        const copy = [...current]
        copy[next] = row
        return copy
      })
    })
  }, [])

  useEffect(() => {
    return ssh().onSessionClosed((payload) => {
      setSession((current) => {
        if (current?.sessionId !== payload.sessionId) return current
        setError('连接已断开')
        return null
      })
    })
  }, [])

  const resetRemote = (): void => {
    setEntries([])
    setPath('')
    setPathDraft('')
    setUploads([])
  }

  const disconnect = useCallback(async (): Promise<void> => {
    if (!session) return
    try {
      await ssh().disconnect(session.sessionId)
    } catch {
      // 远端或主进程可能已经把会话关了；本地状态仍要清掉，
      // 否则「断开」一直报错、面板卡在已连接状态里无法重连。
    }
    setSession(null)
    resetRemote()
  }, [session])

  const chooseServer = async (id: string): Promise<void> => {
    if (id === selectedId) return
    if (session) await disconnect()
    setSelectedId(id)
    setError('')
    setNotice('')
    setHostPrompt(null)
    setForm(null)
    setEditingId('')
  }

  const connect = async (id: string, confirmedFingerprint?: string): Promise<void> => {
    setConnecting(true)
    setError('')
    setNotice('')
    try {
      const result = await ssh().connect(id, confirmedFingerprint)
      if (!result.ok) {
        if (result.code === 'HOST_KEY_UNKNOWN' && result.fingerprint) {
          setHostPrompt({ serverId: id, fingerprint: result.fingerprint })
        } else {
          setError(result.message)
        }
        return
      }
      setHostPrompt(null)
      setSession(result)
      setPath(result.home)
      setPathDraft(result.home)
      setNotice(`已连接 ${result.server.name}`)
      void loadDir(result.sessionId, result.home)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setConnecting(false)
    }
  }

  const loadDir = async (sessionId: string, target: string): Promise<void> => {
    setLoading(true)
    try {
      const list = await ssh().listDir(sessionId, target)
      setEntries(list)
      setPath(target)
      setPathDraft(target)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }

  const refresh = (): void => {
    if (session) void loadDir(session.sessionId, path)
  }

  const newServer = (): void => {
    setForm({ ...EMPTY_SERVER })
    setEditingId('')
    setError('')
  }

  const editServer = (): void => {
    if (!selected) return
    setForm({
      id: selected.id,
      name: selected.name,
      host: selected.host,
      port: selected.port,
      username: selected.username,
      authType: selected.authType,
      keyPath: selected.keyPath,
      password: '',
      passphrase: '',
    })
    setEditingId(selected.id)
    setError('')
  }

  const saveServer = async (): Promise<void> => {
    if (!form) return
    setSaving(true)
    setError('')
    try {
      const saved = await ssh().saveServer({
        ...form,
        id: editingId || undefined,
        port: Number(form.port) || 22,
      })
      setForm(null)
      setEditingId('')
      await loadServers()
      setSelectedId(saved.id)
      setNotice('服务器已保存')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setSaving(false)
    }
  }

  const testConnection = async (): Promise<void> => {
    if (!form) return
    setTesting(true)
    setError('')
    setNotice('')
    try {
      const result = await ssh().testServer({
        ...form,
        id: editingId || undefined,
        port: Number(form.port) || 22,
      })
      if (result.ok) {
        setNotice(result.message)
      } else if (result.code === 'HOST_KEY_UNKNOWN') {
        // 未保存的新服务器没有可信指纹；测试连接不能替用户静默信任主机。
        setError(`首次连接，需要保存后点“连接”确认服务器指纹${result.fingerprint ? `：${result.fingerprint}` : ''}`)
      } else {
        setError(result.message)
      }
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setTesting(false)
    }
  }

  const removeServer = async (): Promise<void> => {
    if (!selected) return
    if (!window.confirm(`删除服务器 ${selected.name}？`)) return
    if (session && session.server.id === selected.id) await disconnect()
    try {
      await ssh().deleteServer(selected.id)
      await loadServers()
      setNotice('服务器已删除')
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  const resetFingerprint = async (): Promise<void> => {
    if (!selected) return
    if (!window.confirm(`清除 ${selected.name} 的主机指纹？下次连接需要重新确认。`)) return
    try {
      await ssh().resetHostKey(selected.id)
      await loadServers()
      setNotice('主机指纹已清除，下次连接需要重新确认')
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  const pickKey = async (): Promise<void> => {
    const picked = await ssh().pickKey()
    if (picked) setForm((current) => (current ? { ...current, keyPath: picked } : current))
  }

  const upload = async (): Promise<void> => {
    if (!session || !path) return
    const files = await ssh().pickFiles()
    if (!files.length) return
    const conflicts = files
      .map((file) => file.split(/[\\/]/).pop() ?? '')
      .filter((name) => name && entries.some((entry) => entry.name === name && !entry.dir))
    if (conflicts.length && !window.confirm(`远端已存在同名文件，覆盖？\n${conflicts.join('\n')}`)) return
    setUploading(true)
    setError('')
    try {
      const result = await ssh().upload(session.sessionId, files, path, conflicts.length > 0)
      if (result.failed) setError(`有 ${result.failed} 个文件上传失败：${result.errors.join('；')}`)
      else setNotice(`已上传 ${result.uploaded} 个文件`)
      await loadDir(session.sessionId, path)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setUploading(false)
    }
  }

  const createFolder = async (): Promise<void> => {
    if (!session || !folderName.trim()) return
    try {
      await ssh().mkdir(session.sessionId, joinRemote(path, folderName.trim()))
      setFolderName('')
      setFolderOpen(false)
      await loadDir(session.sessionId, path)
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  const removeEntry = async (entry: SshEntry): Promise<void> => {
    if (!session) return
    if (!window.confirm(`删除 ${entry.path}？`)) return
    try {
      await ssh().remove(session.sessionId, entry.path, entry.dir)
      await loadDir(session.sessionId, path)
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  return (
    <div className={`ssh-panel${active ? ' is-active' : ''}`}>
      <div className="ssh-server-bar">
        <select
          value={selectedId}
          onChange={(event) => void chooseServer(event.target.value)}
          disabled={Boolean(session) || connecting}
          title="服务器"
        >
          <option value="">{servers.length ? '选择服务器' : '还没有服务器'}</option>
          {servers.map((server) => (
            <option key={server.id} value={server.id}>
              {server.name} · {server.username}@{server.host}
            </option>
          ))}
        </select>
        {session ? (
          <button type="button" onClick={() => void disconnect()} disabled={connecting}>
            断开
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            onClick={() => selected && void connect(selected.id)}
            disabled={!selected || connecting}
          >
            {connecting ? '连接中…' : '连接'}
          </button>
        )}
        <button type="button" onClick={newServer} disabled={Boolean(session)} title="添加服务器">
          +
        </button>
        <button type="button" onClick={editServer} disabled={!selected || Boolean(session)} title="编辑服务器">
          改
        </button>
        <button type="button" onClick={() => void removeServer()} disabled={!selected} title="删除服务器">
          删
        </button>
        <button
          type="button"
          onClick={() => void resetFingerprint()}
          disabled={!selected?.fingerprint || Boolean(session)}
          title="清除已保存的主机指纹"
        >
          指纹
        </button>
      </div>

      {error ? <div className="ssh-banner error">{error}</div> : null}
      {notice ? <div className="ssh-banner ok">{notice}</div> : null}

      {hostPrompt ? (
        <div className="ssh-hostkey">
          <div className="ssh-hostkey-title">首次连接，确认服务器指纹</div>
          <code>{hostPrompt.fingerprint}</code>
          <div className="ssh-actions">
            <button
              type="button"
              className="primary"
              onClick={() => void connect(hostPrompt.serverId, hostPrompt.fingerprint)}
              disabled={connecting}
            >
              信任并连接
            </button>
            <button type="button" onClick={() => setHostPrompt(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      {form ? (
        <div className="ssh-form">
          <div className="ssh-form-grid">
            <label>
              名称
              <input
                value={form.name ?? ''}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={form.username && form.host ? `${form.username}@${form.host}` : '可选'}
              />
            </label>
            <label>
              主机
              <input
                value={form.host}
                onChange={(event) => setForm({ ...form, host: event.target.value })}
                placeholder="127.0.0.1"
                spellCheck={false}
              />
            </label>
            <label>
              端口
              <input
                type="number"
                value={form.port ?? 22}
                onChange={(event) => setForm({ ...form, port: Number(event.target.value) })}
                min={1}
                max={65535}
              />
            </label>
            <label>
              用户
              <input
                value={form.username}
                onChange={(event) => setForm({ ...form, username: event.target.value })}
                spellCheck={false}
              />
            </label>
            <label>
              认证
              <select
                value={form.authType}
                onChange={(event) =>
                  setForm({ ...form, authType: event.target.value === 'password' ? 'password' : 'key' })
                }
              >
                <option value="password">密码</option>
                <option value="key">私钥</option>
              </select>
            </label>
            {form.authType === 'key' ? (
              <>
                <label className="ssh-wide">
                  私钥
                  <span className="ssh-input-row">
                    <input
                      value={form.keyPath ?? ''}
                      onChange={(event) => setForm({ ...form, keyPath: event.target.value })}
                      placeholder="C:\Users\...\.ssh\id_rsa"
                      spellCheck={false}
                    />
                    <button type="button" onClick={() => void pickKey()}>
                      选择
                    </button>
                  </span>
                </label>
                <label className="ssh-wide">
                  私钥口令
                  <input
                    type="password"
                    value={form.passphrase ?? ''}
                    onChange={(event) => setForm({ ...form, passphrase: event.target.value })}
                    placeholder={editingId && selected?.hasPassphrase ? '已保存（留空不变）' : '没有就留空'}
                  />
                </label>
              </>
            ) : (
              <label className="ssh-wide">
                密码
                <input
                  type="password"
                  value={form.password ?? ''}
                  onChange={(event) => setForm({ ...form, password: event.target.value })}
                  placeholder={editingId && selected?.hasPassword ? '已保存（留空不变）' : ''}
                />
              </label>
            )}
          </div>
          <div className="ssh-actions">
            <button type="button" onClick={() => void testConnection()} disabled={saving || testing}>
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button type="button" className="primary" onClick={() => void saveServer()} disabled={saving || testing}>
              {saving ? '保存中…' : '保存'}
            </button>
            <button type="button" onClick={() => setForm(null)} disabled={testing}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      {session ? (
        <div className="ssh-body">
          <div className="ssh-toolbar">
            <div className="ssh-pane-head">
              <span>文件</span>
              <span className="ssh-path-hint">{path}</span>
            </div>
            <div className="ssh-pathbar">
              <button type="button" onClick={() => void loadDir(session.sessionId, parentPath(path))}>
                ..
              </button>
              <input
                value={pathDraft}
                onChange={(event) => setPathDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void loadDir(session.sessionId, pathDraft || '/')
                }}
                spellCheck={false}
              />
              <button type="button" onClick={refresh} disabled={loading}>
                刷新
              </button>
            </div>
            <div className="ssh-file-actions">
              <button type="button" onClick={() => void upload()} disabled={uploading}>
                {uploading ? '上传中…' : '上传'}
              </button>
              <button type="button" onClick={() => setFolderOpen((value) => !value)}>
                新建
              </button>
              <span className="ssh-muted">{loading ? '读取中…' : `${entries.length} 项`}</span>
            </div>
          </div>
          <div
            className="ssh-split"
            ref={splitRef}
            style={{ gridTemplateColumns: `${(splitRatio * 100).toFixed(2)}% 6px minmax(0, 1fr)` }}
          >
            <div className="ssh-files">
            {folderOpen ? (
              <div className="ssh-folder-form">
                <input
                  value={folderName}
                  onChange={(event) => setFolderName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void createFolder()
                  }}
                  placeholder="文件夹名"
                  autoFocus
                />
                <button type="button" onClick={() => void createFolder()}>
                  创建
                </button>
              </div>
            ) : null}
            <div className="ssh-files-list">
              {entries.map((entry) => (
                <div className="ssh-file-row" key={entry.path}>
                  <button
                    type="button"
                    className="ssh-file-main"
                    onClick={() => {
                      if (entry.dir) void loadDir(session.sessionId, entry.path)
                    }}
                    title={entry.path}
                  >
                    <span className="ssh-file-icon">{entry.dir ? '▸' : '·'}</span>
                    <span className="ssh-file-name">{entry.name}</span>
                    <span className="ssh-file-meta">{entry.dir ? '' : formatSize(entry.size)}</span>
                    <span className="ssh-file-meta">{formatTime(entry.mtime)}</span>
                  </button>
                  <button
                    type="button"
                    className="ssh-file-delete"
                    title="删除"
                    onClick={() => void removeEntry(entry)}
                  >
                    ×
                  </button>
                </div>
              ))}
              {!loading && !entries.length ? <div className="ssh-muted">空目录</div> : null}
            </div>
            {uploads.length ? (
              <div className="ssh-uploads">
                {uploads.map((item) => (
                  <div className="ssh-upload" key={item.key}>
                    <span className="ssh-upload-name">{item.file}</span>
                    <span className={item.error ? 'ssh-upload-error' : 'ssh-muted'}>
                      {item.error || (item.done ? '完成' : `${Math.round((item.transferred / Math.max(1, item.totalBytes)) * 100)}%`)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div
            className="ssh-split-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整文件与终端宽度"
            tabIndex={0}
            onPointerDown={startSplit}
            onPointerMove={moveSplit}
            onPointerUp={endSplit}
            onPointerCancel={endSplit}
            onDoubleClick={resetSplit}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              nudgeSplit(event.key === 'ArrowLeft' ? -0.02 : 0.02)
            }}
          />

          <div className="ssh-terminal-pane">
              <div className="ssh-pane-head">
                <span>终端</span>
                <span className="ssh-muted">{session.server.name}</span>
              </div>
              <SshTerminal sessionId={session.sessionId} visible={active} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}