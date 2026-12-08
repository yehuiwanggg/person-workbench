import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { H5_DEVICES, h5DeviceLabel } from '../../../../shared/h5-devices'
import { useWorkbenchPreview } from './useWorkbenchPreview'
import { EmbeddedPreview } from './EmbeddedPreview'
import { CloseIcon, DevtoolsIcon, ExternalIcon, MaximizeIcon, RefreshIcon, RestoreIcon } from './preview-icons'
import './preview-modal.css'

interface PreviewModalProps {
  path: string
  url: string
  initialMode?: 'web' | 'h5'
  /** 由 DSH 会话打开时显示验证状态；手动预览为 undefined。 */
  status?: 'verifying' | 'completed'
  onClose: () => void
  onGuest: (id: number | null) => void
}

interface Box {
  width: number
  height: number
}

const SIZE_KEY = 'person-workbench.preview-modal-size'
type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

/** 弹窗的目标几何（视口坐标），最大化/还原都按这个落位。 */
interface ModalRect {
  left: number
  top: number
  width: number
  height: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function readSize(): Box {
  try {
    const raw = localStorage.getItem(SIZE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Box>
      if (typeof parsed.width === 'number' && Number.isFinite(parsed.width) &&
          typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
        return { width: parsed.width, height: parsed.height }
      }
    }
  } catch {
    // 弹窗尺寸只是视图偏好，读失败用默认值。
  }
  return { width: 1280, height: 860 }
}

function initialBox(): Box {
  const saved = readSize()
  return {
    width: clamp(saved.width, 420, window.innerWidth - 16),
    height: clamp(saved.height, 320, window.innerHeight - 16),
  }
}

/** 铺满视口留 8px 边距；用 clientWidth 排除系统滚动条，避免窗口向右压到滚动条。 */
function viewportSize(): { width: number; height: number } {
  return {
    width: document.documentElement.clientWidth || window.innerWidth,
    height: document.documentElement.clientHeight || window.innerHeight,
  }
}

function maximizedRect(): ModalRect {
  const view = viewportSize()
  return {
    left: 8,
    top: 8,
    width: Math.max(1, view.width - 16),
    height: Math.max(1, view.height - 16),
  }
}

function centeredRect(box: Box): ModalRect {
  const view = viewportSize()
  // 窗口可能比原来更小，还原尺寸收进视口，避免弹窗比屏幕还大。
  const width = Math.min(box.width, view.width - 16)
  const height = Math.min(box.height, view.height - 16)
  return {
    left: Math.max(8, (view.width - width) / 2),
    top: Math.max(8, (view.height - height) / 2),
    width,
    height,
  }
}

// 预览不再嵌在项目视图里：卡片点开后是一个可拖动、可缩放的独立弹窗。
// 弹窗里的 webview 同时被主进程注册给 DSH 工具，模型看到的就是用户眼前的页面。
export function PreviewModal({ path, url, initialMode = 'web', status, onClose, onGuest }: PreviewModalProps) {
  const [windowState, setWindowState] = useState<{ maximized: boolean; size: Box }>(() => ({
    maximized: false,
    size: initialBox(),
  }))
  const { maximized, size } = windowState
  const setSize = useCallback((next: Box): void => {
    setWindowState((state) =>
      state.size.width === next.width && state.size.height === next.height ? state : { ...state, size: next },
    )
  }, [])
  /** 最大化前的尺寸；最大化只改视口尺寸，还原时回到这个值。 */
  const restoreSizeRef = useRef<Box | null>(null)
  /** 几何落位后要做的 FLIP 逆变换，由 layout effect 消费。 */
  const pendingFlipRef = useRef<{ from: DOMRect; to: ModalRect } | null>(null)
  const flipTokenRef = useRef(0)
  const [mode, setMode] = useState<'web' | 'h5'>(initialMode)
  const preview = useWorkbenchPreview(path, mode)
  const { handlePreviewGuest } = preview
  const modalRef = useRef<HTMLDivElement | null>(null)
  const pointerRef = useRef<{
    direction: ResizeDirection | 'move'
    startX: number
    startY: number
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  const guestIdRef = useRef<number | null>(null)

  useEffect(() => {
    // 最大化尺寸是临时视口值，不覆盖用户自己调整过的窗口大小。
    if (maximized) return
    try {
      localStorage.setItem(SIZE_KEY, JSON.stringify(size))
    } catch {
      // 尺寸偏好写失败不影响预览。
    }
  }, [maximized, size])

  useEffect(() => {
    if (!maximized) return
    const onResize = (): void => {
      const rect = maximizedRect()
      setSize({ width: rect.width, height: rect.height })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [maximized, setSize])

  // 最大化/还原只做一次几何落位（一次重排），位移和缩放交给 transform 合成动画。
  // webview 里是一整个页面，直接过渡 width/height 会让 guest 每帧重排，那才是卡顿来源。
  useLayoutEffect(() => {
    const pending = pendingFlipRef.current
    const modal = modalRef.current
    if (!pending || !modal) return
    pendingFlipRef.current = null
    const token = flipTokenRef.current + 1
    flipTokenRef.current = token
    const { from, to } = pending
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    modal.style.transition = 'none'
    modal.style.transformOrigin = 'top left'
    modal.style.left = `${to.left}px`
    modal.style.top = `${to.top}px`
    modal.style.width = `${to.width}px`
    modal.style.height = `${to.height}px`
    if (reduceMotion) {
      modal.style.transform = 'none'
      modal.style.transition = ''
      modal.style.transformOrigin = ''
      return
    }

    modal.style.willChange = 'transform'
    modal.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`
    // 先让浏览器承认起始帧的布局，再切过渡；两次写入在同一帧会被合并成瞬间跳变。
    void modal.getBoundingClientRect()
    modal.style.transition = 'transform 170ms cubic-bezier(0.2, 0.7, 0.2, 1)'
    modal.style.transform = 'none'

    const finish = (): void => {
      if (flipTokenRef.current !== token) return
      modal.style.transition = ''
      modal.style.transformOrigin = ''
      modal.style.willChange = ''
    }
    modal.addEventListener('transitionend', finish, { once: true })
    // 过渡被中断（关窗、再点一次）时 transitionend 可能不触发，用超时兜底清理。
    window.setTimeout(finish, 260)
  }, [windowState])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const contain = (): void => {
      const modal = modalRef.current
      if (!modal || !modal.style.left) return
      const rect = modal.getBoundingClientRect()
      modal.style.left = `${clamp(rect.left, 8, window.innerWidth - rect.width - 8)}px`
      modal.style.top = `${clamp(rect.top, 8, window.innerHeight - rect.height - 8)}px`
    }
    window.addEventListener('resize', contain)
    return () => window.removeEventListener('resize', contain)
  }, [])

  const handleGuest = useCallback(
    (id: number | null): void => {
      const previous = guestIdRef.current
      if (previous === id) return
      guestIdRef.current = id
      if (previous !== null) {
        void window.personWorkbench.preview.unregisterGuest(previous).catch(() => undefined)
      }
      handlePreviewGuest(id)
      onGuest(id)
    },
    [onGuest, handlePreviewGuest],
  )

  const h5 = preview.h5Device
  const h5Scale = preview.h5PreviewScale
  const canPreview = Boolean(url)

  const flipTo = (to: ModalRect, next: { maximized: boolean; size: Box }): void => {
    const modal = modalRef.current
    if (!modal) return
    pendingFlipRef.current = { from: modal.getBoundingClientRect(), to }
    // 尺寸和最大化标记一起更新：一次 commit 落位，避免中间态多渲染一次 webview。
    setWindowState(next)
  }

  /** 最大化：记住当前尺寸，铺满视口留 8px 边距。 */
  const maximize = (): void => {
    const modal = modalRef.current
    if (!modal) return
    restoreSizeRef.current = { width: size.width, height: size.height }
    const to = maximizedRect()
    flipTo(to, { maximized: true, size: { width: to.width, height: to.height } })
  }

  const restore = (): void => {
    const restored = restoreSizeRef.current
    if (!modalRef.current || !restored) return
    restoreSizeRef.current = null
    const to = centeredRect(restored)
    flipTo(to, { maximized: false, size: { width: to.width, height: to.height } })
  }

  const toggleMaximize = (): void => {
    if (maximized) restore()
    else maximize()
  }

  const startPointer = (direction: ResizeDirection | 'move', event: ReactPointerEvent<HTMLElement>): void => {
    const modal = modalRef.current
    // 最大化时不允许拖动或缩放，先还原再调，避免把铺满的窗口拖偏。
    if (!modal || maximized || event.button !== 0) return
    event.preventDefault()
    // 动画没结束时直接接管，避免拖拽和过渡抢同一组样式。
    modal.style.transition = 'none'
    modal.style.willChange = ''
    const rect = modal.getBoundingClientRect()
    modal.style.left = `${rect.left}px`
    modal.style.top = `${rect.top}px`
    modal.style.transform = 'none'
    pointerRef.current = {
      direction,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement
    if (!target.closest('button, select, input')) startPointer('move', event)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>): void => {
    const state = pointerRef.current
    const modal = modalRef.current
    if (!state || !modal) return
    const dx = event.clientX - state.startX
    const dy = event.clientY - state.startY
    if (state.direction === 'move') {
      const left = clamp(state.left + dx, 8, window.innerWidth - state.width - 8)
      const top = clamp(state.top + dy, 8, window.innerHeight - state.height - 8)
      modal.style.left = `${left}px`
      modal.style.top = `${top}px`
      modal.style.transform = 'none'
      return
    }
    const direction = state.direction
    let width = state.width
    let height = state.height
    let left = state.left
    let top = state.top
    if (direction.includes('e')) width = clamp(state.width + dx, 420, window.innerWidth - left - 8)
    if (direction.includes('s')) height = clamp(state.height + dy, 320, window.innerHeight - top - 8)
    if (direction.includes('w')) {
      width = clamp(state.width - dx, 420, state.left + state.width - 8)
      left = state.left + state.width - width
    }
    if (direction.includes('n')) {
      height = clamp(state.height - dy, 320, state.top + state.height - 8)
      top = state.top + state.height - height
    }
    modal.style.left = `${left}px`
    modal.style.top = `${top}px`
    modal.style.width = `${width}px`
    modal.style.height = `${height}px`
  }

  const endPointer = (event: ReactPointerEvent<HTMLElement>): void => {
    if (pointerRef.current) {
      const state = pointerRef.current
      if (state.direction !== 'move') {
        const modal = modalRef.current
        if (modal) setSize({ width: modal.offsetWidth, height: modal.offsetHeight })
      }
      pointerRef.current = null
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const stageSize = useMemo(() => {
    if (mode === 'h5') {
      return {
        width: Math.max(1, Math.round(h5.width * h5Scale)),
        height: Math.max(1, Math.round(h5.height * h5Scale)),
      }
    }
    return {
      width: Math.max(1, preview.previewStage.width || size.width - 2),
      height: Math.max(1, preview.previewStage.height || size.height - 46),
    }
  }, [h5.height, h5.width, h5Scale, mode, preview.previewStage.height, preview.previewStage.width, size.height, size.width])

  return createPortal(
    <div className="preview-modal-backdrop" role="dialog" aria-modal="true" aria-label="项目预览">
      <div
        ref={modalRef}
        className="preview-modal"
        style={{ width: size.width, height: size.height }}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
      >
        <header className="preview-modal-head" onPointerDown={onHeaderPointerDown}>
          <div className="preview-modal-title">
            <b>{path.split(/[\\/]/).filter(Boolean).pop() || '项目预览'}</b>
            <span title={url}>{url}</span>
            {status ? (
              <span className={`preview-modal-status is-${status}`} role="status">
                <i aria-hidden="true" />
                {status === 'verifying' ? '验证中' : '已完成'}
              </span>
            ) : null}
          </div>
          <div className="preview-modal-tools">
            <div className="preview-modal-mode" role="group" aria-label="预览模式">
              <button type="button" className={mode === 'web' ? 'is-active' : ''} onClick={() => setMode('web')}>
                Web
              </button>
              <button type="button" className={mode === 'h5' ? 'is-active' : ''} onClick={() => setMode('h5')}>
                H5
              </button>
            </div>
            {mode === 'h5' ? (
              <select
                className="preview-modal-device"
                value={h5.id}
                onChange={(event) => preview.setH5Device(event.target.value)}
                title={h5DeviceLabel(h5)}
              >
                {H5_DEVICES.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              className="preview-modal-icon"
              onClick={toggleMaximize}
              title={maximized ? '还原预览窗口' : '最大化预览窗口'}
              aria-label={maximized ? '还原预览窗口' : '最大化预览窗口'}
              aria-pressed={maximized}
            >
              {maximized ? <RestoreIcon /> : <MaximizeIcon />}
            </button>
            <button type="button" className="preview-modal-icon" onClick={() => preview.refreshPreview()} title="刷新预览">
              <RefreshIcon />
            </button>
            <button type="button" className="preview-modal-icon" onClick={() => preview.openPreviewDevtools()} title="打开预览的 DevTools">
              <DevtoolsIcon />
            </button>
            <button
              type="button"
              className="preview-modal-icon"
              onClick={() => void window.personWorkbench.preview.external(url)}
              title="在系统浏览器打开"
            >
              <ExternalIcon />
            </button>
            <button type="button" className="preview-modal-close" onClick={onClose} title="关闭预览">
              <CloseIcon />
            </button>
          </div>
        </header>

        <div className="preview-modal-stage" ref={preview.previewStageRef}>
          {mode === 'h5' ? (
            <div className="preview-modal-phone" style={{ width: stageSize.width, height: stageSize.height }}>
              <div
                className="preview-modal-phone-inner"
                style={{
                  width: h5.width,
                  height: h5.height,
                  transform: `scale(${h5Scale})`,
                }}
              >
                <EmbeddedPreview
                  url={url}
                  width={h5.width}
                  height={h5.height}
                  webviewRef={preview.previewWebviewRef}
                  onGuest={handleGuest}
                  onError={preview.handlePreviewError}
                  onLoading={preview.handlePreviewLoading}
                />
              </div>
            </div>
          ) : (
            <EmbeddedPreview
              url={url}
              width={stageSize.width}
              height={stageSize.height}
              webviewRef={preview.previewWebviewRef}
              onGuest={handleGuest}
              onError={preview.handlePreviewError}
              onLoading={preview.handlePreviewLoading}
            />
          )}
          {canPreview && preview.previewLoading && !preview.previewError ? (
            <div className="preview-modal-loading" role="status">正在加载预览…</div>
          ) : null}
          {!canPreview ? <div className="preview-modal-empty">服务未运行</div> : null}
          {preview.previewError ? <div className="preview-modal-error">{preview.previewError}</div> : null}
        </div>

        {maximized ? null : (['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as ResizeDirection[]).map((direction) => (
          <span
            key={direction}
            className={`preview-modal-resize is-${direction}`}
            onPointerDown={(event) => startPointer(direction, event)}
            aria-hidden="true"
          />
        ))}
      </div>
    </div>,
    document.body,
  )
}
