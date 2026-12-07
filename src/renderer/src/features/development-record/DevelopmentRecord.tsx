import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DevelopmentNode, RecordEvent, RecordPlacement } from '../../../../shared/development-record'
import './development-record.css'

const labels: Record<RecordEvent['kind'], string> = {
  prompt: '用户指令', start: '开始执行', tool: '工具调用',
  files: '文件改动', result: 'AI 回复', end: '执行结果',
}
const rowHeight = 92

interface Props {
  root: string
  online: boolean
  openSession: (id: string) => void
}

export function DevelopmentRecord({ root, online, openSession }: Props) {
  const api = window.personWorkbench.developmentRecord
  const [nodes, setNodes] = useState<DevelopmentNode[]>([])
  const [cursor, setCursor] = useState<number | null>(null)
  const [before, setBefore] = useState<number | undefined>()
  const [selected, setSelected] = useState('')
  const [details, setDetails] = useState<RecordEvent[]>([])
  const [zoom, setZoom] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [revision, setRevision] = useState(0)
  const [copied, setCopied] = useState(false)

  const reload = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => api.onChanged((path) => {
    const key = (value: string): string => value.replace(/\\/g, '/').toLowerCase()
    if (key(root) === key(path)) reload()
  }), [api, root, reload])

  useEffect(() => {
    let active = true
    void api.list(root, before).then((data) => {
      if (!active) return
      setNodes(data.nodes)
      setCursor(data.cursor)
    }).catch((reason: unknown) => {
      if (active) setError(String(reason))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [api, root, before, revision])

  const node = nodes.find((item) => item.id === selected)
  const nodeId = node?.id
  useEffect(() => {
    if (!nodeId) return
    let active = true
    void api.detail(root, nodeId).then((events) => {
      if (active) setDetails(events)
    }).catch((reason: unknown) => {
      if (active) setError(String(reason))
    })
    return () => { active = false }
  }, [api, root, nodeId, revision])

  const layout = useMemo(() => {
    const positions = new Map<string, { x: number; y: number }>()
    return nodes.map((item, index) => {
      const parent = item.parentId ? positions.get(item.parentId) : undefined
      const depth = item.placement === 'branch' ? Math.min((parent?.x ?? 40) + 100, 440) : 40
      const point = { x: depth, y: 24 + index * rowHeight }
      positions.set(item.id, point)
      return { item, point, parent }
    })
  }, [nodes])

  async function open(placement: RecordPlacement): Promise<void> {
    setOpening(true)
    setError('')
    try {
      const id = await api.open(root, placement, node?.id)
      setBefore(undefined)
      reload()
      openSession(id)
    } catch (reason) {
      setError(String(reason))
    } finally {
      setOpening(false)
    }
  }

  async function copyContext(): Promise<void> {
    if (!node) return
    try {
      const entries = details.filter(({ kind }) => kind === 'prompt' || kind === 'result' || kind === 'end').slice(-8)
      await window.personWorkbench.clipboard.writeText(
        [`继续开发记录：${node.title || '当前节点'}`, ...entries.map(({ kind, text }) => `${labels[kind]}：${text}`)].join('\n\n'),
      )
      setCopied(true)
    } catch (reason) {
      setError(String(reason))
    }
  }

  const height = Math.max(280, layout.length * rowHeight + 32)
  const width = Math.max(455, ...layout.map(({ point }) => point.x + 356))
  return (
    <section className="development-record" aria-label="开发记录">
      <header className="record-head">
        <div>
          <h2>开发记录</h2>
          <p>{root.split(/[\\/]/).filter(Boolean).at(-1)}</p>
        </div>
      </header>
      <div className="record-toolbar">
        <button type="button" disabled={!online || opening} onClick={() => void open('main')}>
          {nodes.length ? '主线开启会话' : '开启首条记录'}
        </button>
        <button type="button" disabled={zoom <= 0.65} onClick={() => setZoom((value) => Math.max(0.65, value - 0.15))} aria-label="缩小">−</button>
        <button type="button" onClick={() => setZoom(1)} title="恢复原始大小">{Math.round(zoom * 100)}%</button>
        <button type="button" disabled={zoom >= 1.6} onClick={() => setZoom((value) => Math.min(1.6, value + 0.15))} aria-label="放大">+</button>
        {before !== undefined && <button type="button" onClick={() => setBefore(undefined)}>最新</button>}
        {cursor !== null && <button type="button" onClick={() => setBefore(cursor)}>更早记录</button>}
        {!online && <span>DSH 离线</span>}
      </div>
      {error && <p className="record-error" role="alert">{error}</p>}
      <div className="record-content">
        <div className="record-canvas">
          {!nodes.length && (
            <p className="record-empty">
              {loading ? '正在读取开发记录…' : '从这里开启记录会话。指令、回复和执行事件会独立保存在本机。'}
            </p>
          )}
          {!!layout.length && (
            <div style={{ width: width * zoom, height: height * zoom }}>
              <div className="record-tree" style={{ width, height, transform: `scale(${zoom})` }}>
                <svg width={width} height={height} aria-hidden="true">
                  {layout.map(({ item, point, parent }) => {
                    if (!item.parentId) return null
                    const x = point.x + 9
                    const y = point.y + 30
                    const fromX = parent ? parent.x + 9 : x
                    const fromY = parent ? parent.y + 30 : 0
                    const path = fromX === x ? `M ${x} ${fromY} V ${y}`
                      : `M ${fromX} ${fromY} V ${y - 13} Q ${fromX} ${y} ${fromX + 13} ${y} H ${x}`
                    return <path key={item.id} d={path} className={parent ? item.placement : 'earlier'} />
                  })}
                </svg>
                {layout.map(({ item, point, parent }) => (
                  <button type="button" key={item.id}
                    className={`record-node ${item.placement}${item.state === '进行中' ? ' running' : ''}`}
                    style={{ left: point.x, top: point.y }}
                    aria-pressed={selected === item.id}
                    onClick={() => {
                      if (selected === item.id) return
                      setSelected(item.id)
                      setDetails([])
                      setCopied(false)
                    }}>
                    <span className="record-dot" />
                    <strong>{item.title || '等待首条指令'}</strong>
                    <span>{item.state}{!parent && item.parentId ? ' · 上游在更早记录' : ''}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {node && (
          <aside className="record-inspector">
            <h3>{node.title || '等待首条指令'}</h3>
            <time dateTime={new Date(node.at).toISOString()}>{new Date(node.at).toLocaleString()}</time>
            <div className="record-actions">
              <button type="button" disabled={!online || opening} onClick={() => void open('continue')}>开启续接会话</button>
              <button type="button" disabled={!online || opening} onClick={() => void open('branch')}>从此开分支</button>
              <button type="button" disabled={!details.length} onClick={() => void copyContext()}>{copied ? '已复制' : '复制续接上下文'}</button>
            </div>
            {details.length ? (
              <ol>
                {details.map((entry) => (
                  <li key={`${entry.sessionId}:${entry.sequence}`}>
                    <b>{labels[entry.kind]}</b>
                    {entry.text && <p>{entry.text}</p>}
                  </li>
                ))}
              </ol>
            ) : <p>有执行记录后会显示在这里。</p>}
          </aside>
        )}
      </div>
    </section>
  )
}
