import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { DesignFile, DesignKind } from '../../../../shared/design'
import { DESIGN_KIND_LABELS, DESIGN_KIND_SIZES } from '../../../../shared/design'
import { useDesignCamera } from './use-design-camera'
import { DesignZoomBar } from './DesignZoomBar'

interface DesignFocusViewProps {
  file: DesignFile
  origin: string
  changeKey: number
  onEdit: () => void
  onClose: () => void
}

/** 多尺寸并排：同一屏在手机/平板/桌面三个视口下同时看，检查响应式断点。 */
const MULTI_KINDS: DesignKind[] = ['app', 'tablet', 'web']
const GAP = 24

/**
 * 单页查看：一屏铺满画布，可缩放/拖动、临时切换预览尺寸，或三档尺寸并排。
 * 尺寸切换只改 iframe 视口，不写回设计文件——真机尺寸想定下来，还是改 HTML 里的 meta 或源码。
 */
export function DesignFocusView(props: DesignFocusViewProps): ReactElement {
  const { file, origin, changeKey, onEdit, onClose } = props
  const [kind, setKind] = useState<DesignKind>(file.kind)
  const [multi, setMulti] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const worldRef = useRef<HTMLDivElement | null>(null)
  const { cam, panning, zoomBy, reset, fit, bind } = useDesignCamera({
    viewport: stageRef,
    world: worldRef,
    leftDragPans: true,
  })

  const single = kind === file.kind
    ? { width: file.width, height: file.height }
    : DESIGN_KIND_SIZES[kind]
  const frames = multi
    ? MULTI_KINDS.map((value) => ({
      key: value,
      label: DESIGN_KIND_LABELS[value],
      width: DESIGN_KIND_SIZES[value].width,
      height: DESIGN_KIND_SIZES[value].height,
    }))
    : [{ key: kind, label: DESIGN_KIND_LABELS[kind], width: single.width, height: single.height }]
  const worldHeight = Math.max(...frames.map(frame => frame.height)) + 22

  useEffect(() => {
    // 打开、切尺寸、切并排后先铺满视口；否则画面会停在左上角留一大片空白。
    fit()
  }, [fit, kind, multi, single.width, single.height])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="design-focus">
      <div className="design-focus-bar">
        <button type="button" onClick={onClose} title="关闭（Esc）">关闭</button>
        <span className="design-focus-name">{file.name}</span>
        <span className="design-focus-size">
          {multi
            ? frames.map(frame => `${frame.width}×${frame.height}`).join(' · ')
            : `${single.width}×${single.height}`}
        </span>
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as DesignKind)}
          disabled={multi}
          title="临时切换预览尺寸，不修改设计文件"
        >
          {Object.entries(DESIGN_KIND_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label} {DESIGN_KIND_SIZES[value as DesignKind].width}×{DESIGN_KIND_SIZES[value as DesignKind].height}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={multi ? 'is-on' : ''}
          onClick={() => setMulti(value => !value)}
          title="同一屏按手机/平板/桌面三档尺寸并排"
        >
          多尺寸
        </button>
        <button type="button" onClick={onEdit} title="编辑这一屏的源码">源码</button>
        <button type="button" onClick={fit} title="缩放到能看见整屏">适合</button>
      </div>
      <div
        ref={stageRef}
        className={`design-focus-stage${panning ? ' is-panning' : ''}`}
        style={{
          backgroundSize: `${24 * cam.z}px ${24 * cam.z}px`,
          backgroundPosition: `${cam.x}px ${cam.y}px`,
        }}
        {...bind}
      >
        <div
          ref={worldRef}
          className="design-focus-world"
          style={{
            width: multi ? 'max-content' : single.width,
            height: worldHeight,
            transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`,
          }}
        >
          <div className="design-focus-frames" style={{ gap: GAP }}>
            {frames.map((frame) => (
              <figure className="design-focus-frame" key={frame.key} style={{ width: frame.width }}>
                {multi ? <figcaption>{frame.label} · {frame.width}×{frame.height}</figcaption> : null}
                <iframe
                  title={`${file.title || file.name} ${frame.label}`}
                  src={`${origin}/${encodeURI(file.rel.split('\\').join('/'))}?v=${changeKey}`}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                  style={{ width: frame.width, height: frame.height }}
                />
              </figure>
            ))}
          </div>
        </div>
      </div>
      <DesignZoomBar
        zoom={cam.z}
        onZoomIn={() => zoomBy(1.25)}
        onZoomOut={() => zoomBy(0.8)}
        onFit={fit}
        onReset={reset}
      />
    </div>
  )
}
