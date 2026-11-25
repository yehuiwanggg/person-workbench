import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type {
  DevDeploy,
  DevFindItem,
  DevFindResponse,
  DevJob,
  DevLogsResponse,
  DevProject,
  DevStateSnapshot,
  DevTarget,
  DevTreeEntry,
  DevTreeResponse,
  DevWorkspace,
  DevWorkspacesResponse,
  DevContextResponse,
} from '../../shared/dev-workbench'

const ROOT_KEY = 'person-workbench.dev-root'

function api() {
  return window.personWorkbench.devWorkbench
}

function samePath(left?: string | null, right?: string | null): boolean {
  if (!left || !right) return false
  const clean = (value: string): string => value.replace(/[\\/]+$/, '').toLowerCase()
  return clean(left) === clean(right)
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 240) ?? ''
}

function serverLabel(status?: string): string {
  switch (status) {
    case 'starting':
      return '启动中'
    case 'installing':
      return '安装依赖'
    case 'running':
      return '运行中'
    case 'exited':
      return '已退出'
    case 'error':
      return '失败'
    default:
      return '未运行'
  }
}

function elapsed(ms?: number): string {
  if (!ms || ms < 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${Math.round(ms / 1000)}s`
}

interface TreeRowProps {
  entry: DevTreeEntry
  depth: number
  expanded: Record<string, boolean>
  selected: string | null
  onToggle: (path: string) => void
  onSelect: (path: string) => void
  onOpen: (path: string) => void
}

function TreeRow(props: TreeRowProps): ReactElement {
  const { entry, depth, expanded, selected, onToggle, onSelect, onOpen } = props
  const open = Boolean(expanded[entry.path])
  return (
    <div>
      <button
        type="button"
        className={`tree-row${selected === entry.path ? ' is-selected' : ''}`}
        style={{ paddingLeft: 7 + depth * 13 }}
        title={entry.path}
        onClick={() => {
          if (entry.dir) onToggle(entry.path)
          else onSelect(entry.path)
        }}
        onDoubleClick={() => {
          if (!entry.dir) onOpen(entry.path)
        }}
      >
        <span className="tree-caret">{entry.dir ? (open ? '▾' : '▸') : ''}</span>
        <span className={`tree-name${entry.dir ? ' is-dir' : ''}`}>{entry.name}</span>
        {entry.more ? <span className="tree-more">…</span> : null}
      </button>
      {entry.dir && open && entry.children
        ? entry.children.map((child) => (
            <TreeRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              expanded={expanded}
              selected={selected}
              onToggle={onToggle}
              onSelect={onSelect}
              onOpen={onOpen}
            />
          ))
        : null}
    </div>
  )
}

interface Props {
  port: number | null
}

export function DevWorkbenchPane({ port }: Props): ReactElement {
  const [root, setRoot] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<DevWorkspace[]>([])
  const [snapshot, setSnapshot] = useState<DevStateSnapshot | null>(null)
  const [tree, setTree] = useState<DevTreeEntry[] | null>(null)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DevFindItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [view, setView] = useState<'preview' | 'logs'>('preview')
  const [logs, setLogs] = useState<string[]>([])
  const [skipBuild, setSkipBuild] = useState(false)
  const [commitOpen, setCommitOpen] = useState(false)
  const [commitMessage, setCommitMessage] = useState('chore: update')
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [remoteValue, setRemoteValue] = useState('')

  useEffect(() => {
    if (!port) {
      setWorkspaces([])
      setRoot(null)
      setSnapshot(null)
      setTree(null)
      setTreeError(null)
      return
    }
    let alive = true
    void (async () => {
      const [workspaceResult, contextResult] = await Promise.all([
        api()
          .request<DevWorkspacesResponse>('/workspaces')
          .catch(() => null),
        api()
          .request<DevContextResponse>('/context')
          .catch(() => null),
      ])
      if (!alive) return
      setWorkspaces(workspaceResult?.workspaces ?? [])
      const saved = localStorage.getItem(ROOT_KEY)
      const next =
        saved ||
        contextResult?.root ||
        contextResult?.directory ||
        workspaceResult?.workspaces?.[0]?.path ||
        null
      setRoot(next)
    })()
    return () => {
      alive = false
    }
  }, [port])

  useEffect(() => {
    if (!root || !port) return
    let alive = true
    localStorage.setItem(ROOT_KEY, root)
    setTree(null)
    setTreeError(null)
    setExpanded({})
    setSelected(null)
    setResults(null)
    setQuery('')
    setCommitOpen(false)
    setRemoteOpen(false)
    setNotice(null)

    void (async () => {
      try {
        // addWorkspace 对同一路径是幂等的；这样即使还没在插件里打开过这个目录，
        // 下面的 build/deploy/server 也能按 path 直接找到项目。
        await api().request('/workspace', 'POST', { action: 'add', path: root })
        const [treeResult, stateResult] = await Promise.all([
          api().request<DevTreeResponse>(`/tree?path=${encodeURIComponent(root)}&depth=3`),
          api().request<DevStateSnapshot>('/state'),
        ])
        if (!alive) return
        setTree(treeResult.tree.entries)
        setSnapshot(stateResult)
      } catch (error) {
        if (alive) setTreeError(errorText(error))
      }
    })()

    return () => {
      alive = false
    }
  }, [root, port, reloadKey])

  useEffect(() => {
    if (!root || !port) return
    let alive = true
    const tick = async (): Promise<void> => {
      try {
        const next = await api().request<DevStateSnapshot>('/state')
        if (alive) setSnapshot(next)
      } catch {
        // 引擎重启的几秒里会连续失败，保留上一份状态，下一次轮询会自己恢复。
      }
    }
    const timer = window.setInterval(() => void tick(), 3000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [root, port])

  useEffect(() => {
    const text = query.trim()
    if (!root || !text) {
      setResults(null)
      setSearching(false)
      return
    }
    let alive = true
    setSearching(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await api().request<DevFindResponse>(
            `/find?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}&limit=40`,
          )
          if (alive) setResults(result.items)
        } catch {
          if (alive) setResults([])
        } finally {
          if (alive) setSearching(false)
        }
      })()
    }, 220)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [query, root, port])

  const project = useMemo<DevProject | null>(
    () => snapshot?.projects?.find((item) => samePath(item.path, root)) ?? null,
    [snapshot, root],
  )
  const server = useMemo(
    () => (project ? snapshot?.servers?.find((item) => item.id === project.id) ?? null : null),
    [snapshot, project],
  )
  const git = project?.detected?.git
  const targets = project?.targets ?? []
  const running = server?.status === 'running'
  const starting = server?.status === 'starting' || server?.status === 'installing'
  const previewUrl =
    server?.url || (project?.detected?.port ? `http://127.0.0.1:${project.detected.port}/` : '')

  const lastBuild = useMemo<DevJob | null>(() => {
    if (!root) return null
    return (
      snapshot?.jobs?.find((item) => item.kind === 'build' && samePath(item.path, root)) ?? null
    )
  }, [snapshot, root])
  const lastDeploy = useMemo<DevDeploy | null>(() => {
    if (!root) return null
    return snapshot?.deploys?.find((item) => samePath(item.path, root)) ?? null
  }, [snapshot, root])

  useEffect(() => {
    if (!server?.id || !port) {
      setLogs([])
      return
    }
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const result = await api().request<DevLogsResponse>(
          `/logs?id=${encodeURIComponent(server.id)}`,
        )
        if (alive) setLogs(result.lines ?? [])
      } catch {
        // 日志是辅助信息，打不开就保持上一份，不打断预览。
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 1500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [server?.id, port])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const refreshState = useCallback(async (): Promise<void> => {
    if (!port) return
    try {
      setSnapshot(await api().request<DevStateSnapshot>('/state'))
    } catch {
      // 保留上一份状态，轮询会继续尝试。
    }
  }, [port])

  const runAction = useCallback(
    async (key: string, task: () => Promise<unknown>, okText: string): Promise<boolean> => {
      setBusy(key)
      setNotice(null)
      try {
        await task()
        setNotice({ tone: 'ok', text: okText })
        await refreshState()
        return true
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
        return false
      } finally {
        setBusy(null)
      }
    },
    [refreshState],
  )

  const openFile = useCallback(async (path: string): Promise<void> => {
    setSelected(path)
    try {
      await api().openPath(path)
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error) })
    }
  }, [])

  const toggleDir = (path: string): void => {
    setExpanded((current) => ({ ...current, [path]: !current[path] }))
  }

  const startServer = (): void => {
    if (!root) return
    void runAction('start', () => api().request('/server', 'POST', { action: 'start', path: root }), '已启动')
  }

  const stopServer = (): void => {
    if (!project) return
    void runAction('stop', () => api().request('/server', 'POST', { action: 'stop', id: project.id }), '已停止')
  }

  const testServer = (): void => {
    if (!project) return
    void runAction('test', () => api().request('/server', 'POST', { action: 'test', id: project.id }), '自检完成')
  }

  const clearLogs = (): void => {
    if (!project) return
    void runAction('clear', () => api().request('/server', 'POST', { action: 'clear', id: project.id }), '日志已清空')
  }

  const buildProject = (): void => {
    if (!root) return
    void runAction('build', () => api().request('/build', 'POST', { path: root }), '已开始构建')
  }

  const deployProject = (target?: DevTarget): void => {
    if (!root) return
    void runAction(
      'deploy',
      () => api().request('/deploy', 'POST', { path: root, target: target?.id ?? '', skipBuild }),
      '已开始部署',
    )
  }

  const pushGit = (): void => {
    if (!root) return
    void runAction('push', () => api().request('/git/action', 'POST', { path: root, action: 'push' }), '已推送')
  }

  const pullGit = (): void => {
    if (!root) return
    void runAction('pull', () => api().request('/git/action', 'POST', { path: root, action: 'pull' }), '已拉取')
  }

  const commitGit = (): void => {
    if (!root) return
    setBusy('commit')
    setNotice(null)
    void (async () => {
      try {
        const result = await api().gitCommit(root, commitMessage)
        setNotice({
          tone: result.ok ? 'ok' : 'error',
          text: result.ok ? firstLine(result.output) || '已提交' : result.output || '提交失败',
        })
        if (result.ok) {
          setCommitOpen(false)
          await refreshState()
        }
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
      } finally {
        setBusy(null)
      }
    })()
  }

  const saveRemote = (): void => {
    if (!root) return
    void runAction(
      'remote',
      () => api().request('/git', 'POST', { path: root, remote: remoteValue }),
      '远端已保存',
    ).then((ok) => {
      if (ok) setRemoteOpen(false)
    })
  }

  const pickFolder = (): void => {
    void api()
      .pickFolder()
      .then((picked) => {
        if (picked) setRoot(picked)
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const workspaceOptions = useMemo<DevWorkspace[]>(() => {
    const list = [...workspaces]
    if (root && !list.some((item) => samePath(item.path, root))) {
      list.unshift({ id: 'current', path: root, title: baseName(root) })
    }
    return list
  }, [workspaces, root])

  const renderTree = (entry: DevTreeEntry): ReactNode => (
    <TreeRow
      key={entry.path}
      entry={entry}
      depth={0}
      expanded={expanded}
      selected={selected}
      onToggle={toggleDir}
      onSelect={setSelected}
      onOpen={(path) => void openFile(path)}
    />
  )

  return (
    <div className="dev-pane">
      <div className="dev-head">
        <span className="dev-title">开发工作台</span>
        <select
          className="dev-select"
          value={root ?? ''}
          onChange={(event) => setRoot(event.target.value || null)}
          disabled={!workspaceOptions.length}
        >
          <option value="">选择工作区</option>
          {workspaceOptions.map((item) => (
            <option key={`${item.id}:${item.path}`} value={item.path}>
              {item.title || baseName(item.path)}
            </option>
          ))}
        </select>
        <button type="button" onClick={pickFolder} disabled={!port}>
          打开文件夹
        </button>
        <button type="button" onClick={() => setReloadKey((value) => value + 1)} disabled={!root}>
          刷新
        </button>
      </div>

      <div className="dev-body">
        <aside className="dev-side">
          <section className="dev-section dev-files">
            <div className="dev-section-head">
              <span>文件</span>
              <input
                className="dev-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索文件"
                spellCheck={false}
                disabled={!root}
              />
            </div>
            <div className="dev-tree">
              {treeError ? <div className="dev-note error">{treeError}</div> : null}
              {!tree && !treeError ? <div className="dev-note">读取目录…</div> : null}
              {query.trim() ? (
                searching ? (
                  <div className="dev-note">搜索中…</div>
                ) : results && results.length ? (
                  results.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      className={`tree-row tree-result${selected === item.path ? ' is-selected' : ''}`}
                      title={item.path}
                      onClick={() => setSelected(item.path)}
                      onDoubleClick={() => void openFile(item.path)}
                    >
                      <span className="tree-name">{item.rel || item.name}</span>
                      <span className="tree-path">{item.path}</span>
                    </button>
                  ))
                ) : (
                  <div className="dev-note">没有匹配的文件</div>
                )
              ) : (
                tree?.map(renderTree)
              )}
            </div>
          </section>

          <section className="dev-section dev-publish">
            <div className="dev-section-head">
              <span>发布</span>
              <span className="dev-sub">{project ? baseName(project.path) : ''}</span>
            </div>

            {git?.isRepo ? (
              <div className="dev-git">
                <div className="dev-row">
                  <span className="dev-branch">{git.branch || 'detached'}</span>
                  <span className="dev-muted" title={git.remote || ''}>
                    {git.remote || '未配置远端'}
                  </span>
                </div>
                <div className="dev-actions">
                  <button type="button" onClick={() => setCommitOpen((value) => !value)} disabled={Boolean(busy)}>
                    提交
                  </button>
                  <button type="button" onClick={pushGit} disabled={!git.remote || Boolean(busy)}>
                    推送
                  </button>
                  <button type="button" onClick={pullGit} disabled={!git.remote || Boolean(busy)}>
                    拉取
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRemoteOpen((value) => !value)
                      setRemoteValue(git.remote || '')
                    }}
                    disabled={Boolean(busy)}
                  >
                    远端
                  </button>
                </div>
                {commitOpen ? (
                  <div className="dev-form">
                    <input
                      value={commitMessage}
                      onChange={(event) => setCommitMessage(event.target.value)}
                      placeholder="提交说明"
                      maxLength={200}
                    />
                    <button type="button" className="primary" onClick={commitGit} disabled={Boolean(busy)}>
                      确认提交
                    </button>
                  </div>
                ) : null}
                {remoteOpen ? (
                  <div className="dev-form">
                    <input
                      value={remoteValue}
                      onChange={(event) => setRemoteValue(event.target.value)}
                      placeholder="git 远端地址"
                      spellCheck={false}
                    />
                    <button type="button" onClick={saveRemote} disabled={Boolean(busy)}>
                      保存
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="dev-muted">不是 Git 仓库</div>
            )}

            <div className="dev-targets">
              {targets.length ? (
                targets.map((target) => (
                  <div className="dev-target" key={target.id}>
                    <div className="dev-target-name">
                      {target.name || target.type || target.id}
                      <span className="dev-muted">{target.env || ''}</span>
                    </div>
                    <button type="button" onClick={() => deployProject(target)} disabled={Boolean(busy)}>
                      部署
                    </button>
                  </div>
                ))
              ) : (
                <div className="dev-muted">未配置发布目标</div>
              )}
              <div className="dev-actions">
                <button type="button" onClick={buildProject} disabled={Boolean(busy)}>
                  构建
                </button>
                <label className="dev-check">
                  <input
                    type="checkbox"
                    checked={skipBuild}
                    onChange={(event) => setSkipBuild(event.target.checked)}
                  />
                  跳过构建
                </label>
              </div>
              {lastDeploy ? (
                <div className="dev-muted">
                  上次部署：{lastDeploy.status || ''} · {lastDeploy.targetName || lastDeploy.target || ''}
                </div>
              ) : null}
            </div>
          </section>
        </aside>

        <section className="dev-main">
          <div className="dev-preview-head">
            <div className="dev-tabs">
              <button
                type="button"
                className={view === 'preview' ? 'is-active' : ''}
                onClick={() => setView('preview')}
              >
                预览
              </button>
              <button
                type="button"
                className={view === 'logs' ? 'is-active' : ''}
                onClick={() => setView('logs')}
              >
                日志
              </button>
            </div>
            <div className="dev-actions">
              {running ? (
                <button type="button" onClick={stopServer} disabled={Boolean(busy)}>
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  onClick={startServer}
                  disabled={!project || Boolean(busy) || starting}
                >
                  启动
                </button>
              )}
              <button type="button" onClick={testServer} disabled={!running || Boolean(busy)}>
                测试
              </button>
              <button type="button" onClick={buildProject} disabled={Boolean(busy)}>
                构建
              </button>
              <button type="button" onClick={clearLogs} disabled={!server || Boolean(busy)}>
                清空
              </button>
              <button
                type="button"
                onClick={() => previewUrl && window.open(previewUrl, '_blank')}
                disabled={!previewUrl}
              >
                浏览器
              </button>
            </div>
          </div>

          <div className="dev-server-line">
            <span className={`dev-dot ${server?.status ?? 'stopped'}`} />
            <span>{serverLabel(server?.status)}</span>
            <span className="dev-muted">
              {server?.command || project?.detected?.devCommand || '未探测到启动命令'}
            </span>
            <span className="dev-spacer" />
            <span className="dev-muted">{previewUrl}</span>
          </div>

          <div className="dev-preview-body">
            {view === 'preview' ? (
              running && previewUrl ? (
                <iframe className="dev-frame" src={previewUrl} title="运行预览" />
              ) : (
                <div className="dev-empty">服务未运行</div>
              )
            ) : (
              <pre className="dev-logs">{logs.join('\n') || '暂无日志'}</pre>
            )}
          </div>

          {lastBuild ? (
            <div className="dev-build-line">
              构建：{lastBuild.status || ''} · {lastBuild.name || ''}
              {lastBuild.duration ? ` · ${elapsed(lastBuild.duration)}` : ''}
            </div>
          ) : null}
        </section>
      </div>

      {notice ? (
        <div className={`dev-toast ${notice.tone}`} onDoubleClick={() => setNotice(null)}>
          {notice.text}
        </div>
      ) : null}
    </div>
  )
}