import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  clampChatWidth,
  clampLayout,
  clampPublishRatio,
  DEFAULT_LAYOUT,
  LAYOUT_STORAGE_KEY,
  LAYOUT_VERSION,
  maxDevSideWidth,
  parseLayout,
} from '../../../shared/layout'
import type { LayoutPreferences } from '../../../shared/layout'

/** 布局只属于当前安装/当前用户；localStorage 写失败时静默回默认值。 */
function readStoredLayout(): LayoutPreferences {
  try {
    return parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY))
  } catch {
    return DEFAULT_LAYOUT
  }
}

export function useShellLayout() {
  // 布局偏好只在本机生效：每个安装/每个 Windows 用户各自一份。
  // 读取时一次性收敛三项，避免分别 clamp 时三项互相挤压。
  const [initialLayout] = useState<LayoutPreferences>(() => clampLayout(readStoredLayout(), window.innerWidth))
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [chatWidth, setChatWidth] = useState(initialLayout.chatWidth)
  const [devSideWidth, setDevSideWidth] = useState(initialLayout.devSideWidth)
  const [publishRatio, setPublishRatio] = useState(initialLayout.publishRatio)
  const [publishHost, setPublishHost] = useState<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [vDragging, setVDragging] = useState(false)

  const dividerRef = useRef<HTMLDivElement | null>(null)
  const chatPaneRef = useRef<HTMLDivElement | null>(null)
  const publishSplitRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    latest: number
  } | null>(null)
  const rafRef = useRef<number | null>(null)
  const vDragRef = useRef<{
    pointerId: number
    startY: number
    startRatio: number
    height: number
    latest: number
  } | null>(null)
  const vRafRef = useRef<number | null>(null)

  // 拖动时状态每帧都在变，写 localStorage 必须防抖；最后一次调整停手后
  // 160ms 落盘，用户马上关窗也不会白调。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(
          LAYOUT_STORAGE_KEY,
          JSON.stringify({
            version: LAYOUT_VERSION,
            chatWidth,
            devSideWidth,
            publishRatio,
          }),
        )
      } catch {
        // 布局只是个人偏好，写失败不影响本次使用。
      }
    }, 160)
    return () => window.clearTimeout(timer)
  }, [chatWidth, devSideWidth, publishRatio])

  const finishDrag = useCallback((): void => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    setChatWidth(drag.latest)
    setDragging(false)
    document.body.classList.remove('dragging')
    const divider = dividerRef.current
    if (divider?.hasPointerCapture(drag.pointerId)) {
      divider.releasePointerCapture(drag.pointerId)
    }
  }, [])

  // 指针捕捉 + 全窗遮罩：鼠标移进 webview 时，指针事件仍归壳，不会中断拖动。
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const startWidth = chatPaneRef.current?.getBoundingClientRect().width ?? chatWidth
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth, latest: startWidth }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    document.body.classList.add('dragging')
  }

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      finishDrag()
      return
    }
    drag.latest = clampChatWidth(drag.startWidth + drag.startX - event.clientX, devSideWidth, viewportWidth)
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      const current = dragRef.current
      if (current) setChatWidth(current.latest)
    })
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.preventDefault()
    finishDrag()
  }

  const finishVDrag = useCallback((): void => {
    const drag = vDragRef.current
    if (!drag) return
    vDragRef.current = null
    if (vRafRef.current !== null) {
      cancelAnimationFrame(vRafRef.current)
      vRafRef.current = null
    }
    setPublishRatio(drag.latest)
    setVDragging(false)
    document.body.classList.remove('dragging-v')
    const splitter = publishSplitRef.current
    if (splitter?.hasPointerCapture(drag.pointerId)) {
      splitter.releasePointerCapture(drag.pointerId)
    }
  }, [])

  // 纵向分隔条同样用 pointer capture + 全窗遮罩；右侧是 webview，
  // 没有遮罩时鼠标一进入 webview 就收不到 pointermove。
  const startVDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const rect = chatPaneRef.current?.getBoundingClientRect()
    if (!rect || rect.height <= 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    vDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startRatio: publishRatio,
      height: rect.height,
      latest: publishRatio,
    }
    setVDragging(true)
    document.body.classList.add('dragging-v')
  }

  const moveVDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = vDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      finishVDrag()
      return
    }
    drag.latest = clampPublishRatio(drag.startRatio + (event.clientY - drag.startY) / drag.height)
    if (vRafRef.current !== null) return
    vRafRef.current = requestAnimationFrame(() => {
      vRafRef.current = null
      const current = vDragRef.current
      if (current) setPublishRatio(current.latest)
    })
  }

  const endVDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = vDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.preventDefault()
    finishVDrag()
  }

  useEffect(() => {
    const end = (): void => {
      finishDrag()
      finishVDrag()
    }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
      if (vRafRef.current !== null) cancelAnimationFrame(vRafRef.current)
      rafRef.current = null
      vRafRef.current = null
      dragRef.current = null
      vDragRef.current = null
      document.body.classList.remove('dragging', 'dragging-v')
    }
  }, [finishDrag, finishVDrag])

  useEffect(() => {
    const onResize = (): void => {
      const width = window.innerWidth
      const next = clampLayout({ version: LAYOUT_VERSION, chatWidth, devSideWidth, publishRatio }, width)
      setViewportWidth(width)
      setChatWidth(next.chatWidth)
      setDevSideWidth(next.devSideWidth)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [chatWidth, devSideWidth, publishRatio])

  return {
    chatWidth,
    devSideWidth,
    setDevSideWidth,
    maxSide: maxDevSideWidth(viewportWidth, chatWidth),
    publishRatio,
    publishHost,
    setPublishHost,
    chatPaneRef,
    dragging,
    vDragging,
    chatDivider: {
      ref: dividerRef,
      onPointerDown: startDrag,
      onPointerMove: moveDrag,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onLostPointerCapture: finishDrag,
      onDoubleClick: () => setChatWidth(clampChatWidth(DEFAULT_LAYOUT.chatWidth, devSideWidth, viewportWidth)),
    },
    publishDivider: {
      ref: publishSplitRef,
      onPointerDown: startVDrag,
      onPointerMove: moveVDrag,
      onPointerUp: endVDrag,
      onPointerCancel: endVDrag,
      onLostPointerCapture: finishVDrag,
      onDoubleClick: () => setPublishRatio(DEFAULT_LAYOUT.publishRatio),
    },
  }
}
