import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from 'react'
import {
  clampRect,
  cropPixels,
  isClickGesture,
  isRepeatedClick,
  moveRect,
  placeToolbar,
  pointInRect,
  rectFromPoints,
  resizeRect,
  type Point,
  type ShotClick,
  type Rect,
  type ResizeDirection,
  type ShotOverlayPayload,
  type ShotWindow,
} from '../../../../shared/screenshot'
import './screenshot.css'

type Tool = 'select' | 'rect' | 'ellipse' | 'arrow' | 'pen' | 'highlighter' | 'mosaic' | 'text'
type DrawTool = Exclude<Tool, 'select' | 'text'>

interface AnnotationBase {
  color: string
  width: number
}

type Annotation =
  | (AnnotationBase & { kind: 'rect' | 'ellipse'; rect: Rect })
  | (AnnotationBase & { kind: 'arrow'; from: Point; to: Point })
  | (AnnotationBase & { kind: 'pen' | 'highlighter'; points: Point[] })
  | { kind: 'mosaic'; rect: Rect }
  | { kind: 'text'; point: Point; text: string; color: string; size: number }

type Interaction =
  | { mode: 'select'; start: Point; moved: boolean }
  | { mode: 'move'; start: Point; original: Rect }
  | { mode: 'resize'; start: Point; original: Rect; direction: ResizeDirection }
  | { mode: 'draw'; start: Point; kind: DrawTool; points: Point[]; color: string; width: number }

const COLORS = ['#ff3b30', '#ffd60a', '#34c759', '#0a84ff', '#ffffff', '#1f2321']
const WIDTHS = [2, 4, 7]
const BLOCK = 10
const HANDLE_DIRS: { direction: ResizeDirection; x: number; y: number }[] = [
  { direction: 'nw', x: 0, y: 0 },
  { direction: 'n', x: 0.5, y: 0 },
  { direction: 'ne', x: 1, y: 0 },
  { direction: 'e', x: 1, y: 0.5 },
  { direction: 'se', x: 1, y: 1 },
  { direction: 's', x: 0.5, y: 1 },
  { direction: 'sw', x: 0, y: 1 },
  { direction: 'w', x: 0, y: 0.5 },
]

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function pointDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function clampPoint(point: Point, rect: Rect): Point {
  return {
    x: clamp(point.x, rect.x, rect.x + rect.width),
    y: clamp(point.y, rect.y, rect.y + rect.height),
  }
}

function handlePositions(rect: Rect): { direction: ResizeDirection; point: Point }[] {
  return HANDLE_DIRS.map((item) => ({
    direction: item.direction,
    point: { x: rect.x + rect.width * item.x, y: rect.y + rect.height * item.y },
  }))
}

function hitHandle(point: Point, rect: Rect): ResizeDirection | null {
  for (const handle of handlePositions(rect)) {
    if (Math.abs(point.x - handle.point.x) <= 7 && Math.abs(point.y - handle.point.y) <= 7) {
      return handle.direction
    }
  }
  return null
}

function cursorForDirection(direction: ResizeDirection): string {
  if (direction === 'n' || direction === 's') return 'ns-resize'
  if (direction === 'e' || direction === 'w') return 'ew-resize'
  if (direction === 'nw' || direction === 'se') return 'nwse-resize'
  return 'nesw-resize'
}

function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  annotation: Annotation,
  imageCanvas: HTMLCanvasElement | null,
  ratioX: number,
  ratioY: number,
): void {
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  if (annotation.kind === 'rect' || annotation.kind === 'ellipse') {
    const { rect, color, width } = annotation
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.beginPath()
    if (annotation.kind === 'rect') {
      ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(1, rect.width - 1), Math.max(1, rect.height - 1))
    } else {
      ctx.ellipse(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
        Math.max(0.5, rect.width / 2),
        Math.max(0.5, rect.height / 2),
        0,
        0,
        Math.PI * 2,
      )
      ctx.stroke()
    }
  } else if (annotation.kind === 'arrow') {
    const { from, to, color, width } = annotation
    const angle = Math.atan2(to.y - from.y, to.x - from.x)
    const head = Math.max(10, width * 3.2)
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(to.x, to.y)
    ctx.lineTo(to.x - head * Math.cos(angle - 0.42), to.y - head * Math.sin(angle - 0.42))
    ctx.lineTo(to.x - head * Math.cos(angle + 0.42), to.y - head * Math.sin(angle + 0.42))
    ctx.closePath()
    ctx.fill()
  } else if (annotation.kind === 'pen' || annotation.kind === 'highlighter') {
    if (annotation.points.length < 2) {
      ctx.restore()
      return
    }
    ctx.strokeStyle = annotation.color
    ctx.lineWidth =
      annotation.kind === 'highlighter' ? Math.max(10, annotation.width * 3.8) : annotation.width
    if (annotation.kind === 'highlighter') ctx.globalAlpha = 0.36
    ctx.beginPath()
    ctx.moveTo(annotation.points[0].x, annotation.points[0].y)
    for (let index = 1; index < annotation.points.length; index += 1) {
      ctx.lineTo(annotation.points[index].x, annotation.points[index].y)
    }
    ctx.stroke()
  } else if (annotation.kind === 'mosaic') {
    const { rect } = annotation
    if (!imageCanvas || rect.width < 2 || rect.height < 2) {
      ctx.restore()
      return
    }
    const source = imageCanvas.getContext('2d')
    const sx = Math.max(0, Math.floor(rect.x * ratioX))
    const sy = Math.max(0, Math.floor(rect.y * ratioY))
    const sw = Math.max(1, Math.min(imageCanvas.width - sx, Math.ceil(rect.width * ratioX)))
    const sh = Math.max(1, Math.min(imageCanvas.height - sy, Math.ceil(rect.height * ratioY)))
    if (!source || sw <= 0 || sh <= 0) {
      ctx.restore()
      return
    }
    const data = source.getImageData(sx, sy, sw, sh).data
    for (let y = 0; y < rect.height; y += BLOCK) {
      for (let x = 0; x < rect.width; x += BLOCK) {
        const px = Math.min(sw - 1, Math.floor((x + BLOCK / 2) * ratioX))
        const py = Math.min(sh - 1, Math.floor((y + BLOCK / 2) * ratioY))
        const offset = (py * sw + px) * 4
        ctx.fillStyle = `rgb(${data[offset]}, ${data[offset + 1]}, ${data[offset + 2]})`
        ctx.fillRect(rect.x + x, rect.y + y, Math.min(BLOCK, rect.width - x), Math.min(BLOCK, rect.height - y))
      }
    }
  } else if (annotation.kind === 'text') {
    const { point, text, color, size } = annotation
    const lines = text.split('\n')
    ctx.font = `600 ${size}px "Microsoft YaHei", "Segoe UI", sans-serif`
    ctx.fillStyle = color
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
    ctx.shadowBlur = 3
    lines.forEach((line: string, index: number) => {
      ctx.fillText(line, point.x, point.y + index * (size + 6))
    })
  }

  ctx.restore()
}

function ToolIcon({ tool }: { tool: Tool }): ReactElement {
  if (tool === 'select') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M5 3.5v12.2l3.1-2.8 2 4.6 2.3-1-2-4.5h4.1z" />
      </svg>
    )
  }
  if (tool === 'rect') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="3.2" y="4.4" width="13.6" height="11.2" rx="1" />
      </svg>
    )
  }
  if (tool === 'ellipse') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <ellipse cx="10" cy="10" rx="7" ry="5.6" />
      </svg>
    )
  }
  if (tool === 'arrow') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3.5 15.8 15.5 4.2M9.2 4.2h6.3v6.3" />
      </svg>
    )
  }
  if (tool === 'pen') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M4 16.2c2.5-.6 3.6-3 5.1-5.6 1.3-2.3 2.4-4.3 4.9-5.9M4 16.2l1.1-3.4M13.2 4.7l2.2 1.6" />
      </svg>
    )
  }
  if (tool === 'highlighter') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M4.2 13.6 12.9 4l3.1 2.5-8 8.9-3.8 1.1z" />
        <path d="M3.5 17.2h13" />
      </svg>
    )
  }
  if (tool === 'mosaic') {
    return (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="3.5" y="3.5" width="5" height="5" />
        <rect x="11.5" y="3.5" width="5" height="5" />
        <rect x="3.5" y="11.5" width="5" height="5" />
        <rect x="11.5" y="11.5" width="5" height="5" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4 5h12M10 5v11M7.5 16h5" />
    </svg>
  )
}

export function ScreenshotOverlay(): ReactElement {
  const api = window.personWorkbench.screenshot
  const [payload, setPayload] = useState<ShotOverlayPayload | null>(null)
  // 窗口枚举是截图之后的第二次 IPC；在它回来之前，空白处单击只是“没选到”，
  // 不能静默清空选区，否则用户会以为点击失效。
  const [windowsFrame, setWindowsFrame] = useState<number | null>(null)
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selection, setSelection] = useState<Rect | null>(null)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [redoStack, setRedoStack] = useState<Annotation[]>([])
  const [preview, setPreview] = useState<Annotation | null>(null)
  const [tool, setTool] = useState<Tool>('select')
  const [color, setColor] = useState(COLORS[0])
  const [lineWidth, setLineWidth] = useState(WIDTHS[1])
  const [hoverWindow, setHoverWindow] = useState<ShotWindow | null>(null)
  const [magnifier, setMagnifier] = useState<{
    point: Point
    pixel: Point
    color: string
  } | null>(null)
  const [textDraft, setTextDraft] = useState<{ point: Point; value: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [toolbarSize, setToolbarSize] = useState({ width: 0, height: 0 })

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const imageCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const interactionRef = useRef<Interaction | null>(null)
  const previewRef = useRef<Annotation | null>(null)
  const busyRef = useRef(false)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  // 复制 IPC 返回时，用户可能已经关闭并开了下一次截图；会话号阻止旧请求关新覆盖层。
  const sessionRef = useRef(0)
  // 本次手势按下前的选区。取消手势时要恢复；双击复制也必须以“已有选区”为前提。
  const selectionAtDownRef = useRef<Rect | null>(null)
  // 只有没有发生拖动的单击才参与双击识别。画笔/荧光笔连续两笔虽然起点接近，
  // 但中间移动过，不能把第二笔误判成双击复制。
  const lastClickRef = useRef<ShotClick | null>(null)

  const setPreviewBoth = (value: Annotation | null): void => {
    previewRef.current = value
    setPreview(value)
  }

  const bumpSession = useCallback((): void => {
    sessionRef.current += 1
  }, [])

  const bounds: Rect = {
    x: 0,
    y: 0,
    width: payload?.cssWidth ?? 0,
    height: payload?.cssHeight ?? 0,
  }
  const windowsReady = Boolean(payload && (payload.windows.length > 0 || windowsFrame === payload.frameId))

  useEffect(() => {
    let alive = true
    let latestFrameId = 0
    let pendingWindows: { frameId: number; windows: ShotWindow[] } | null = null
    const applyPayload = (data: ShotOverlayPayload): void => {
      if (!alive || data.frameId <= latestFrameId) return
      latestFrameId = data.frameId
      setPayload(pendingWindows?.frameId === data.frameId ? { ...data, windows: pendingWindows.windows } : data)
      pendingWindows = null
      setError(null)
    }
    const load = async (): Promise<void> => {
      try {
        const data = await api.getOverlay()
        // 预热窗口打开时还没有截图。
        if (data && initialSession === sessionRef.current) applyPayload(data)
      } catch (caught) {
        if (alive) setError(errorText(caught))
      }
    }
    const initialSession = sessionRef.current
    const offUpdated = api.onUpdated(applyPayload)
    const offWindows = api.onWindows((frameId, windows) => {
      if (frameId < latestFrameId) return
      if (frameId > latestFrameId) pendingWindows = { frameId, windows }
      setWindowsFrame(frameId)
      setError(null)
      setPayload((current) => current?.frameId === frameId ? { ...current, windows } : current)
    })
    const offReset = api.onReset(() => {
      if (!alive) return
      pendingWindows = null
      imageCanvasRef.current = null
      setImageSize(null)
      setPayload(null)
      setWindowsFrame(null)
      setSelection(null)
      setAnnotations([])
      setRedoStack([])
      previewRef.current = null
      setPreview(null)
      setTool('select')
      setTextDraft(null)
      setHoverWindow(null)
      setMagnifier(null)
      setError(null)
      bumpSession()
      setBusy(false)
      busyRef.current = false
      selectionAtDownRef.current = null
      lastClickRef.current = null
    })
    void load()

    return () => {
      alive = false
      offUpdated()
      offWindows()
      offReset()
    }
  }, [api, bumpSession])

  const frameId = payload?.frameId
  useEffect(() => {
    const image = imageRef.current
    if (frameId === undefined || !image) return
    let canceled = false
    let first = 0
    let second = 0
    void image.decode().then(() => {
      if (canceled) return
      const offscreen = document.createElement('canvas')
      offscreen.width = image.naturalWidth
      offscreen.height = image.naturalHeight
      offscreen.getContext('2d')?.drawImage(image, 0, 0)
      imageCanvasRef.current = offscreen
      setImageSize({ width: offscreen.width, height: offscreen.height })
      // 给 Chromium 一次绘制机会，再确认本次截图可以显示。
      first = window.requestAnimationFrame(() => {
        second = window.requestAnimationFrame(() => {
          void api.show(frameId).catch(() => undefined)
        })
      })
    }).catch((caught: unknown) => {
      if (!canceled) setError(errorText(caught))
    })
    return () => {
      canceled = true
      window.cancelAnimationFrame(first)
      window.cancelAnimationFrame(second)
    }
  }, [api, frameId])

  // 工具条宽度随内容变化，先量一次再定位；选区移动/缩放后重新量。
  useLayoutEffect(() => {
    const node = toolbarRef.current
    if (!node) return
    const width = node.offsetWidth
    const height = node.offsetHeight
    setToolbarSize((current) =>
      current.width === width && current.height === height ? current : { width, height },
    )
  }, [selection, payload])

  const windowAt = useCallback(
    (point: Point): ShotWindow | null => {
      if (!payload) return null
      return payload.windows.find((item) => pointInRect(point, item.rect)) ?? null
    },
    [payload],
  )

  const sampleColor = useCallback((point: Point): { pixel: Point; color: string } | null => {
    const frame = payload
    const image = imageCanvasRef.current
    if (!frame || !image || image.width === 0) return null
    const ratioX = image.width / frame.cssWidth
    const ratioY = image.height / frame.cssHeight
    const px = clamp(Math.floor(point.x * ratioX), 0, image.width - 1)
    const py = clamp(Math.floor(point.y * ratioY), 0, image.height - 1)
    const pixel = image.getContext('2d')?.getImageData(px, py, 1, 1).data
    if (!pixel) return null
    const hex = `#${[pixel[0], pixel[1], pixel[2]]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('')}`
    return { pixel: { x: px, y: py }, color: hex }
  }, [payload])

  const redraw = useCallback((): void => {
    const frame = payload
    const canvas = canvasRef.current
    if (!frame || !canvas) return
    const dpr = window.devicePixelRatio || 1
    const width = Math.max(1, Math.round(frame.cssWidth * dpr))
    const height = Math.max(1, Math.round(frame.cssHeight * dpr))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, frame.cssWidth, frame.cssHeight)
    ctx.fillStyle = selection ? 'rgba(8, 12, 10, 0.5)' : 'rgba(8, 12, 10, 0.38)'
    ctx.fillRect(0, 0, frame.cssWidth, frame.cssHeight)

    if (selection) {
      ctx.save()
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillRect(selection.x, selection.y, selection.width, selection.height)
      ctx.restore()
    } else if (hoverWindow) {
      ctx.save()
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillRect(
        hoverWindow.rect.x,
        hoverWindow.rect.y,
        hoverWindow.rect.width,
        hoverWindow.rect.height,
      )
      ctx.restore()
      const rect = hoverWindow.rect
      ctx.save()
      ctx.strokeStyle = '#2f9e63'
      ctx.lineWidth = 2
      ctx.setLineDash([6, 4])
      ctx.strokeRect(rect.x + 1, rect.y + 1, Math.max(1, rect.width - 2), Math.max(1, rect.height - 2))
      ctx.setLineDash([])
      const label = hoverWindow.title.length > 60 ? `${hoverWindow.title.slice(0, 60)}…` : hoverWindow.title
      ctx.font = '12px "Microsoft YaHei", "Segoe UI", sans-serif'
      const labelWidth = Math.min(rect.width - 16, ctx.measureText(label).width + 16)
      ctx.fillStyle = 'rgba(24, 32, 28, 0.9)'
      ctx.fillRect(rect.x, Math.max(0, rect.y - 24), labelWidth, 20)
      ctx.fillStyle = '#eaf4ef'
      ctx.fillText(label, rect.x + 8, Math.max(14, rect.y - 10))
      ctx.restore()
    }

    if (selection) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(selection.x, selection.y, selection.width, selection.height)
      ctx.clip()
      const image = imageCanvasRef.current
      const ratioX = image && frame.cssWidth > 0 ? image.width / frame.cssWidth : 1
      const ratioY = image && frame.cssHeight > 0 ? image.height / frame.cssHeight : 1
      for (const annotation of annotations) drawAnnotation(ctx, annotation, image, ratioX, ratioY)
      if (preview) drawAnnotation(ctx, preview, image, ratioX, ratioY)
      ctx.restore()

      ctx.save()
      ctx.strokeStyle = '#2f9e63'
      ctx.lineWidth = 1
      ctx.strokeRect(selection.x + 0.5, selection.y + 0.5, Math.max(1, selection.width - 1), Math.max(1, selection.height - 1))
      if (annotations.length === 0) {
        for (const handle of handlePositions(selection)) {
          ctx.fillStyle = '#ffffff'
          ctx.strokeStyle = '#2f9e63'
          ctx.lineWidth = 1
          ctx.fillRect(handle.point.x - 4, handle.point.y - 4, 8, 8)
          ctx.strokeRect(handle.point.x - 4.5, handle.point.y - 4.5, 9, 9)
        }
      }
      ctx.restore()
    }
  }, [annotations, hoverWindow, payload, preview, selection])

  useEffect(() => {
    redraw()
  }, [redraw])

  const buildExport = useCallback((rect: Rect | null = selection): string | null => {
    const frame = payload
    const image = imageCanvasRef.current
    if (!frame || !image || !rect || rect.width < 1 || rect.height < 1) return null
    const crop = cropPixels(rect, image.width, image.height, frame.cssWidth, frame.cssHeight)
    const canvas = document.createElement('canvas')
    canvas.width = crop.sw
    canvas.height = crop.sh
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(image, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.sw, crop.sh)
    const scaleX = crop.sw / rect.width
    const scaleY = crop.sh / rect.height
    const ratioX = image.width / frame.cssWidth
    const ratioY = image.height / frame.cssHeight
    ctx.save()
    ctx.scale(scaleX, scaleY)
    ctx.translate(-rect.x, -rect.y)
    for (const annotation of annotations) drawAnnotation(ctx, annotation, image, ratioX, ratioY)
    ctx.restore()
    return canvas.toDataURL('image/png')
  }, [annotations, payload, selection])

  const copy = useCallback(async (announce = false, rect: Rect | null = selection): Promise<void> => {
    if (busyRef.current) return
    const data = buildExport(rect)
    if (!data) {
      setError('请先选择截图区域')
      return
    }
    const session = sessionRef.current
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.copy(data)
      // 复制期间用户可能已经 Esc 关闭并开始下一次截图；旧请求不能再动新覆盖层。
      if (session !== sessionRef.current) return
      if (result.ok) {
        // 先关截图，再让主进程弹独立提示；微信也是这个顺序，不在覆盖层里停留。
        await api.close()
        if (announce) await api.notifyCopied()
        return
      }
      setError(result.error ?? '复制失败')
    } catch (caught) {
      if (session === sessionRef.current) setError(errorText(caught))
    } finally {
      // 关闭截图会触发 reset，session 已变化；此时 busy 由 reset 统一清。
      if (session === sessionRef.current) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }, [api, buildExport, selection])

  const save = useCallback(async (): Promise<void> => {
    if (busyRef.current) return
    const data = buildExport()
    if (!data) {
      setError('请先选择截图区域')
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.save(data)
      if (result.ok) {
        await api.close()
        return
      }
      if (!result.canceled) setError(result.error ?? '保存失败')
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [api, buildExport])

  const close = useCallback((): void => {
    bumpSession()
    selectionAtDownRef.current = null
    lastClickRef.current = null
    void api.close().catch(() => undefined)
  }, [api, bumpSession])

  const undo = useCallback((): void => {
    if (annotations.length === 0) return
    const last = annotations[annotations.length - 1]
    setAnnotations(annotations.slice(0, -1))
    setRedoStack([...redoStack, last])
  }, [annotations, redoStack])

  const redo = useCallback((): void => {
    if (redoStack.length === 0) return
    const last = redoStack[redoStack.length - 1]
    setRedoStack(redoStack.slice(0, -1))
    setAnnotations([...annotations, last])
  }, [annotations, redoStack])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (textDraft) return
      const target = event.target as HTMLElement | null
      if (target?.closest('textarea, input')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        return
      }
      if (event.key === 'Enter' && selection) {
        event.preventDefault()
        void copy()
        return
      }
      const mod = event.ctrlKey || event.metaKey
      if (!mod) return
      if (event.key.toLowerCase() === 'c' && selection) {
        event.preventDefault()
        void copy()
      } else if (event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save()
      } else if (event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close, copy, redo, save, selection, textDraft, undo])

  const buildPreview = (automation: Extract<Interaction, { mode: 'draw' }>, point: Point, limit: Rect): Annotation | null => {
    const end = clampPoint(point, limit)
    if (automation.kind === 'rect' || automation.kind === 'ellipse' || automation.kind === 'mosaic') {
      const rect = clampRect(rectFromPoints(automation.start, end, limit), limit)
      if (rect.width < 2 || rect.height < 2) return null
      if (automation.kind === 'mosaic') return { kind: 'mosaic', rect }
      return { kind: automation.kind, rect, color: automation.color, width: automation.width }
    }
    if (automation.kind === 'arrow') {
      if (pointDistance(automation.start, end) < 3) return null
      return { kind: 'arrow', from: automation.start, to: end, color: automation.color, width: automation.width }
    }
    automation.points.push(end)
    if (automation.points.length < 2) return null
    return {
      kind: automation.kind,
      points: [...automation.points],
      color: automation.color,
      width: automation.width,
    }
  }

  // canvas 用 100% 铺满窗口，截图帧的 cssWidth/Height 可能大于窗口（高 DPI 屏），
  // 指针坐标必须先按显示比例换算回截图像素坐标，否则选区会随 y 越大越往上偏。
  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const width = payload?.cssWidth ?? 0
    const height = payload?.cssHeight ?? 0
    const rect = event.currentTarget.getBoundingClientRect()
    const scaleX = rect.width > 0 && width > 0 ? rect.width / width : 1
    const scaleY = rect.height > 0 && height > 0 ? rect.height / height : 1
    return {
      x: clamp((event.clientX - rect.left) / scaleX, 0, width),
      y: clamp((event.clientY - rect.top) / scaleY, 0, height),
    }
  }

  const updateHover = (point: Point): void => {
    if (!payload || selection) return
    setHoverWindow(windowAt(point))
    const sample = sampleColor(point)
    if (sample) setMagnifier({ point, ...sample })
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    // 只处理左键。右键用于取消截图，不能让它顺便开始一个选区。
    if (event.button !== 0) return
    if (!payload || busy || textDraft) return
    const point = pointFromEvent(event)
    selectionAtDownRef.current = selection
    event.preventDefault()
    const limit = selection ?? bounds

    if (!selection && !windowsReady) {
      setError('窗口列表还在加载，请稍等一下再选')
      return
    }

    if (selection) {
      if (annotations.length === 0) {
        const direction = hitHandle(point, selection)
        if (direction) {
          interactionRef.current = { mode: 'resize', start: point, original: selection, direction }
          event.currentTarget.setPointerCapture(event.pointerId)
          setMagnifier(null)
          return
        }
      }
      if (tool === 'text') {
        if (pointInRect(point, selection)) {
          const width = Math.min(240, selection.width - 8)
          setTextDraft({
            point: {
              x: clamp(point.x, selection.x + 2, selection.x + selection.width - width - 2),
              y: clamp(point.y, selection.y + 4, selection.y + selection.height - 24),
            },
            value: '',
          })
        }
        setMagnifier(null)
        return
      }
      if (tool !== 'select' && pointInRect(point, selection)) {
        const kind = tool
        const points = kind === 'pen' || kind === 'highlighter' ? [point] : []
        const drawing: Extract<Interaction, { mode: 'draw' }> = {
          mode: 'draw',
          start: point,
          kind,
          points,
          color,
          width: lineWidth,
        }
        interactionRef.current = drawing
        event.currentTarget.setPointerCapture(event.pointerId)
        setPreviewBoth(buildPreview(drawing, point, limit))
        setHoverWindow(null)
        setMagnifier(null)
        return
      }
      if (annotations.length === 0 && tool === 'select' && pointInRect(point, selection)) {
        interactionRef.current = { mode: 'move', start: point, original: selection }
        event.currentTarget.setPointerCapture(event.pointerId)
        setMagnifier(null)
        return
      }
      if (annotations.length === 0 && !pointInRect(point, selection)) {
        setSelection(null)
        setTool('select')
        interactionRef.current = { mode: 'select', start: point, moved: false }
        event.currentTarget.setPointerCapture(event.pointerId)
        setHoverWindow(null)
        setMagnifier(null)
      }
      return
    }

    interactionRef.current = { mode: 'select', start: point, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
    setPreviewBoth(null)
    setHoverWindow(null)
    setMagnifier(null)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (!payload) return
    const point = pointFromEvent(event)
    const automation = interactionRef.current
    if (!automation) {
      updateHover(point)
      const canvas = event.currentTarget
      let cursor = 'crosshair'
      if (selection) {
        if (annotations.length === 0) {
          const direction = hitHandle(point, selection)
          if (direction) cursor = cursorForDirection(direction)
          else if (tool === 'select' && pointInRect(point, selection)) cursor = 'move'
        } else if (tool === 'select' && pointInRect(point, selection)) {
          cursor = 'default'
        }
      }
      canvas.style.cursor = cursor
      return
    }

    if (automation.mode === 'select') {
      if (pointDistance(automation.start, point) > 2) automation.moved = true
      setSelection(rectFromPoints(automation.start, point, bounds))
      setMagnifier(null)
      return
    }
    if (automation.mode === 'move') {
      setSelection(
        moveRect(automation.original, point.x - automation.start.x, point.y - automation.start.y, bounds),
      )
      return
    }
    if (automation.mode === 'resize') {
      setSelection(
        resizeRect(
          automation.original,
          automation.direction,
          point.x - automation.start.x,
          point.y - automation.start.y,
          bounds,
        ),
      )
      return
    }
    if (automation.mode === 'draw' && selection) {
      setPreviewBoth(buildPreview(automation, point, selection))
    }
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const automation = interactionRef.current
    interactionRef.current = null
    if (!automation) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const point = pointFromEvent(event)
    const now = performance.now()
    const previousSelection = selectionAtDownRef.current
    // 双击复制只认“没有拖动的单击”。标注笔画、拖动选区、拖动控制点都不能算，
    // 否则画笔/荧光笔连续两笔会被当成双击，把截图提前复制走。
    const clicked =
      event.button === 0 &&
      !busyRef.current &&
      !textDraft &&
      (automation.mode === 'select'
        ? !automation.moved
        : automation.mode === 'draw'
          ? isClickGesture(automation.start, point) &&
            !automation.points.some((item) => pointDistance(item, automation.start) > 2)
          : isClickGesture(automation.start, point))

    const previousClick = lastClickRef.current
    if (clicked && previousClick?.selection && isRepeatedClick(previousClick, point, now)) {
      lastClickRef.current = null
      selectionAtDownRef.current = null
      void copy(true, previousClick.selection)
      return
    }

    // 记录“这次单击按下前”的选区：第一下可能已经清掉旧选区，第二下要靠它判断
    // 双击是否发生在原来有选区的场景里。拖动/笔画清空记录，避免误触。
    lastClickRef.current = clicked
      ? { at: now, x: point.x, y: point.y, selection: previousSelection }
      : null
    selectionAtDownRef.current = null

    if (automation.mode === 'select') {
      if (!automation.moved) {
        const target = windowAt(point)
        setSelection(target?.rect ?? null)
        setTool('select')
      } else {
        setSelection((current) =>
          current && current.width >= 3 && current.height >= 3 ? current : null,
        )
      }
      return
    }
    if (automation.mode === 'draw') {
      const final = previewRef.current
      if (final) {
        setAnnotations((current) => [...current, final])
        setRedoStack([])
      }
      setPreviewBoth(null)
    }
  }

  // 指针被系统取消（切窗、触控被接管）时只回滚，不提交半截标注，也不触发复制。
  const onPointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const restore = selectionAtDownRef.current
    interactionRef.current = null
    selectionAtDownRef.current = null
    lastClickRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setPreviewBoth(null)
    setSelection(restore)
    setHoverWindow(null)
    setMagnifier(null)
  }

  const commitText = (): void => {
    if (!textDraft || !selection) {
      setTextDraft(null)
      return
    }
    const value = textDraft.value.trimEnd()
    if (value.trim()) {
      setAnnotations((current) => [
        ...current,
        {
          kind: 'text',
          point: textDraft.point,
          text: value,
          color,
          size: 16 + lineWidth * 2,
        },
      ])
      setRedoStack([])
    }
    setTextDraft(null)
  }

  const reselect = (): void => {
    setSelection(null)
    setAnnotations([])
    setRedoStack([])
    setPreviewBoth(null)
    setTool('select')
    setHoverWindow(null)
    setError(null)
  }

  const onTextKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      setTextDraft(null)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      commitText()
    }
  }

  if (!payload) {
    return (
      <div className="shot-root shot-loading">
        <button type="button" className="shot-close" onClick={close} title="退出截图">
          ×
        </button>
        {error ? (
          <div className="shot-error-card">
            <strong>截图失败</strong>
            <span>{error}</span>
            <button type="button" onClick={close}>
              关闭
            </button>
          </div>
        ) : (
          <div className="shot-loading-card">
            <i />
            <span>正在准备截图…</span>
          </div>
        )}
      </div>
    )
  }

  const toolbarSizeForLayout =
    toolbarSize.width > 0
      ? toolbarSize
      : { width: Math.min(720, Math.max(1, payload.cssWidth - 16)), height: 46 }
  // 选区是截图像素坐标，工具条/尺寸角标是窗口坐标，这里统一换算到窗口坐标定位，
  // 否则在高 DPI 屏（截图比窗口大）工具条会跑到可视区外。
  const canvasRect = canvasRef.current?.getBoundingClientRect()
  const frameScaleX = canvasRect && canvasRect.width > 0 && payload.cssWidth > 0 ? canvasRect.width / payload.cssWidth : 1
  const frameScaleY = canvasRect && canvasRect.height > 0 && payload.cssHeight > 0 ? canvasRect.height / payload.cssHeight : 1
  const viewOriginX = canvasRect?.left ?? 0
  const viewOriginY = canvasRect?.top ?? 0
  const viewWidth = canvasRect?.width ?? payload.cssWidth
  const viewHeight = canvasRect?.height ?? payload.cssHeight
  const viewBounds: Rect = { x: viewOriginX, y: viewOriginY, width: viewWidth, height: viewHeight }
  const viewSelection: Rect | null = selection
    ? {
        x: viewOriginX + selection.x * frameScaleX,
        y: viewOriginY + selection.y * frameScaleY,
        width: selection.width * frameScaleX,
        height: selection.height * frameScaleY,
      }
    : null
  const toolbarPosition = viewSelection ? placeToolbar(viewSelection, toolbarSizeForLayout, viewBounds) : null
  const toolbarStyle: CSSProperties | undefined = toolbarPosition
    ? { left: toolbarPosition.x, top: toolbarPosition.y }
    : undefined
  // 工具条翻到选区上方时会压住默认的尺寸角标；这时把角标移进选区左上角。
  const toolbarAboveSelection = !!(
    viewSelection &&
    toolbarPosition &&
    toolbarPosition.y + toolbarSizeForLayout.height <= viewSelection.y
  )
  const dimensionStyle: CSSProperties | undefined = viewSelection
    ? {
        left: clamp(viewSelection.x, viewOriginX + 8, Math.max(viewOriginX + 8, viewOriginX + viewWidth - 110)),
        top: toolbarAboveSelection
          ? viewSelection.y + 8
          : viewSelection.y > 32
            ? viewSelection.y - 27
            : viewSelection.y + 8,
      }
    : undefined

  return (
    <div
      className="shot-root"
      onContextMenu={(event) => {
        event.preventDefault()
        // 右键随时取消截图；复制/保存进行中先不打断，避免关掉正在写入的覆盖层。
        if (!busyRef.current) close()
      }}
    >
      <img ref={imageRef} className="shot-image" src={payload.image} alt="" draggable={false} />
      <canvas
        ref={canvasRef}
        className="shot-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={() => {
          if (!interactionRef.current) {
            setHoverWindow(null)
            setMagnifier(null)
          }
        }}
      />

      <div className="shot-hud">
        <strong>{payload.label}</strong>
        {imageSize ? <span>{imageSize.width} × {imageSize.height}</span> : null}
      </div>
      {!selection && !windowsReady ? (
        <div className="shot-window-status">正在识别窗口，请稍候…</div>
      ) : null}
      <button type="button" className="shot-close" onClick={close} title="退出截图（Esc）">
        ×
      </button>

      {selection ? (
        <>
          <div className="shot-size" style={dimensionStyle}>
            {Math.round(selection.width)} × {Math.round(selection.height)}
          </div>
          <div
            ref={toolbarRef}
            className="shot-toolbar"
            style={toolbarStyle}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="shot-tools">
              {(['select', 'rect', 'ellipse', 'arrow', 'pen', 'highlighter', 'mosaic', 'text'] as Tool[]).map(
                (item) => (
                  <button
                    type="button"
                    key={item}
                    className={tool === item ? 'is-active' : ''}
                    onClick={() => setTool(item)}
                    title={
                      item === 'select'
                        ? '选择/移动选区'
                        : item === 'rect'
                          ? '矩形'
                          : item === 'ellipse'
                            ? '椭圆'
                            : item === 'arrow'
                              ? '箭头'
                              : item === 'pen'
                                ? '画笔'
                                : item === 'highlighter'
                                  ? '荧光笔'
                                  : item === 'mosaic'
                                    ? '马赛克'
                                    : '文字'
                    }
                  >
                    <ToolIcon tool={item} />
                  </button>
                ),
              )}
            </div>
            <span className="shot-divider" />
            <div className="shot-colors">
              {COLORS.map((item) => (
                <button
                  type="button"
                  key={item}
                  className={color === item ? 'is-active' : ''}
                  style={{ background: item }}
                  onClick={() => setColor(item)}
                  title={item}
                />
              ))}
            </div>
            <span className="shot-divider" />
            <div className="shot-widths">
              {WIDTHS.map((item) => (
                <button
                  type="button"
                  key={item}
                  className={lineWidth === item ? 'is-active' : ''}
                  onClick={() => setLineWidth(item)}
                  title={`线宽 ${item}`}
                >
                  <i style={{ width: item + 3, height: item + 3 }} />
                </button>
              ))}
            </div>
            <span className="shot-divider" />
            <button type="button" onClick={undo} disabled={annotations.length === 0} title="撤销（Ctrl+Z）">
              <span className="shot-arrow">↶</span>
            </button>
            <button type="button" onClick={redo} disabled={redoStack.length === 0} title="重做（Ctrl+Shift+Z）">
              <span className="shot-arrow">↷</span>
            </button>
            <span className="shot-divider" />
            <button type="button" className="shot-text-button" onClick={reselect}>
              重选
            </button>
            <button type="button" className="shot-text-button" onClick={close}>
              取消
            </button>
            <button type="button" className="shot-text-button shot-primary" onClick={() => void copy()} disabled={busy}>
              复制
            </button>
            <button type="button" className="shot-text-button" onClick={() => void save()} disabled={busy}>
              保存
            </button>
          </div>
        </>
      ) : null}

      {magnifier && !selection ? (
        <div
          className="shot-magnifier"
          style={{
            left:
              magnifier.point.x + 188 > payload.cssWidth
                ? Math.max(8, magnifier.point.x - 188)
                : magnifier.point.x + 18,
            top:
              magnifier.point.y + 152 > payload.cssHeight
                ? Math.max(8, magnifier.point.y - 152)
                : magnifier.point.y + 18,
          }}
        >
          <div
            className="shot-magnifier-view"
            style={{
              backgroundImage: `url(${payload.image})`,
              backgroundSize: `${payload.cssWidth * 4}px ${payload.cssHeight * 4}px`,
              backgroundPosition: `${-(magnifier.point.x * 4 - 76)}px ${-(magnifier.point.y * 4 - 44)}px`,
            }}
          />
          <div className="shot-magnifier-meta">
            <span>{magnifier.pixel.x}, {magnifier.pixel.y}</span>
            <i style={{ background: magnifier.color }} />
            <span>{magnifier.color}</span>
          </div>
        </div>
      ) : null}

      {textDraft ? (
        <textarea
          className="shot-text-input"
          autoFocus
          value={textDraft.value}
          onChange={(event) => setTextDraft({ ...textDraft, value: event.target.value })}
          onKeyDown={onTextKeyDown}
          onBlur={commitText}
          style={{
            left: textDraft.point.x,
            top: textDraft.point.y,
            color,
            borderColor: color,
          }}
          spellCheck={false}
        />
      ) : null}

      {error && payload ? <div className="shot-error">{error}</div> : null}
    </div>
  )
}
