import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  EnvironmentState,
  Toolchain,
  ToolchainKind,
} from '../../shared/environment'

interface Props {
  projectPath: string | null
  onClose: () => void
  onChanged: () => void
}

function environmentApi() {
  return window.personWorkbench.environment
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function optionsOf(toolchains: Toolchain[], kind: ToolchainKind): Toolchain[] {
  return toolchains.filter((item) => item.kind === kind)
}

function optionLabel(item: Toolchain): string {
  return `${item.version} · ${item.path}`
}

export function EnvironmentDialog({ projectPath, onClose, onChanged }: Props): ReactElement {
  const [state, setState] = useState<EnvironmentState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [defaultJdk, setDefaultJdk] = useState('')
  const [defaultMaven, setDefaultMaven] = useState('')
  const [defaultRepo, setDefaultRepo] = useState('')
  const [dataRootDraft, setDataRootDraft] = useState('')
  const [projectFollow, setProjectFollow] = useState(true)
  const [projectJdk, setProjectJdk] = useState('')
  const [projectMaven, setProjectMaven] = useState('')
  const [projectRepo, setProjectRepo] = useState('')

  const applyState = (next: EnvironmentState | null): void => {
    setState(next)
    if (!next) return
    setDefaultJdk(next.defaultEnvironment?.jdkId ?? '')
    setDefaultMaven(next.defaultEnvironment?.mavenId ?? '')
    setDefaultRepo(next.defaultEnvironment?.repoPath ?? '')
    setDataRootDraft(next.settings.dataRoot ?? '')
    const overrides = next.project?.overrides ?? {}
    const hasOverride = Boolean(overrides.jdkId || overrides.mavenId || overrides.repoPath)
    setProjectFollow(!hasOverride)
    setProjectJdk(overrides.jdkId ?? '')
    setProjectMaven(overrides.mavenId ?? '')
    setProjectRepo(overrides.repoPath ?? '')
  }

  const load = async (force = false): Promise<void> => {
    setError(null)
    try {
      applyState(await environmentApi().getState(projectPath, force))
    } catch (caught) {
      setError(errorText(caught))
    }
  }

  useEffect(() => {
    void load()
    // projectPath 变了就重新取该项目的环境；load 是稳定的一次性调用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const jdks = useMemo(() => optionsOf(state?.toolchains ?? [], 'jdk'), [state])
  const mavens = useMemo(() => optionsOf(state?.toolchains ?? [], 'maven'), [state])

  const run = async (key: string, task: () => Promise<void>): Promise<void> => {
    setBusy(key)
    setError(null)
    try {
      await task()
      onChanged()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setBusy(null)
    }
  }

  const chooseDataRoot = (): void => {
    void run('data-root', async () => {
      const next = await environmentApi().chooseDataRoot()
      if (next) applyState(next)
    })
  }

  const applyDataRoot = (): void => {
    if (!dataRootDraft.trim()) return
    void run('data-root', async () => {
      const next = await environmentApi().setDataRoot(dataRootDraft.trim())
      applyState(next)
    })
  }

  const pickToolchain = (kind: ToolchainKind): void => {
    void run(`pick-${kind}`, async () => {
      const picked = await environmentApi().pickToolchain(kind)
      if (!picked) return
      const next = await environmentApi().getState(projectPath, true)
      applyState(next)
      if (kind === 'jdk') setDefaultJdk(picked.id)
      if (kind === 'maven') setDefaultMaven(picked.id)
    })
  }

  const pickRepo = (target: 'default' | 'project'): void => {
    void run(`repo-${target}`, async () => {
      const picked = await environmentApi().pickFolder('选择 Maven 仓库目录')
      if (!picked) return
      if (target === 'default') setDefaultRepo(picked)
      else setProjectRepo(picked)
    })
  }

  const saveDefault = (): void => {
    void run('save-default', async () => {
      const next = await environmentApi().setDefault(
        {
          jdkId: defaultJdk || null,
          mavenId: defaultMaven || null,
          repoPath: defaultRepo || null,
        },
        projectPath,
      )
      applyState(next)
    })
  }

  const saveProject = (): void => {
    if (!projectPath) return
    void run('save-project', async () => {
      const next = await environmentApi().setProject(projectPath, {
        overrides: projectFollow
          ? { jdkId: null, mavenId: null, repoPath: null }
          : {
              jdkId: projectJdk || null,
              mavenId: projectMaven || null,
              repoPath: projectRepo || null,
            },
      })
      applyState(next)
    })
  }

  const openDataRoot = (): void => {
    if (!state?.settings.dataRoot) return
    void environmentApi().openPath(state.settings.dataRoot).catch((caught) => setError(errorText(caught)))
  }

  const resolved = state?.resolved ?? null
  const inspection = state?.inspection ?? null

  return (
    <div className="env-overlay" role="presentation" onMouseDown={onClose}>
      <div
        className="env-panel"
        role="dialog"
        aria-modal="true"
        aria-label="环境设置"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="env-head">
          <span>环境</span>
          <button type="button" onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="env-body">
          {error ? <div className="dev-note error">{error}</div> : null}

          <section className="env-section">
            <div className="env-section-head">
              <span>数据目录</span>
              <div className="dev-actions">
                <button type="button" onClick={chooseDataRoot} disabled={Boolean(busy)}>
                  选择
                </button>
                <button
                  type="button"
                  onClick={openDataRoot}
                  disabled={!state?.settings.dataRoot || Boolean(busy)}
                >
                  打开
                </button>
              </div>
            </div>
            <div className="env-row">
              <label>目录</label>
              <input
                value={dataRootDraft}
                onChange={(event) => setDataRootDraft(event.target.value)}
                placeholder="选择或输入数据目录"
                spellCheck={false}
                title={state?.settings.dataRoot ?? ''}
              />
              <button
                type="button"
                onClick={applyDataRoot}
                disabled={!dataRootDraft.trim() || Boolean(busy)}
              >
                应用
              </button>
            </div>
          </section>

          <section className="env-section">
            <div className="env-section-head">
              <span>默认环境</span>
              <button type="button" className="primary" onClick={saveDefault} disabled={Boolean(busy)}>
                保存
              </button>
            </div>

            <div className="env-row">
              <label>JDK</label>
              <select value={defaultJdk} onChange={(event) => setDefaultJdk(event.target.value)}>
                <option value="">未设置</option>
                {jdks.map((item) => (
                  <option key={item.id} value={item.id}>
                    {optionLabel(item)}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => pickToolchain('jdk')} disabled={Boolean(busy)}>
                添加
              </button>
            </div>

            <div className="env-row">
              <label>Maven</label>
              <select value={defaultMaven} onChange={(event) => setDefaultMaven(event.target.value)}>
                <option value="">未设置</option>
                {mavens.map((item) => (
                  <option key={item.id} value={item.id}>
                    {optionLabel(item)}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => pickToolchain('maven')} disabled={Boolean(busy)}>
                添加
              </button>
            </div>

            <div className="env-row">
              <label>仓库</label>
              <input
                value={defaultRepo}
                onChange={(event) => setDefaultRepo(event.target.value)}
                placeholder={state?.settings.dataRoot ? '默认使用数据目录下的 cache/m2' : '未设置'}
                spellCheck={false}
              />
              <button type="button" onClick={() => pickRepo('default')} disabled={Boolean(busy)}>
                选择
              </button>
            </div>
          </section>

          <section className="env-section">
            <div className="env-section-head">
              <span>当前项目</span>
              <button
                type="button"
                className="primary"
                onClick={saveProject}
                disabled={!projectPath || Boolean(busy)}
              >
                保存
              </button>
            </div>
            <div className="env-path" title={projectPath ?? ''}>
              {projectPath || '先选择工作区'}
            </div>

            <label className="env-check">
              <input
                type="checkbox"
                checked={projectFollow}
                onChange={(event) => setProjectFollow(event.target.checked)}
                disabled={!projectPath}
              />
              跟随默认环境
            </label>

            {!projectFollow ? (
              <>
                <div className="env-row">
                  <label>JDK</label>
                  <select value={projectJdk} onChange={(event) => setProjectJdk(event.target.value)}>
                    <option value="">跟随默认</option>
                    {jdks.map((item) => (
                      <option key={item.id} value={item.id}>
                        {optionLabel(item)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="env-row">
                  <label>Maven</label>
                  <select
                    value={projectMaven}
                    onChange={(event) => setProjectMaven(event.target.value)}
                  >
                    <option value="">跟随默认</option>
                    {mavens.map((item) => (
                      <option key={item.id} value={item.id}>
                        {optionLabel(item)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="env-row">
                  <label>仓库</label>
                  <input
                    value={projectRepo}
                    onChange={(event) => setProjectRepo(event.target.value)}
                    placeholder="跟随默认"
                    spellCheck={false}
                  />
                  <button type="button" onClick={() => pickRepo('project')} disabled={Boolean(busy)}>
                    选择
                  </button>
                </div>
              </>
            ) : null}
          </section>

          <section className="env-section">
            <div className="env-section-head">
              <span>项目检测</span>
              <span className="dev-sub">{resolved?.environmentName || ''}</span>
            </div>
            <div className="env-kv">
              <span>类型</span>
              <b>{inspection?.kind ?? 'unknown'}</b>
            </div>
            <div className="env-kv">
              <span>Java</span>
              <b>{inspection?.javaVersion || '未声明'}</b>
            </div>
            <div className="env-kv">
              <span>Spring Boot</span>
              <b>{inspection?.springBoot ? inspection.springBootVersion || '是' : '否'}</b>
            </div>
            <div className="env-kv">
              <span>解析</span>
              <b>{resolved ? [resolved.jdk?.version, resolved.maven?.version].filter(Boolean).join(' / ') || '未配置' : '—'}</b>
            </div>
            {resolved?.repoPath ? (
              <div className="env-path" title={resolved.repoPath}>
                {resolved.repoPath}
              </div>
            ) : null}
            {resolved?.warnings.map((warning) => (
              <div className="env-warn" key={warning}>
                {warning}
              </div>
            ))}
            {resolved?.blocking ? <div className="env-warn">{resolved.blocking}</div> : null}
          </section>

          <details className="env-details">
            <summary>已检测工具链（{state?.toolchains.length ?? 0}）</summary>
            {(state?.toolchains ?? []).map((item) => (
              <div className="env-kv" key={item.id}>
                <span>{item.kind}</span>
                <b title={item.path}>
                  {item.version} · {item.path}
                </b>
              </div>
            ))}
          </details>
        </div>
      </div>
    </div>
  )
}