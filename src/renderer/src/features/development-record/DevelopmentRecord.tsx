import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { RecordPlacement } from '../../../../shared/development-record'
import './development-record.css'
import { RecordInspector } from './RecordInspector'
import { TimelineBoard } from './TimelineBoard'
import { layoutRecord } from './record-layout'
import { liveEditCounts, liveEditsForNode } from './record-live-edits'
import { useRecordGraph } from './useRecordGraph'
import { useRecordLiveEdits } from './useRecordLiveEdits'

interface Props {
  root: string
  online: boolean
  onBack?: () => void
  openSession: (id: string) => void
}

const MIN_ZOOM = 0.55
const MAX_ZOOM = 1.5

function cleanError(reason: unknown): string {
  return String(reason).replace(/^Error:\s*/, '')
}

export function DevelopmentRecord({ root, online, onBack, openSession }: Props): JSX.Element {
  const api = window.personWorkbench.developmentRecord
  const graph = useRecordGraph(root)
  const [zoom, setZoom] = useState(1)
  const [follow, setFollow] = useState(true)
  const [opening, setOpening] = useState<RecordPlacement | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [copied, setCopied] = useState(false)
  const [localError, setLocalError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [canvasWidth, setCanvasWidth] = useState(0)
  const canvas = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const earlierAnchor = useRef<{ height: number; top: number } | null>(null)
  const copyTimer = useRef<number | undefined>(undefined)

  const layout = useMemo(() => layoutRecord(graph.nodes, canvasWidth), [graph.nodes, canvasWidth])
  const liveEdits = useRecordLiveEdits(graph.nodes)
  const editCounts = useMemo(() => liveEditCounts(graph.nodes, liveEdits), [graph.nodes, liveEdits])
  const nodeLiveEdits = useMemo(
    () => liveEditsForNode(graph.node, liveEdits),
    [graph.node, liveEdits]
  )
  const project = root.split(/[\\/]/).filter(Boolean).at(-1) ?? root
  const busy = !online || opening !== null || deleting

  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        setZoom((value) => {
          const next = value + (event.deltaY < 0 ? 0.1 : -0.1)
          return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100))
        })
        return
      }
      if (event.deltaY < 0) setFollow(false)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const element = canvas.current
    if (!element) return
    // 减去画布左右 padding 后的内容宽度：布局用它决定主干是否落在可视区正中。
    const update = (): void => setCanvasWidth(Math.max(0, element.clientWidth - 52))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!follow) return
    const element = canvas.current
    if (!element) return
    const frame = requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [follow, graph.nodes.length, layout.height])

  useEffect(() => {
    const element = canvas.current
    if (!element || !graph.selected) return
    // 分支节点可能在画布右侧视野外，选中后把它带进视野，避免只剩一个高亮边框。
    element.querySelector<HTMLElement>(`[data-node-id="${graph.selected}"]`)?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest'
    })
  }, [graph.selected])

  useEffect(() => {
    setCopied(false)
    setOpening(null)
    setDeleting(false)
    setFollow(true)
    setZoom(1)
    setLocalError('')
  }, [root])

  useEffect(() => () => {
    if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
  }, [])

  useLayoutEffect(() => {
    const element = canvas.current
    const anchor = earlierAnchor.current
    if (!element || !anchor) return
    element.scrollTop = anchor.top + (element.scrollHeight - anchor.height)
    earlierAnchor.current = null
  }, [graph.nodes.length])

  async function open(placement: RecordPlacement, anchor?: string): Promise<void> {
    if (!online) return
    setOpening(placement)
    setError('')
    try {
      const id = await api.open(root, placement, anchor)
      graph.reload()
      setFollow(true)
      openSession(id)
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setOpening(null)
    }
  }

  function setError(message: string): void {
    setLocalError(message)
  }

  async function remove(): Promise<void> {
    const node = graph.node
    if (!node) return
    setDeleting(true)
    const removed = await graph.remove(node.id)
    setDeleting(false)
    if (removed) setFollow(true)
  }

  function jumpCurrent(): void {
    setFollow(true)
    const element = canvas.current
    if (element) element.scrollTop = element.scrollHeight
  }

  function fitAll(): void {
    const element = canvas.current
    if (!element) return
    // 画布左右各留 26px：先把可见宽度换算成未缩放宽度，再决定缩放比例。
    const available = element.clientWidth - 52
    const next = Math.min(1, Math.max(MIN_ZOOM, Math.floor((available / layout.width) * 100) / 100))
    setZoom(next)
    setFollow(false)
    requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
  }

  function loadEarlier(): void {
    const element = canvas.current
    if (element) earlierAnchor.current = { height: element.scrollHeight, top: element.scrollTop }
    setFollow(false)
    graph.loadEarlier()
  }

  async function copyContext(): Promise<void> {
    const node = graph.node
    if (!node) return
    const lines = [
      '【开发记录续接】',
      `项目：${project}`,
      `当前节点：${node.title || '等待首条指令'}`,
      `节点状态：${node.state || '等待指令'}`
    ]
    const prompts = graph.turns.flatMap((turn) => turn.prompt ? [turn.prompt] : []).slice(-4)
    const results = graph.turns.flatMap((turn) => turn.results).slice(-2)
    if (prompts.length > 0) lines.push('最近指令：', ...prompts.map((text) => `- ${text}`))
    if (results.length > 0) lines.push('最近结果：', ...results.map((text) => `- ${text}`))
    try {
      await window.personWorkbench.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800)
    } catch (reason) {
      setError(cleanError(reason))
    }
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('.rec-node')) return
    const element = event.currentTarget
    drag.current = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop }
    element.setPointerCapture(event.pointerId)
    setDragging(true)
    setFollow(false)
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const start = drag.current
    if (!start) return
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!drag.current) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  return (
    <section className="development-record" aria-label="开发记录">
      <header className="rec-top">
        <div className="rec-identity">
          <span className="rec-identity-mark" aria-hidden="true" />
          <h2>开发记录</h2>
          {onBack ? (
            <>
              <button
                type="button"
                className="rec-scope-back"
                onClick={onBack}
                title="返回工作区开发记录"
              >
                工作区
              </button>
              <span className="rec-scope-sep" aria-hidden="true">/</span>
            </>
          ) : null}
          <span className={`rec-project${onBack ? ' is-scoped' : ''}`} title={root}>{project}</span>
        </div>
        <div className="rec-controls">
          {!online ? <span className="rec-offline">DSH 未连接</span> : null}
          <button
            type="button"
            className={`rec-follow${follow ? ' is-on' : ''}`}
            aria-pressed={follow}
            onClick={() => {
              if (follow) setFollow(false)
              else jumpCurrent()
            }}
          >
            <span className="rec-follow-dot" aria-hidden="true" />
            跟随实时
          </button>
          <button type="button" className="rec-ghost" onClick={jumpCurrent}>回到当前</button>
          <button type="button" className="rec-ghost" onClick={fitAll}>适应</button>
          <div className="rec-zoom" role="group" aria-label="缩放">
            <button
              type="button"
              aria-label="缩小"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom((value) => Math.max(MIN_ZOOM, Math.round((value - 0.1) * 100) / 100))}
            >−</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              aria-label="放大"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom((value) => Math.min(MAX_ZOOM, Math.round((value + 0.1) * 100) / 100))}
            >+</button>
          </div>
          <button
            type="button"
            className="rec-primary"
            disabled={busy}
            onClick={() => void open('main')}
          >
            {opening === 'main' ? '正在开启…' : '新主线'}
          </button>
        </div>
      </header>

      {localError || graph.error ? <p className="rec-error" role="alert">{localError || graph.error}</p> : null}

      <div className="rec-body">
        <div className="rec-board">
          <div
            ref={canvas}
            className={`rec-canvas${dragging ? ' is-dragging' : ''}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            {graph.loading && graph.nodes.length === 0 ? (
              <div className="rec-loading" aria-label="正在读取开发记录">
                <span /><span /><span />
              </div>
            ) : null}
            {!graph.loading && graph.nodes.length === 0 ? (
              <div className="rec-empty">
                <span className="rec-empty-mark" aria-hidden="true" />
                <h3>还没有开发记录</h3>
                <div className="rec-empty-actions">
                  <button
                    type="button"
                    className="rec-primary"
                    disabled={!online || graph.syncing || opening !== null}
                    onClick={() => void graph.syncNow()}
                  >
                    {graph.syncing ? '同步中…' : '同步历史会话'}
                  </button>
                  <button
                    type="button"
                    className="rec-ghost"
                    disabled={busy}
                    onClick={() => void open('main')}
                  >开启新会话</button>
                </div>
              </div>
            ) : null}
            {graph.nodes.length > 0 ? (
              <div
                className="rec-zoom-frame"
                style={{ width: layout.width * zoom, height: layout.height * zoom }}
              >
                <div className="rec-scale" style={{ transform: `scale(${zoom})` }}>
                  <TimelineBoard
                    layout={layout}
                    selected={graph.selected}
                    onSelect={graph.select}
                    editCounts={editCounts}
                  />
                </div>
              </div>
            ) : null}
          </div>
          {graph.hasEarlier ? (
            <button
              type="button"
              className="rec-earlier"
              disabled={graph.loadingEarlier}
              onClick={loadEarlier}
            >
              {graph.loadingEarlier ? '读取中…' : '加载更早记录'}
            </button>
          ) : null}
        </div>

        <RecordInspector
          node={graph.node}
          parentTitle={graph.parent?.title ?? ''}
          turns={graph.turns}
          liveEdits={nodeLiveEdits}
          online={online}
          opening={opening === 'continue' || opening === 'branch' ? opening : null}
          deleting={deleting}
          copied={copied}
          onOpen={(placement) => void open(placement, graph.node?.id)}
          onCopy={() => void copyContext()}
          onDelete={() => void remove()}
        />
      </div>
    </section>
  )
}