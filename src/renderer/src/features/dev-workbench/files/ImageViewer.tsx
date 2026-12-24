import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { FilePreviewResult } from '../../../../../shared/file-preview'

interface Props {
  preview: FilePreviewResult
  onExternal: () => void
}

const MIN_SCALE = 0.1
const MAX_SCALE = 8
const ZOOM_STEP = 1.25
const STAGE_PADDING = 16

interface NaturalSize {
  width: number
  height: number
}

interface DragState {
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
}

// 图片预览：适应窗口 / 100% / 滚轮和按钮缩放 / 放大后拖拽平移。
// 缩放统一用 transform 表达，fitScale 根据图片原始尺寸和舞台尺寸计算，
// 避免大图从“适应窗口”第一次点击放大时直接跳到 125% 原始像素。
export function ImageViewer({ preview, onExternal }: Props): JSX.Element {
  const src = preview.url ?? preview.dataUrl ?? ''
  const [fit, setFit] = useState(true)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [natural, setNatural] = useState<NaturalSize | null>(null)
  const [stage, setStage] = useState<NaturalSize>({ width: 0, height: 0 })
  const [failed, setFailed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)

  const fitScale = useMemo(() => {
    if (!natural || stage.width === 0 || stage.height === 0) return 1
    const availableWidth = Math.max(1, stage.width - STAGE_PADDING * 2)
    const availableHeight = Math.max(1, stage.height - STAGE_PADDING * 2)
    return Math.max(0.001, Math.min(1, availableWidth / natural.width, availableHeight / natural.height))
  }, [natural, stage])
  const effectiveScale = fit ? fitScale : scale
  const minScale = Math.min(MIN_SCALE, fitScale)
  const latest = useRef({ fit, scale, fitScale })
  latest.current = { fit, scale, fitScale }

  useEffect(() => {
    setFit(true)
    setScale(1)
    setOffset({ x: 0, y: 0 })
    setNatural(null)
    setFailed(false)
    setDragging(false)
    dragRef.current = null
  }, [src])

  // 舞台尺寸会随面板拖动变化；记住它才能重新计算适应窗口的比例。
  useEffect(() => {
    const stageEl = stageRef.current
    if (!stageEl) return
    const measure = (): void => {
      setStage({ width: stageEl.clientWidth, height: stageEl.clientHeight })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stageEl)
    return () => observer.disconnect()
  }, [failed, src])

  const applyZoom = useCallback((factor: number): void => {
    const current = latest.current
    const base = current.fit ? current.fitScale : current.scale
    const floor = Math.min(MIN_SCALE, current.fitScale)
    const next = Math.min(MAX_SCALE, Math.max(floor, base * factor))
    setFit(false)
    setScale(next)
    if (next <= 1) setOffset({ x: 0, y: 0 })
  }, [])

  // React 的 onWheel 是 passive 的，preventDefault 拦不住外层滚动，这里挂原生非 passive 监听。
  useEffect(() => {
    const stageEl = stageRef.current
    if (!stageEl) return
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0) return
      event.preventDefault()
      applyZoom(event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP)
    }
    stageEl.addEventListener('wheel', onWheel, { passive: false })
    return () => stageEl.removeEventListener('wheel', onWheel)
  }, [applyZoom, failed, src])

  const fitToWindow = useCallback((): void => {
    setFit(true)
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const actualSize = useCallback((): void => {
    setFit(false)
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (fit || scale <= 1 || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    }
    setDragging(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    setOffset({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    })
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      applyZoom(ZOOM_STEP)
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault()
      applyZoom(1 / ZOOM_STEP)
    } else if (event.key === '0') {
      event.preventDefault()
      fitToWindow()
    } else if (event.key === '1') {
      event.preventDefault()
      actualSize()
    }
  }

  const atMin = effectiveScale <= minScale + 0.0001
  const atMax = effectiveScale >= MAX_SCALE - 0.0001
  const imageStyle = natural
    ? {
      width: `${natural.width}px`,
      height: `${natural.height}px`,
      transform: `translate(${offset.x}px, ${offset.y}px) scale(${effectiveScale})`,
    }
    : { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' as const }

  return (
    <div className="dev-image-viewer">
      <div className="dev-view-toolbar" role="toolbar" aria-label="图片缩放">
        <button type="button" className={fit ? 'is-active' : ''} onClick={fitToWindow}>适应窗口</button>
        <button
          type="button"
          className={!fit && Math.abs(scale - 1) < 0.001 ? 'is-active' : ''}
          onClick={actualSize}
        >
          100%
        </button>
        <span className="dev-view-spacer" />
        <button type="button" aria-label="缩小" disabled={atMin} onClick={() => applyZoom(1 / ZOOM_STEP)}>−</button>
        <span className="dev-view-value" aria-live="polite">
          {fit ? '适应' : `${Math.round(scale * 100)}%`}
        </span>
        <button type="button" aria-label="放大" disabled={atMax} onClick={() => applyZoom(ZOOM_STEP)}>＋</button>
        {natural ? (
          <span className="dev-view-meta">{natural.width} × {natural.height}</span>
        ) : null}
      </div>
      {failed ? (
        <div className="dev-file-empty">
          <span>图片加载失败，文件可能已损坏或格式不受支持。</span>
          <button type="button" onClick={onExternal}>用默认程序打开</button>
        </div>
      ) : (
        <div
          ref={stageRef}
          className={`dev-image-stage${fit ? ' is-fit' : ' is-zoomed'}${dragging ? ' is-dragging' : ''}`}
          tabIndex={0}
          role="group"
          aria-label={`${preview.name} 图片预览，滚轮缩放，放大后可拖动`}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          <img
            key={src}
            src={src}
            alt={preview.name}
            draggable={false}
            onLoad={(event) => {
              const target = event.currentTarget
              setNatural({ width: target.naturalWidth, height: target.naturalHeight })
            }}
            onError={() => setFailed(true)}
            style={imageStyle}
          />
        </div>
      )}
    </div>
  )
}
