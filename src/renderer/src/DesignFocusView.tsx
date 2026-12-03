import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { DesignFile, DesignKind } from '../../shared/design'
import { DESIGN_KIND_LABELS, DESIGN_KIND_SIZES } from '../../shared/design'
import { useDesignCamera } from './lib/use-design-camera'
import { DesignZoomBar } from './DesignZoomBar'

interface DesignFocusViewProps {
  file: DesignFile
  origin: string
  changeKey: number
  onEdit: () => void
  onClose: () => void
}

/**
 * 单页查看：一屏铺满画布，可缩放/拖动、临时切换预览尺寸。
 * 尺寸切换只改 iframe 视口，不写回设计文件——真机尺寸想定下来，还是改 HTML 里的 meta 或源码。
 */
export function DesignFocusView(props: DesignFocusViewProps): ReactElement {
  const { file, origin, changeKey, onEdit, onClose } = props
  const [kind, setKind] = useState<DesignKind>(file.kind)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const worldRef = useRef<HTMLDivElement | null>(null)
  const { cam, panning, zoomBy, reset, fit, bind } = useDesignCamera({
    viewport: stageRef,
    world: worldRef,
    leftDragPans: true,
  })

  const size = kind === file.kind
    ? { width: file.width, height: file.height }
    : DESIGN_KIND_SIZES[kind]

  useEffect(() => {
    // 打开或切换尺寸后先铺满视口；否则换尺寸时画面会停在左上角留一大片空白。
    fit()
  }, [fit, size.width, size.height])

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
        <span className="design-focus-size">{size.width}×{size.height}</span>
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as DesignKind)}
          title="临时切换预览尺寸，不修改设计文件"
        >
          {Object.entries(DESIGN_KIND_LABELS).map(([value, label]) => (
            <option key={value} value={value}>{label} {DESIGN_KIND_SIZES[value as DesignKind].width}×{DESIGN_KIND_SIZES[value as DesignKind].height}</option>
          ))}
        </select>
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
            width: size.width,
            height: size.height,
            transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`,
          }}
        >
          <iframe
            title={file.title || file.name}
            src={`${origin}/${encodeURI(file.rel.split('\\').join('/'))}?v=${changeKey}`}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            style={{ width: size.width, height: size.height }}
          />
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
