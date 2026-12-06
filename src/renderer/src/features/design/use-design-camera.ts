import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesignCamera, DesignRect } from '../../../../shared/design'
import { fitCamera, zoomCamera } from '../../../../shared/design'

interface Options {
  viewport: React.RefObject<HTMLElement | null>
  world: React.RefObject<HTMLElement | null>
  /** 单页查看时画布里没有可点的卡片，左键直接拖动更顺手。 */
  leftDragPans?: boolean
}

interface PanStart {
  pointerId: number
  clientX: number
  clientY: number
  x: number
  y: number
}

/**
 * 画布摄像机：滚轮平移、Ctrl/⌘ + 滚轮（或触摸板捏合）以光标为锚点缩放、
 * 空格或中键拖动平移。状态只放平移量和倍数，卡片仍按世界坐标排一次，
 * 缩放不会触发卡片内部重排。
 */
export function useDesignCamera({ viewport, world, leftDragPans = false }: Options) {
  const [cam, setCam] = useState<DesignCamera>({ x: 0, y: 0, z: 1 })
  const [panning, setPanning] = useState(false)
  const camRef = useRef(cam)
  camRef.current = cam
  const panRef = useRef<PanStart | null>(null)
  const spaceRef = useRef(false)
  // 交互时每帧只提交一次状态：滚轮和 pointermove 的频率远高于屏幕刷新，
  // 每个事件都 setState 会让整块画布（含多个 iframe）反复重渲染，拖起来就发涩。
  const liveRef = useRef(cam)
  const frameRef = useRef<number | null>(null)
  const scheduleCam = useCallback((next: DesignCamera): void => {
    liveRef.current = next
    camRef.current = next
    if (frameRef.current !== null) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      setCam(liveRef.current)
    })
  }, [])

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const onWheel = (event: WheelEvent): void => {
      const element = viewport.current
      if (!element) return
      // 画布是条件渲染的，用 window 级监听 + 命中判断，避免 ref 后挂载时监听没装上。
      if (event.target instanceof Node && !element.contains(event.target)) return
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const px = event.clientX - rect.left
      const py = event.clientY - rect.top
      if (event.ctrlKey || event.metaKey) {
        // 捏合手势在浏览器里就是 ctrl + wheel，和 Ctrl + 滚轮走同一条缩放路径。
        const factor = Math.exp(-event.deltaY * 0.0025)
        scheduleCam(zoomCamera(liveRef.current, factor, px, py))
        return
      }
      // 普通滚轮平移画布；Shift 换成横向，和常见设计工具一致。
      const current = liveRef.current
      scheduleCam({
        ...current,
        x: Math.round((current.x - (event.shiftKey ? event.deltaY : event.deltaX)) * 10) / 10,
        y: Math.round((current.y - (event.shiftKey ? 0 : event.deltaY)) * 10) / 10,
      })
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [viewport, scheduleCam])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'Space') return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
      // 空格默认会滚页面 / 触发按钮，按住空格当抓手用时要拦掉。
      spaceRef.current = true
      event.preventDefault()
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space') spaceRef.current = false
    }
    const onBlur = (): void => {
      spaceRef.current = false
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const zoomBy = useCallback((factor: number): void => {
    const element = viewport.current
    const rect = element?.getBoundingClientRect()
    const px = (rect?.width ?? 0) / 2
    const py = (rect?.height ?? 0) / 2
    scheduleCam(zoomCamera(liveRef.current, factor, px, py))
  }, [viewport, scheduleCam])

  const reset = useCallback((): void => {
    scheduleCam({ x: 0, y: 0, z: 1 })
  }, [scheduleCam])

  const fit = useCallback((): void => {
    const element = viewport.current
    const content = world.current
    if (!element || !content) return
    const rect = element.getBoundingClientRect()
    const box: DesignRect = {
      x: 0,
      y: 0,
      width: content.offsetWidth || rect.width,
      height: content.offsetHeight || rect.height,
    }
    scheduleCam(fitCamera(box, { width: rect.width, height: rect.height }))
  }, [viewport, world, scheduleCam])

  /** 把世界坐标里的某块内容移到视口中央；缩放倍数保持不变。 */
  const centerOn = useCallback((box: DesignRect): void => {
    const element = viewport.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const z = liveRef.current.z
    scheduleCam({
      ...liveRef.current,
      x: Math.round((rect.width / 2 - (box.x + box.width / 2) * z) * 10) / 10,
      y: Math.round((rect.height / 2 - (box.y + box.height / 2) * z) * 10) / 10,
    })
  }, [viewport, scheduleCam])

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    // 中键、空格 / Alt 加左键一律平移；左键直接拖空白处也平移。
    // 卡片和连线上按左键仍留给「选中 / 点链接」，所以先看按下点落在哪里。
    const target = event.target instanceof Element ? event.target : null
    const blank = !target?.closest('.design-card, .design-link-path')
    const pan =
      event.button === 1 ||
      (event.button === 0 && (leftDragPans || spaceRef.current || event.altKey || blank))
    if (!pan) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    panRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      x: camRef.current.x,
      y: camRef.current.y,
    }
    setPanning(true)
  }, [leftDragPans])

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    const start = panRef.current
    if (!start || start.pointerId !== event.pointerId) return
    scheduleCam({
      ...liveRef.current,
      x: Math.round((start.x + event.clientX - start.clientX) * 10) / 10,
      y: Math.round((start.y + event.clientY - start.clientY) * 10) / 10,
    })
  }, [scheduleCam])

  const endPan = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    if (panRef.current?.pointerId !== event.pointerId) return
    panRef.current = null
    setPanning(false)
  }, [])

  return {
    cam,
    panning,
    zoomBy,
    zoomAt: useCallback((factor: number, px: number, py: number) => {
      scheduleCam(zoomCamera(liveRef.current, factor, px, py))
    }, [scheduleCam]),
    reset,
    fit,
    centerOn,
    bind: { onPointerDown, onPointerMove, onPointerUp: endPan, onPointerCancel: endPan },
  }
}
