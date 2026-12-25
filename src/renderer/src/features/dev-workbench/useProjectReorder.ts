import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { pathKey } from './project-path'
import { applyProjectOrder, moveProjectOrder } from './project-order'
import { readProjectOrder, saveProjectOrder } from './project-order-storage'

const LONG_PRESS_MS = 150
const MOVE_CANCEL_PX = 10
const INTERACTIVE_SELECTOR = 'button, a, input, textarea, select, [role="button"], [data-project-no-drag]'

interface DragState {
  pointerId: number
  startX: number
  startY: number
  sourcePath: string
  active: boolean
  timer: number | null
  element: HTMLElement
  ghost: HTMLElement | null
}

export interface ProjectReorderState<T extends { path: string }> {
  orderedItems: T[]
  draggingPath: string | null
  gridRef: MutableRefObject<HTMLDivElement | null>
  onCardPointerDown: (event: ReactPointerEvent<HTMLElement>, path: string) => void
  onCardClickCapture: (event: ReactMouseEvent<HTMLElement>) => void
  onCardContextMenu: (event: ReactMouseEvent<HTMLElement>) => void
  moveProjectByKeyboard: (path: string, delta: number) => void
}

/**
 * 项目卡片排序：长按 150ms 后提起卡片（跟随指针的浮层 + 原位虚线占位），
 * 按指针最近的卡片实时重排并立即写入 localStorage。
 * 拖动期间用 window 级 pointermove 监听兜底（不依赖 pointer capture 一定成功）；
 * 松手后吞掉紧随其后的 click，避免拖完一下打开项目。
 */
export function useProjectReorder<T extends { path: string }>(
  root: string | null,
  items: readonly T[],
  knownPaths: readonly string[],
): ProjectReorderState<T> {
  const [order, setOrder] = useState<string[]>(() => readProjectOrder(root))
  const [draggingPath, setDraggingPath] = useState<string | null>(null)
  const orderRef = useRef(order)
  orderRef.current = order
  const rootRef = useRef(root)
  rootRef.current = root
  const knownPathsRef = useRef(knownPaths)
  knownPathsRef.current = knownPaths
  const orderedItems = useMemo(() => applyProjectOrder(items, order), [items, order])
  const orderedPathsRef = useRef<string[]>([])
  orderedPathsRef.current = orderedItems.map((item) => item.path)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const suppressClickRef = useRef(false)

  useEffect(() => {
    setOrder(readProjectOrder(root))
  }, [root])

  const moveProject = useCallback((sourcePath: string, targetIndex: number): void => {
    const visiblePaths = orderedPathsRef.current
    if (visiblePaths.length < 2) return
    const next = moveProjectOrder(orderRef.current, visiblePaths, sourcePath, targetIndex, knownPathsRef.current)
    if (!next) return
    orderRef.current = next
    setOrder(next)
    saveProjectOrder(rootRef.current, next)
  }, [])

  useEffect(() => {
    const finishDrag = (pointerId?: number): void => {
      const drag = dragRef.current
      if (!drag) return
      if (pointerId !== undefined && drag.pointerId !== pointerId) return
      if (drag.timer !== null) window.clearTimeout(drag.timer)
      dragRef.current = null
      drag.ghost?.remove()
      drag.ghost = null
      document.body.classList.remove('is-reordering-projects')
      if (!drag.active) return
      try {
        if (drag.element.hasPointerCapture(drag.pointerId)) drag.element.releasePointerCapture(drag.pointerId)
      } catch {
        // 合成事件或浏览器不支持时忽略。
      }
      setDraggingPath(null)
      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }

    const onPointerMove = (event: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > MOVE_CANCEL_PX) {
          if (drag.timer !== null) window.clearTimeout(drag.timer)
          dragRef.current = null
        }
        return
      }
      event.preventDefault()
      if (drag.ghost) {
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        drag.ghost.style.transform = `translate(${dx}px, ${dy}px) scale(1.04) rotate(1.2deg)`
      }
      const grid = gridRef.current
      if (!grid) return
      const cards = Array.from(grid.querySelectorAll<HTMLElement>('[data-project-path]'))
      if (cards.length < 2) return
      let bestIndex = -1
      let bestDistance = Number.POSITIVE_INFINITY
      cards.forEach((element, index) => {
        const rect = element.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const dx = event.clientX - (rect.left + rect.width / 2)
        const dy = event.clientY - (rect.top + rect.height / 2)
        const distance = dx * dx + dy * dy
        if (distance < bestDistance) {
          bestDistance = distance
          bestIndex = index
        }
      })
      if (bestIndex >= 0) moveProject(drag.sourcePath, bestIndex)
    }
    const onPointerUp = (event: PointerEvent): void => finishDrag(event.pointerId)
    const onPointerCancel = (event: PointerEvent): void => finishDrag(event.pointerId)
    const onWindowBlur = (): void => finishDrag()

    window.addEventListener('pointermove', onPointerMove, { passive: false })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('blur', onWindowBlur)
      const drag = dragRef.current
      if (drag) {
        if (drag.timer !== null) window.clearTimeout(drag.timer)
        dragRef.current = null
        drag.ghost?.remove()
        drag.ghost = null
        document.body.classList.remove('is-reordering-projects')
        try {
          if (drag.element.hasPointerCapture(drag.pointerId)) drag.element.releasePointerCapture(drag.pointerId)
        } catch {
          // 忽略清理失败。
        }
      }
    }
  }, [moveProject])

  const onCardPointerDown = (event: ReactPointerEvent<HTMLElement>, path: string): void => {
    if (event.button !== 0 || orderedPathsRef.current.length < 2) return
    const target = event.target as HTMLElement | null
    if (target?.closest(INTERACTIVE_SELECTOR)) return
    if (dragRef.current) return
    const element = event.currentTarget
    const pointerId = event.pointerId
    const timer = window.setTimeout(() => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== pointerId || drag.active) return
      drag.timer = null
      drag.active = true
      setDraggingPath(drag.sourcePath)
      const rect = element.getBoundingClientRect()
      const ghost = element.cloneNode(true) as HTMLElement
      ghost.classList.remove('is-active', 'is-dragging')
      ghost.classList.add('dev-project-drag-ghost')
      ghost.removeAttribute('data-project-path')
      ghost.removeAttribute('tabindex')
      ghost.setAttribute('aria-hidden', 'true')
      ghost.style.left = `${rect.left}px`
      ghost.style.top = `${rect.top}px`
      ghost.style.width = `${rect.width}px`
      ghost.style.height = `${rect.height}px`
      ghost.style.transform = 'translate(0px, 0px) scale(1.04) rotate(1.2deg)'
      document.body.appendChild(ghost)
      drag.ghost = ghost
      document.body.classList.add('is-reordering-projects')
      try {
        element.setPointerCapture(pointerId)
      } catch {
        // window 监听仍然可以完成拖动。
      }
      try {
        window.getSelection()?.removeAllRanges()
      } catch {
        // 忽略选择清理失败。
      }
    }, LONG_PRESS_MS)
    dragRef.current = {
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      sourcePath: path,
      active: false,
      timer,
      element,
      ghost: null,
    }
  }

  const onCardClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>): void => {
    if (!suppressClickRef.current) return
    event.preventDefault()
    event.stopPropagation()
    suppressClickRef.current = false
  }, [])

  const onCardContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>): void => {
    if (dragRef.current) event.preventDefault()
  }, [])

  const moveProjectByKeyboard = useCallback((path: string, delta: number): void => {
    const paths = orderedPathsRef.current
    const index = paths.findIndex((item) => pathKey(item) === pathKey(path))
    if (index < 0) return
    moveProject(path, index + delta)
  }, [moveProject])

  return {
    orderedItems,
    draggingPath,
    gridRef,
    onCardPointerDown,
    onCardClickCapture,
    onCardContextMenu,
    moveProjectByKeyboard,
  }
}
