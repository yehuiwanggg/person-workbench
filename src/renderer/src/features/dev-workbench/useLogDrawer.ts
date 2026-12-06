import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

export function useLogDrawer() {
  // 底部日志抽屉高度可拖；记在 localStorage，重开应用保持上次高度。
  const [logHeight, setLogHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('person-workbench.log-height'))
      return Number.isFinite(saved) && saved >= 96 ? saved : 168
    } catch {
      return 168
    }
  })
  // 日志抽屉折叠状态：折叠只留一行页签，点 +/− 展开收起，记在本地。
  const [logCollapsed, setLogCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('person-workbench.log-collapsed') === '1'
    } catch {
      return false
    }
  })
  const toggleLogCollapsed = (): void => {
    setLogCollapsed((current) => {
      const next = !current
      try {
        localStorage.setItem('person-workbench.log-collapsed', next ? '1' : '0')
      } catch {
        // 本地存储不可用时只影响记忆，不影响折叠本身。
      }
      return next
    })
  }
  const expandLogDrawer = useCallback((): void => setLogCollapsed(false), [])
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const logDragRef = useRef<{
    handle: HTMLDivElement
    pointerId: number
    startY: number
    startHeight: number
    latest: number
  } | null>(null)
  const [logDragging, setLogDragging] = useState(false)

  const finishLogDrag = useCallback((): void => {
    const drag = logDragRef.current
    if (!drag) return
    logDragRef.current = null
    setLogDragging(false)
    document.body.classList.remove('dragging-log')
    try {
      localStorage.setItem('person-workbench.log-height', String(drag.latest))
    } catch {
      /* 隐私模式下写不了也没关系 */
    }
    if (drag.handle.hasPointerCapture(drag.pointerId)) {
      drag.handle.releasePointerCapture(drag.pointerId)
    }
  }, [])

  useEffect(() => {
    const end = (): void => finishLogDrag()
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
      logDragRef.current = null
      document.body.classList.remove('dragging-log')
    }
  }, [finishLogDrag])

  const startLogDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    logDragRef.current = {
      handle: event.currentTarget,
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: logHeight,
      latest: logHeight,
    }
    setLogDragging(true)
    document.body.classList.add('dragging-log')
  }

  const moveLogDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.buttons === 0) {
      finishLogDrag()
      return
    }
    const drag = logDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const mainHeight = drawerRef.current?.parentElement?.clientHeight ?? 600
    const maxHeight = Math.max(160, mainHeight - 180)
    const next = Math.max(96, Math.min(maxHeight, drag.startHeight - (event.clientY - drag.startY)))
    drag.latest = next
    setLogHeight(next)
  }

  return {
    drawerRef,
    logHeight,
    logCollapsed,
    logDragging,
    toggleLogCollapsed,
    expandLogDrawer,
    startLogDrag,
    moveLogDrag,
    finishLogDrag,
  }
}
