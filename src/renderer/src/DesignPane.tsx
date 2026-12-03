import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  DesignAsset,
  DesignFile,
  DesignKind,
  DesignSelection,
  DesignState,
  DesignVariable,
  DesignVersion,
} from '../../shared/design'
import { DESIGN_KIND_LABELS } from '../../shared/design'
import { DesignAssetList } from './DesignAssetList'

interface DesignPaneProps {
  root: string | null
  projectRoot: string | null
  active: boolean
  changeSeq: number
  onHandoff: (text: string) => Promise<boolean>
}

type Framework = 'react' | 'vue' | 'html'

interface ScreenCardProps {
  file: DesignFile
  origin: string
  changeKey: number
  selected: boolean
  onSelect: () => void
  register: (element: HTMLIFrameElement | null) => void
  onLoad: (element: HTMLIFrameElement) => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 每屏按容器宽度等比缩放；设计页仍用自己的 1280×800 / 390×844 视口渲染。 */
function ScreenCard(props: ScreenCardProps): ReactElement {
  const { file, origin, changeKey, selected, onSelect, register, onLoad } = props
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(0.5)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const update = (): void => {
      const width = Math.max(180, host.clientWidth - 20)
      setScale(Math.min(1, width / file.width, 400 / file.height))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => observer.disconnect()
  }, [file.width, file.height])

  const width = Math.max(120, Math.round(file.width * scale))
  const height = Math.max(120, Math.round(file.height * scale))
  const source = `${origin}/${encodeURI(file.rel.split('\\').join('/'))}?v=${changeKey}`

  return (
    <article className={`design-card${selected ? ' is-selected' : ''}`} onClick={onSelect}>
      <header className="design-card-head">
        <span className="design-card-name" title={file.path}>{file.name}</span>
        <span className="design-card-kind">{DESIGN_KIND_LABELS[file.kind] ?? file.kind}</span>
        <span className="design-card-size">{file.width}×{file.height}</span>
      </header>
      <div ref={hostRef} className="design-card-screen" style={{ height: height + 20 }}>
        <div className="design-screen" style={{ width, height }}>
          <iframe
            ref={register}
            title={file.title || file.name}
            src={source}
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            style={{
              width: file.width,
              height: file.height,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            onLoad={(event) => onLoad(event.currentTarget)}
          />
        </div>
      </div>
    </article>
  )
}

export function DesignPane(props: DesignPaneProps): ReactElement {
  const { root, projectRoot, active, changeSeq, onHandoff } = props
  const [state, setState] = useState<DesignState | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedRel, setSelectedRel] = useState<string | null>(null)
  const [selection, setSelection] = useState<DesignSelection | null>(null)
  const [picking, setPicking] = useState(false)
  const [framework, setFramework] = useState<Framework>('react')
  const [newKind, setNewKind] = useState<DesignKind>('web')
  const [versionId, setVersionId] = useState('')
  const [changeKey, setChangeKey] = useState(0)
  const iframesRef = useRef(new Map<string, HTMLIFrameElement>())
  const pickingRef = useRef(false)

  const load = useCallback(async (): Promise<void> => {
    if (!root) {
      setState(null)
      return
    }
    setLoading(true)
    setError('')
    try {
      const next = await window.personWorkbench.devWorkbench.request<DesignState>(
        '/design/state',
        'POST',
        { root },
      )
      if (!next?.ok || !Array.isArray(next.files)) throw new Error('设计状态无效')
      const assets = Array.isArray(next.assets) ? next.assets : []
      setState({ ...next, assets })
      setSelectedRel((current) => (
        current && next.files.some(file => file.rel === current) ? current : next.files[0]?.rel ?? null
      ))
      setVersionId((current) => (
        current && next.versions.some(version => version.id === current)
          ? current
          : next.versions[0]?.id ?? ''
      ))
      // 同一文件也可能被 DSH 重写；推进 key 让 iframe 重新加载。
      setChangeKey((value) => value + 1)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setLoading(false)
    }
  }, [root])

  useEffect(() => {
    setSelection(null)
    setSelectedRel(null)
    setPicking(false)
    pickingRef.current = false
  }, [root])

  useEffect(() => {
    if (!active || !root) return
    void load()
  }, [active, changeSeq, load, root])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4200)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const handler = (event: MessageEvent): void => {
      const data = event.data as (DesignSelection & { source?: unknown; type?: unknown }) | null
      if (!data || data.source !== 'pw-design' || data.type !== 'select') return
      if (!state?.origin || event.origin !== state.origin) return
      setSelection({ ...data, file: selectedRel ?? undefined })
      setNotice(`已选中 ${data.selector}`)
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [selectedRel, state?.origin])

  const applyPicker = useCallback((enabled: boolean): void => {
    const origin = state?.origin
    if (!origin) return
    pickingRef.current = enabled
    setPicking(enabled)
    for (const iframe of iframesRef.current.values()) {
      iframe.contentWindow?.postMessage({ source: 'pw-design-host', type: 'picker', enabled }, origin)
    }
  }, [state?.origin])

  useEffect(() => {
    if (!picking) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') applyPicker(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [applyPicker, picking])

  const run = useCallback(async (task: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await task()
    } catch (failure) {
      setNotice(errorText(failure))
    } finally {
      setBusy(false)
    }
  }, [busy])

  const openFolder = (): void => {
    if (!root) return
    void run(async () => {
      await window.personWorkbench.devWorkbench.openPath(root, root)
    })
  }

  const refresh = (): void => {
    void run(async () => {
      await load()
      setNotice('已刷新')
    })
  }

  const createScreen = (): void => {
    if (!root) return
    void run(async () => {
      const created = await window.personWorkbench.devWorkbench.request<{
        ok: boolean
        file?: string
        origin?: string
      }>('/design/new', 'POST', { root, kind: newKind })
      await load()
      if (created?.file) {
        const normalized = created.file.split('\\').join('/')
        const normalizedRoot = root.split('\\').join('/').replace(/\/+$/, '')
        if (normalized.startsWith(normalizedRoot)) {
          setSelectedRel(normalized.slice(normalizedRoot.length).replace(/^\/+/, ''))
          setSelection(null)
        }
      }
      setNotice('已新建设计屏')
    })
  }

  const takeSnapshot = (): void => {
    if (!root) return
    void run(async () => {
      await window.personWorkbench.devWorkbench.request('/design/snapshot', 'POST', {
        root,
        label: '手动快照',
      })
      await load()
      setNotice('已保存版本')
    })
  }

  const restoreVersion = (): void => {
    if (!root || !versionId) return
    if (!window.confirm('恢复这一版会覆盖当前 design/ 文件，继续？')) return
    void run(async () => {
      await window.personWorkbench.devWorkbench.request('/design/restore', 'POST', {
        root,
        id: versionId,
      })
      await load()
      setNotice('已恢复版本')
    })
  }

  const exportImage = (): void => {
    if (!state?.origin || !state.files.length) return
    const target = state.files.find(file => file.rel === selectedRel) ?? state.files[0]
    void run(async () => {
      const url = `${state.origin}/${target.rel.split('/').map(encodeURIComponent).join('/')}`
      const result = await window.personWorkbench.design.exportImage({
        url,
        root: state.root,
        rel: target.rel,
        width: target.width,
        height: target.height,
      })
      await window.personWorkbench.clipboard.writeText(result.path).catch(() => undefined)
      setNotice(`已导出 ${result.rel}，路径已复制`)
    })
  }

  const copyVariable = (variable: DesignVariable): void => {
    const name = variable.name.startsWith('--') ? variable.name : `--${variable.name}`
    void window.personWorkbench.clipboard
      .writeText(`${name}: ${variable.value};`)
      .then(() => setNotice(`已复制 ${name}`))
      .catch(() => setNotice('复制失败'))
  }

  const copyAsset = (asset: DesignAsset): void => {
    void window.personWorkbench.clipboard
      .writeText(asset.rel)
      .then(() => setNotice(`已复制 ${asset.rel}`))
      .catch(() => setNotice('复制失败'))
  }

  const insertAsset = (asset: DesignAsset): void => {
    if (!state) return
    void run(async () => {
      const inserted = await onHandoff(`参考设计素材：${asset.rel}（设计目录：${state.root}）`)
      setNotice(inserted ? '已插入素材引用' : '已复制到剪贴板')
    })
  }

  const handoff = (): void => {
    if (!state?.files.length) return
    const target = state.files.find(file => file.rel === selectedRel) ?? state.files[0]
    const parts = [
      '请按设计稿实现 UI',
      `设计目录：${state.root}`,
      `设计文件：${target.rel}`,
      selection
        ? `选中元素：${selection.selector}${selection.text ? `，文本「${selection.text.slice(0, 120)}」` : ''}`
        : '',
      `目标框架：${framework === 'html' ? 'HTML/CSS' : framework}`,
      '先读设计文件和 tokens.css，再在项目里实现组件，保留设计变量、间距和状态',
    ].filter(Boolean)
    void run(async () => {
      const inserted = await onHandoff(parts.join('；'))
      setNotice(inserted ? '已插入 DSH 输入框' : '已复制到剪贴板')
    })
  }

  const selectedFile = state?.files.find(file => file.rel === selectedRel) ?? null
  const projectName = projectRoot?.split(/[\\/]/).filter(Boolean).pop() ?? null

  return (
    <section className="pane pane-design">
      <div className="design-toolbar">
        <div className="design-title">
          <strong>设计工作台</strong>
          {projectName ? <span className="design-project">{projectName}</span> : null}
          <span className="design-root" title={root ?? ''}>{root ?? '未打开项目'}</span>
        </div>
        <div className="design-actions">
          {notice ? <span className="design-notice">{notice}</span> : null}
          <button type="button" onClick={openFolder} disabled={!root || busy} title="在资源管理器中打开 design 目录">
            打开目录
          </button>
          <button type="button" onClick={refresh} disabled={!root || busy || loading} title="重新读取设计文件">
            刷新
          </button>
          <button
            type="button"
            className={picking ? 'primary' : ''}
            onClick={() => applyPicker(!picking)}
            disabled={!state?.files.length || busy}
            title="在预览里点选元素，选中内容会进入右侧说明"
          >
            选择元素
          </button>
          <select
            value={newKind}
            onChange={(event) => setNewKind(event.target.value as DesignKind)}
            disabled={!root || busy}
            title="新建设计屏的尺寸类型"
          >
            {Object.entries(DESIGN_KIND_LABELS).map(([kind, label]) => (
              <option key={kind} value={kind}>{label}</option>
            ))}
          </select>
          <button type="button" onClick={createScreen} disabled={!root || busy} title="新建一屏空白 HTML">
            新建
          </button>
          <button type="button" onClick={takeSnapshot} disabled={!root || busy} title="保存当前 design 目录快照">
            快照
          </button>
          <button
            type="button"
            onClick={exportImage}
            disabled={!state?.files.length || busy || loading}
            title="把选中屏导出为 PNG，存到 design/exports/"
          >
            导出
          </button>
          <select
            value={versionId}
            onChange={(event) => setVersionId(event.target.value)}
            disabled={!state?.versions.length || busy}
            title="选择版本"
          >
            {state?.versions.length ? state.versions.map(version => (
              <option key={version.id} value={version.id}>
                {version.label} · {new Date(version.at).toLocaleString()}
              </option>
            )) : <option value="">无版本</option>}
          </select>
          <button type="button" onClick={restoreVersion} disabled={!versionId || busy} title="恢复选中的版本">
            恢复
          </button>
          <select
            value={framework}
            onChange={(event) => setFramework(event.target.value as Framework)}
            disabled={busy}
            title="交给开发时使用的目标框架"
          >
            <option value="react">React</option>
            <option value="vue">Vue</option>
            <option value="html">HTML/CSS</option>
          </select>
          <button
            type="button"
            className="primary"
            onClick={handoff}
            disabled={!state?.files.length || busy}
            title="把设计目录、文件和选中元素写进 DSH 输入框"
          >
            交给开发
          </button>
        </div>
      </div>

      {!root ? (
        <div className="design-empty">
          <strong>先打开一个项目</strong>
          <span>设计稿会保存到项目根的 design/，跟随仓库。</span>
        </div>
      ) : error ? (
        <div className="design-empty is-error">
          <strong>设计工作台加载失败</strong>
          <span>{error}</span>
          <button type="button" onClick={refresh} disabled={busy}>重试</button>
        </div>
      ) : loading && !state ? (
        <div className="design-empty"><span>正在读取设计文件…</span></div>
      ) : !state?.files.length ? (
        <div className="design-empty">
          <strong>还没有设计稿</strong>
          <button type="button" className="primary" onClick={createScreen} disabled={busy}>新建设计屏</button>
        </div>
      ) : (
        <div className="design-body">
          <div className="design-canvas">
            {state.files.map((file) => (
              <ScreenCard
                key={file.rel}
                file={file}
                origin={state.origin}
                changeKey={changeKey}
                selected={file.rel === selectedRel}
                onSelect={() => {
                  setSelectedRel(file.rel)
                  setSelection(null)
                }}
                register={(element) => {
                  if (element) iframesRef.current.set(file.rel, element)
                  else iframesRef.current.delete(file.rel)
                }}
                onLoad={(element) => {
                  if (pickingRef.current) {
                    element.contentWindow?.postMessage(
                      { source: 'pw-design-host', type: 'picker', enabled: true },
                      state.origin,
                    )
                  }
                }}
              />
            ))}
          </div>
          <aside className="design-side">
            <section className="design-side-section">
              <h3>选中</h3>
              {selection ? (
                <div className="design-selected">
                  <code>{selection.selector}</code>
                  {selection.text ? <p>{selection.text.slice(0, 200)}</p> : null}
                  <span>{selection.file ?? selectedFile?.rel ?? ''}</span>
                  <button type="button" onClick={() => setSelection(null)}>清除</button>
                </div>
              ) : (
                <p className="design-muted">未选中元素</p>
              )}
            </section>
            <DesignAssetList
              origin={state.origin}
              assets={state.assets}
              onCopy={copyAsset}
              onInsert={insertAsset}
            />
            <section className="design-side-section">
              <h3>设计变量</h3>
              {state.variables.length ? (
                <div className="design-vars">
                  {state.variables.map((variable) => (
                    <button
                      key={`${variable.file}:${variable.name}`}
                      type="button"
                      onClick={() => copyVariable(variable)}
                      title={`${variable.file} · 点击复制`}
                    >
                      <span>{variable.name}</span>
                      <code>{variable.value}</code>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="design-muted">tokens.css 里还没有变量</p>
              )}
            </section>
            <section className="design-side-section">
              <h3>版本</h3>
              {state.versions.length ? (
                <div className="design-versions">
                  {state.versions.map((version: DesignVersion) => (
                    <button
                      key={version.id}
                      type="button"
                      className={version.id === versionId ? 'is-active' : ''}
                      onClick={() => setVersionId(version.id)}
                    >
                      <span>{version.label}</span>
                      <small>{new Date(version.at).toLocaleString()}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="design-muted">还没有版本</p>
              )}
            </section>
          </aside>
        </div>
      )}
    </section>
  )
}