import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  WORKFLOW_MAX_SCALE,
  WORKFLOW_MIN_SCALE,
  clearWorkflowPositions,
  clampWorkflowScale,
  defaultWorkflowPositions,
  fitWorkflowViewport,
  loadWorkflowPositions,
  moveWorkflowNode,
  saveWorkflowPositions,
  type WorkflowNodeKey,
  type WorkflowPositions,
  type WorkflowViewport,
} from './workflow-layout'

interface NodeDragState {
  key: WorkflowNodeKey
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
  moved: boolean
}

interface PanState {
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
}

interface CanvasSize {
  width: number
  height: number
}

function capturePointer(element: Element, pointerId: number): void {
  try {
    (element as HTMLElement).setPointerCapture(pointerId)
  } catch {
    // 某些合成事件环境没有活动指针；真实鼠标/触控事件下浏览器会正常捕获。
  }
}

function releasePointer(element: Element, pointerId: number): void {
  try {
    const target = element as HTMLElement
    if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId)
  } catch {
    // 同上。
  }
}

export function useWorkflowCanvas(root: string, onSelect: (key: WorkflowNodeKey) => void) {
  const canvasRef = useRef<HTMLElement>(null)
  const [positions, setPositions] = useState<WorkflowPositions>(() => loadWorkflowPositions(root))
  const positionsRef = useRef(positions)
  positionsRef.current = positions
  const [viewport, setViewport] = useState<WorkflowViewport>({ x: 0, y: 0, scale: 1 })
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport
  const [canvasSize, setCanvasSize] = useState<CanvasSize>({ width: 0, height: 0 })
  const [draggingKey, setDraggingKey] = useState<WorkflowNodeKey | null>(null)
  const [panning, setPanning] = useState(false)
  const dragRef = useRef<NodeDragState | null>(null)
  const panRef = useRef<PanState | null>(null)
  const suppressClickRef = useRef(false)
  const userInteractedRef = useRef(false)

  const fitView = useCallback((nextPositions?: WorkflowPositions): void => {
    const element = canvasRef.current
    if (!element) return
    const next = nextPositions ?? positionsRef.current
    const width = element.clientWidth
    const height = element.clientHeight
    if (!width || !height) return
    setViewport(fitWorkflowViewport(width, height, next))
  }, [])

  const loadLayout = useCallback((): void => {
    const next = loadWorkflowPositions(root)
    positionsRef.current = next
    setPositions(next)
    userInteractedRef.current = false
    requestAnimationFrame(() => fitView(next))
  }, [fitView, root])

  useEffect(() => {
    loadLayout()
  }, [loadLayout])

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const measure = (): void => {
      const width = element.clientWidth
      const height = element.clientHeight
      if (!width || !height) return
      setCanvasSize({ width, height })
      if (!userInteractedRef.current) fitView()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [fitView])

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number): void => {
    const element = canvasRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const px = (clientX ?? rect.left + rect.width / 2) - rect.left
    const py = (clientY ?? rect.top + rect.height / 2) - rect.top
    userInteractedRef.current = true
    setViewport((current) => {
      const nextScale = clampWorkflowScale(current.scale * factor)
      if (nextScale === current.scale) return current
      const ratio = nextScale / current.scale
      return {
        x: px - (px - current.x) * ratio,
        y: py - (py - current.y) * ratio,
        scale: nextScale,
      }
    })
  }, [])

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      if (!event.deltaY) return
      zoomAt(Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  const resetLayout = (): void => {
    const next = defaultWorkflowPositions()
    positionsRef.current = next
    setPositions(next)
    clearWorkflowPositions(root)
    userInteractedRef.current = false
    requestAnimationFrame(() => fitView(next))
  }

  const onNodePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, key: WorkflowNodeKey): void => {
    if (event.button !== 0) return
    event.stopPropagation()
    capturePointer(event.currentTarget, event.pointerId)
    const origin = positionsRef.current[key]
    dragRef.current = {
      key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      moved: false,
    }
    setDraggingKey(key)
    userInteractedRef.current = true
    onSelect(key)
  }

  const onNodePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) < 3) return
    drag.moved = true
    suppressClickRef.current = true
    const scale = viewportRef.current.scale
    const next = moveWorkflowNode(positionsRef.current, drag.key, drag.originX + dx / scale, drag.originY + dy / scale)
    positionsRef.current = next
    setPositions(next)
  }

  const endNodeDrag = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    releasePointer(event.currentTarget, event.pointerId)
    dragRef.current = null
    setDraggingKey(null)
    if (drag.moved) {
      saveWorkflowPositions(root, positionsRef.current)
      setTimeout(() => { suppressClickRef.current = false }, 0)
    }
  }

  const onNodeClick = (key: WorkflowNodeKey): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    onSelect(key)
  }

  const onNodeKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, key: WorkflowNodeKey): void => {
    const delta: Record<string, [number, number]> = {
      ArrowUp: [0, -(event.shiftKey ? 24 : 8)],
      ArrowDown: [0, event.shiftKey ? 24 : 8],
      ArrowLeft: [-(event.shiftKey ? 24 : 8), 0],
      ArrowRight: [event.shiftKey ? 24 : 8, 0],
    }
    const move = delta[event.key]
    if (!move) return
    event.preventDefault()
    const origin = positionsRef.current[key]
    const next = moveWorkflowNode(positionsRef.current, key, origin.x + move[0], origin.y + move[1])
    positionsRef.current = next
    setPositions(next)
    saveWorkflowPositions(root, next)
    userInteractedRef.current = true
    onSelect(key)
  }

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0 && event.button !== 1) return
    if ((event.target as Element).closest('[data-wf-interactive]')) return
    event.preventDefault()
    capturePointer(event.currentTarget, event.pointerId)
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: viewportRef.current.x,
      originY: viewportRef.current.y,
    }
    userInteractedRef.current = true
    setPanning(true)
  }

  const onCanvasPointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    setViewport((current) => ({
      ...current,
      x: pan.originX + event.clientX - pan.startX,
      y: pan.originY + event.clientY - pan.startY,
    }))
  }

  const endPan = (event: ReactPointerEvent<HTMLElement>): void => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    releasePointer(event.currentTarget, event.pointerId)
    panRef.current = null
    setPanning(false)
  }

  const onMinimapSeek = (worldX: number, worldY: number): void => {
    const element = canvasRef.current
    if (!element) return
    userInteractedRef.current = true
    setViewport((current) => ({
      ...current,
      x: element.clientWidth / 2 - worldX * current.scale,
      y: element.clientHeight / 2 - worldY * current.scale,
    }))
  }

  return {
    canvasRef, positions, viewport, canvasSize, draggingKey, panning,
    canZoomIn: viewport.scale < WORKFLOW_MAX_SCALE - 0.001,
    canZoomOut: viewport.scale > WORKFLOW_MIN_SCALE + 0.001,
    fitView, zoomAt, resetLayout, onMinimapSeek,
    onNodeClick, onNodePointerDown, onNodePointerMove, endNodeDrag, onNodeKeyDown,
    onCanvasPointerDown, onCanvasPointerMove, endPan,
  }
}
