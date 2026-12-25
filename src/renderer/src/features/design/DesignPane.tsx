import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  DesignAsset,
  DesignAssetUploadResult,
  DesignFile,
  DesignKind,
  DesignShareState,
  DesignSourceFile,
  DesignState,
  DesignVariable,
  DesignVersion,
} from '../../../../shared/design'
import { DESIGN_KIND_LABELS, bytesToBase64, designBowPath, designRoundedPath, designStraightArrow, resolveDesignNav } from '../../../../shared/design'
import { sameDesignRoot } from '../../../../shared/design'
import { DesignAssetList } from './DesignAssetList'
import { DesignFocusView } from './DesignFocusView'
import { DesignShareCard } from './DesignShareCard'
import { DesignSourceEditor } from './DesignSourceEditor'
import { DesignZoomBar } from './DesignZoomBar'
import { useDesignCamera } from './use-design-camera'

interface DesignPaneProps {
  root: string | null
  projectRoot: string | null
  active: boolean
  changeSeq: number
  onHandoff: (text: string) => Promise<boolean>
  projects?: Array<{ root: string; name: string; linkedDevRoot: string | null }>
  linkedDevRoot?: string | null
  devRoot?: string | null
  onSelectProject?: (root: string) => void
  onCreateProject?: (name: string, linkedDevRoot: string | null) => Promise<string | null>
  onOpenFolder?: () => Promise<string | null>
  onLinkDev?: (devRoot: string | null) => Promise<void>
  onRemoveProject?: (root: string) => void
}

interface ScreenCardProps {
  file: DesignFile
  /** 卡片序号：按文件顺序编号，像原型画布那样标在标题前面。 */
  index: number
  origin: string
  changeKey: number
  selected: boolean
  onSelect: () => void
  register: (element: HTMLIFrameElement | null) => void
  registerCard: (element: HTMLElement | null) => void
  onLoad: (element: HTMLIFrameElement) => void
  onEdit: () => void
  onFocus: () => void
  /** 画布是总览：盖一层挡板接住滚轮/拖动，点选元素时才让 iframe 自己收事件。 */
  shielding: boolean
  /** 只有视口附近的屏才挂真 iframe，远处的先留占位，避免十几份页面同时渲染。 */
  live: boolean
}

/** 屏间连线的主色：信号色要跟卡片的绿灰底色区分开，才看得出是「跳转关系」。 */
const DESIGN_LINK_COLOR = '#4d6bfe'
// 功能级（内容按钮）连线用的浅色，和页面级（导航）连线拉开层级。
const DESIGN_LINK_SOFT = '#9aa9e0'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 上传走 IPC 的 JSON，二进制要转 base64；分块避免大文件把调用栈撑爆。 */
/** 画布坐标保留 1 位小数，避免 path 里出现超长浮点串。 */
function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 每屏按容器宽度等比缩放；设计页仍用自己的 1280×800 / 390×844 视口渲染。 */
const ScreenCard = memo(
  function ScreenCardInner(props: ScreenCardProps): ReactElement {
  const { file, index, origin, changeKey, selected, onSelect, register, registerCard, onLoad, onEdit, onFocus, shielding, live } = props
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(0.5)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const update = (): void => {
      const width = Math.max(180, host.clientWidth - 20)
      setScale(Math.min(1, width / file.width, 400 / file.height))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => observer.disconnect()
  }, [file.width, file.height])

  const width = Math.max(120, Math.round(file.width * scale))
  const height = Math.max(120, Math.round(file.height * scale))
  const source = `${origin}/${encodeURI(file.rel.split('\\').join('/'))}?v=${changeKey}`

  return (
    <article
      ref={registerCard}
      className={`design-card${selected ? ' is-selected' : ''}`}
      onClick={onSelect}
      onDoubleClick={onFocus}
      data-rel={file.rel}
    >
      <div className="design-card-title">
        <span className="design-card-index">{String(index).padStart(2, '0')}</span>
        <span className="design-card-name" title={`${file.path} · ${file.width}×${file.height}`}>{file.name}</span>
        <span className="design-card-actions">
          <button
            type="button"
            className="design-card-edit"
            onClick={(event) => {
              event.stopPropagation()
              onFocus()
            }}
            title="单页查看：可缩放、拖动、切换预览尺寸"
          >
            放大
          </button>
          <button
            type="button"
            className="design-card-edit"
            onClick={(event) => {
              event.stopPropagation()
              onEdit()
            }}
            title="编辑这一屏的源码"
          >
            源码
          </button>
        </span>
      </div>
      <div className="design-card-frame">
        <div ref={hostRef} className="design-card-screen" style={{ height: height + 20 }}>
          <div className="design-screen" style={{ width, height }}>
            {live ? (
              <iframe
                ref={register}
                title={file.title || file.name}
                src={source}
                loading="lazy"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                style={{
                  width: file.width,
                  height: file.height,
                  transform: `scale(${scale})`,
                  transformOrigin: 'top left',
                }}
                onLoad={(event) => onLoad(event.currentTarget)}
              />
            ) : (
              <span className="design-card-skeleton" aria-hidden="true" />
            )}
            {shielding ? (
              <span className="design-card-shield" title="双击单页查看；滚轮平移，Ctrl + 滚轮缩放" />
            ) : null}
          </div>
        </div>
      </div>
    </article>
  )
  },
  // 卡片只在文件、序号、来源、刷新序号、选中态或挡板变化时重建；
  // 画布平移/缩放时父组件每帧重渲染，但如果连卡片一起重渲染，多个 iframe 会明显掉帧。
  (prev, next) =>
    prev.file === next.file &&
    prev.index === next.index &&
    prev.origin === next.origin &&
    prev.changeKey === next.changeKey &&
    prev.selected === next.selected &&
    prev.shielding === next.shielding &&
    prev.live === next.live,
)

export function DesignPane(props: DesignPaneProps): ReactElement {
  const {
    root, active, changeSeq, onHandoff,
    projects = [], linkedDevRoot = null, devRoot = null,
    onSelectProject, onCreateProject, onOpenFolder: openDesignFolder, onLinkDev, onRemoveProject,
  } = props
  const [state, setState] = useState<DesignState | null>(null)
  const [creatingProject, setCreatingProject] = useState(false)
  const [projectDraft, setProjectDraft] = useState('')
  const [projectBusy, setProjectBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedRel, setSelectedRel] = useState<string | null>(null)
  const [newKind, setNewKind] = useState<DesignKind>('web')
  const [versionId, setVersionId] = useState('')
  const [changeKey, setChangeKey] = useState(0)
  const [arrows, setArrows] = useState<Array<{ key: string; d: string; from: string; to: string; sx: number; sy: number; page: boolean }>>([])
  const [linkSize, setLinkSize] = useState({ width: 0, height: 0 })
  const [demo, setDemo] = useState<{ stack: string[]; dir: 1 | -1 } | null>(null)
  const [demoScale, setDemoScale] = useState(1)
  const [share, setShare] = useState<DesignShareState | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareBusy, setShareBusy] = useState(false)
  const [editor, setEditor] = useState<{ rel: string; text: string; original: string; version: string; saving: boolean } | null>(null)
  const [focusRel, setFocusRel] = useState<string | null>(null)
  const [grid, setGrid] = useState(true)
  const [textMode, setTextMode] = useState(false)
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 })
  // 连线只跟选中屏走：原型屏之间每个导航都会互链，全画出来是 70 多条线糊成一团。
  const [linksFocus, setLinksFocus] = useState<string | null>(null)
  // 每次加载/刷新领取序号；旧响应、旧目录的响应一律丢弃，避免 A 迟到覆盖 B。
  const loadSeqRef = useRef(0)
  const rootRef = useRef<string | null>(root)
  rootRef.current = root
  // iframe 里真按钮的位置（屏内坐标），有它就连线从按钮出发。
  const [linkBoxVersion, setLinkBoxVersion] = useState(0)
  const iframesRef = useRef(new Map<string, HTMLIFrameElement>())
  const linkBoxesRef = useRef(new Map<string, Array<{ path: string; x: number; y: number; width: number; height: number; inNav?: boolean }>>())
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const worldRef = useRef<HTMLDivElement | null>(null)
  const cardsRef = useRef(new Map<string, HTMLElement>())
  // 视口内（带一点余量）的屏才挂真 iframe；远处的用占位块，滚动/缩放到附近再挂。
  const liveRef = useRef(new Set<string>())
  const cardObserverRef = useRef<IntersectionObserver | null>(null)
  const [liveVersion, setLiveVersion] = useState(0)
  const retryArrowsRef = useRef(0)
  // 打开设计页先给一次「适合」全览：默认 100% 只能看到半块画布，看不出整体流程。
  const didFitRef = useRef(false)
  const snapshotBeforeEditRef = useRef(new Set<string>())
  const demoStageRef = useRef<HTMLDivElement | null>(null)
  const { cam, panning, zoomBy, zoomAt, reset: resetZoom, fit: fitZoom, centerOn, bind: canvasBind } = useDesignCamera({
    viewport: canvasRef,
    world: worldRef,
  })

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    // rootMargin 给出一屏左右的余量：滚过去之前就准备好，来回轻移不会反复卸载。
    const observer = new IntersectionObserver((entries) => {
      let changed = false
      for (const entry of entries) {
        const rel = (entry.target as HTMLElement).dataset.rel
        if (!rel) continue
        if (entry.isIntersecting) {
          if (!liveRef.current.has(rel)) {
            liveRef.current.add(rel)
            changed = true
          }
        } else if (liveRef.current.delete(rel)) {
          changed = true
        }
      }
      if (changed) setLiveVersion((value) => value + 1)
    }, { root: canvas, rootMargin: '480px' })
    cardObserverRef.current = observer
    return () => {
      observer.disconnect()
      cardObserverRef.current = null
      liveRef.current.clear()
    }
    // 画布是「有设计稿」时才渲染的，等它出现再建 observer，不能只跑一次。
  }, [state?.files.length])

  useEffect(() => {
    const observer = cardObserverRef.current
    if (!observer) return
    const elements = [...cardsRef.current.values()]
    for (const element of elements) observer.observe(element)
    return () => {
      for (const element of elements) observer.unobserve(element)
    }
  }, [state?.files, liveVersion])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const update = (): void => {
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (width > 0 && height > 0) setCanvasSize({ width, height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [state?.files.length])

  /**
   * 首次拿到设计稿且画布量到宽度后，自动缩放到能看全所有屏。
   * 只做一次：用户之后手动缩放/平移，不再被刷新打断。
   * 延迟一帧再量，是因为卡片高度由 iframe 撑开，同一帧里量到的是过渡中的高度。
   */
  useEffect(() => {
    if (didFitRef.current) return
    if (!state?.files.length || !canvasSize.width) return
    const timer = window.setTimeout(() => {
      didFitRef.current = true
      fitZoom()
    }, 120)
    return () => window.clearTimeout(timer)
  }, [canvasSize.width, state?.files.length, fitZoom])

  // 换项目（root）后重新给一次全览。
  useEffect(() => {
    didFitRef.current = false
  }, [root])

  const load = useCallback(async (): Promise<void> => {
    const requestRoot = root
    const seq = ++loadSeqRef.current
    if (!requestRoot) {
      setState(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const next = await window.personWorkbench.devWorkbench.request<DesignState>(
        '/design/state',
        'POST',
        { root: requestRoot },
      )
      if (seq !== loadSeqRef.current || rootRef.current !== requestRoot) return
      if (next?.root && !sameDesignRoot(next.root, requestRoot)) {
        throw new Error('设计数据与所选项目不一致，已停止加载')
      }
      if (!next?.ok || !Array.isArray(next.files)) throw new Error('设计状态无效')
      const assets = Array.isArray(next.assets) ? next.assets : []
      // 插件版本可能比壳旧，缺 links 时退回空数组，不能让画布整页崩掉。
      const links = Array.isArray(next.links) ? next.links : []
      setState({ ...next, assets, links })
      setSelectedRel((current) => (
        current && next.files.some(file => file.rel === current) ? current : next.files[0]?.rel ?? null
      ))
      setVersionId((current) => (
        current && next.versions.some(version => version.id === current)
          ? current
          : next.versions[0]?.id ?? ''
      ))
      // 同一文件也可能被 DSH 重写；推进 key 让 iframe 重新加载。
      setChangeKey((value) => value + 1)
    } catch (failure) {
      if (seq === loadSeqRef.current && rootRef.current === requestRoot) setError(errorText(failure))
    } finally {
      if (seq === loadSeqRef.current && rootRef.current === requestRoot) setLoading(false)
    }
  }, [root])

  useEffect(() => {
    // 换设计项目立即丢弃旧画布数据；迟到响应由 loadSeqRef 拒绝。
    loadSeqRef.current += 1
    setState(null)
    setLoading(false)
    setError('')
    setNotice('')
    setBusy(false)
    setShareBusy(false)
    setSelectedRel(null)
    setLinksFocus(null)
    setDemo(null)
    setArrows([])
    linkBoxesRef.current.clear()
    setShare(null)
    setShareOpen(false)
    setEditor(null)
    setFocusRel(null)
    setTextMode(false)
    snapshotBeforeEditRef.current.clear()
  }, [root])

  useEffect(() => {
    if (!active) return
    if (!root) {
      setState(null)
      setLoading(false)
      return
    }
    void load()
  }, [active, changeSeq, load, root])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4200)
    return () => window.clearTimeout(timer)
  }, [notice])

  // 手机预览跟随当前屏：选中别的屏时把分享入口指过去，手机上刷新就是新屏。
  useEffect(() => {
    if (!share?.on || !root || !selectedRel || share.file === selectedRel) return
    const timer = window.setTimeout(() => {
      void window.personWorkbench.devWorkbench
        .request<DesignShareState>('/design/share/file', 'POST', { root, file: selectedRel })
        .then(next => setShare(next))
        .catch(() => undefined)
    }, 500)
    return () => window.clearTimeout(timer)
  }, [root, selectedRel, share?.file, share?.on])

  // 插件 30 分钟没人访问会自动关分享；面板开着时轮询，别留下失效的二维码。
  useEffect(() => {
    if (!shareOpen || !share?.on || !root) return
    const timer = window.setInterval(() => {
      void window.personWorkbench.devWorkbench
        .request<DesignShareState>('/design/share', 'POST', { root })
        .then((next) => {
          if (!next?.on) {
            setShare(next)
            setNotice('手机预览已自动关闭')
          }
        })
        .catch(() => undefined)
    }, 20000)
    return () => window.clearInterval(timer)
  }, [root, share?.on, shareOpen])

  /** 改字/对齐把整页 HTML 写回：每个文件第一次改动前留一次快照，改坏了能恢复。 */
  const savePageHtml = useCallback(async (rel: string, html: string, reason: string): Promise<void> => {
    const targetRoot = root
    if (!targetRoot) return
    if (rootRef.current !== targetRoot) return
    try {
      if (!snapshotBeforeEditRef.current.has(rel)) {
        snapshotBeforeEditRef.current.add(rel)
        await window.personWorkbench.devWorkbench.request('/design/snapshot', 'POST', {
          root: targetRoot,
          label: `改字前 ${rel}`,
        })
      }
      if (rootRef.current !== targetRoot) return
      await window.personWorkbench.devWorkbench.request('/design/save', 'POST', { root: targetRoot, rel, text: html })
      if (rootRef.current !== targetRoot) return
      setNotice(reason === 'align' ? `已保存对齐：${rel}` : `已保存 ${rel}`)
      setChangeKey(value => value + 1)
    } catch (failure) {
      // 保存失败就把快照标记撤掉，下次改动前重新拍一次，避免恢复点对不上。
      snapshotBeforeEditRef.current.delete(rel)
      setNotice(errorText(failure))
    }
  }, [root])

  useEffect(() => {
    const handler = (event: MessageEvent): void => {
      const data = event.data as ({
        selector?: unknown
        text?: unknown
        source?: unknown
        type?: unknown
        path?: unknown
      }) | null
      if (!data || data.source !== 'pw-design') return
      if (!state?.origin || event.origin !== state.origin) return
      if (data.type === 'zoom') {
        // 屏内 Ctrl + 滚轮：把屏内坐标换算成画布视口坐标，再围绕光标缩放。
        const frame = [...iframesRef.current.values()].find(item => item.contentWindow === event.source)
        const canvas = canvasRef.current
        const payload = data as unknown as { deltaY?: unknown; x?: unknown; y?: unknown; w?: unknown; h?: unknown }
        const deltaY = Number(payload.deltaY)
        const fx = Number(payload.x)
        const fy = Number(payload.y)
        const fw = Number(payload.w)
        const fh = Number(payload.h)
        if (!frame || !canvas || ![deltaY, fx, fy, fw, fh].every(Number.isFinite) || fw <= 0 || fh <= 0) return
        const frameRect = frame.getBoundingClientRect()
        const canvasRect = canvas.getBoundingClientRect()
        zoomAt(
          Math.exp(-deltaY * 0.0025),
          frameRect.left + (fx / fw) * frameRect.width - canvasRect.left,
          frameRect.top + (fy / fh) * frameRect.height - canvasRect.top,
        )
        return
      }
      if (data.type === 'text-commit') {
        const rel = [...iframesRef.current.entries()]
          .find(([, frame]) => frame.contentWindow === event.source)?.[0]
        const html = (data as unknown as { html?: unknown }).html
        if (!rel || typeof html !== 'string' || !html) return
        const reason = String((data as unknown as { reason?: unknown }).reason ?? '')
        void savePageHtml(rel, html, reason)
        return
      }
      if (data.type === 'text-cancel') return
      if (data.type === 'nav') {
        const rel = resolveDesignNav(String(data.path ?? ''), state.files)
        if (!rel) return
        // 演示里的跳转由画布换屏，不在 iframe 里真的翻页，才能保留返回栈和过场。
        setDemo((current) => {
          if (!current) return current
          if (current.stack[current.stack.length - 1] === rel) return current
          return { stack: [...current.stack, rel], dir: 1 }
        })
        return
      }
      if (data.type === 'links') {
        const rel = [...iframesRef.current.entries()]
          .find(([, frame]) => frame.contentWindow === event.source)?.[0]
        if (!rel) return
        const raw = (data as unknown as { links?: unknown }).links
        const boxes = Array.isArray(raw)
          ? raw
            .map(item => item as { path?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown; inNav?: unknown })
            .filter(item => typeof item.path === 'string'
              && [item.x, item.y, item.width, item.height].every(value => typeof value === 'number'))
            .map(item => ({
              path: String(item.path),
              x: Number(item.x),
              y: Number(item.y),
              width: Number(item.width),
              height: Number(item.height),
              // 导航里的入口算页面级跳转；旧脚本没有这个字段时按功能级处理，不至于整屏都画成深色。
              inNav: item.inNav === true,
            }))
          : []
        linkBoxesRef.current.set(rel, boxes)
        setLinkBoxVersion(value => value + 1)
        return
      }
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [savePageHtml, selectedRel, state?.files, state?.origin, zoomAt])

  /** 量一次卡片位置，给屏间连线算曲线；缩放/平移/文件变化后都要重算。 */
  const measureArrows = useCallback((): void => {
    const canvas = canvasRef.current
    const world = worldRef.current
    const every = state?.links ?? []
    // 只有用户点选了某一屏才画它的进出线；没选时保持干净，要看全部用「连线」。
    const visible = linksFocus ? every.filter(link => link.from === linksFocus || link.to === linksFocus) : []
    if (!canvas || !world || !visible.length) {
      setArrows([])
      return
    }
    // 世界坐标 = 屏幕坐标除以缩放；这样缩放画布时连线不会跟着错位。
    const z = cam.z || 1
    const base = world.getBoundingClientRect()
    const rectOf = (rel: string): { x: number; y: number; width: number; height: number } | null => {
      const element = cardsRef.current.get(rel)
      if (!element) return null
      const rect = element.getBoundingClientRect()
      if (rect.width < 4 || rect.height < 4) return null
      return {
        x: (rect.left - base.left) / z,
        y: (rect.top - base.top) / z,
        width: rect.width / z,
        height: rect.height / z,
      }
    }
    const incoming = new Map<string, number>()
    const next: Array<{ key: string; d: string; from: string; to: string; sx: number; sy: number; page: boolean }> = []
    // 把所有卡片按列/行聚一次，算出列间、行间的空隙中心（走廊）：
    // 连线只在走廊里竖着/横着走，不穿过页面内容。
    const rects = [...cardsRef.current.keys()]
      .map(rel => rectOf(rel))
      .filter((rect): rect is { x: number; y: number; width: number; height: number } => Boolean(rect))
    const cluster = (values: number[]): number[] => {
      const sorted = [...values].sort((a, b) => a - b)
      const out: number[] = []
      for (const value of sorted) {
        if (!out.length || value - out[out.length - 1] > 8) out.push(value)
      }
      return out
    }
    const bands = (leads: number[], sizes: number[]): Array<[number, number]> => {
      const starts = cluster(leads)
      return starts.map((start, index) => {
        const nextStart = starts[index + 1] ?? Number.POSITIVE_INFINITY
        let end = start
        for (let i = 0; i < leads.length; i += 1) {
          if (Math.abs(leads[i] - start) <= 8 && leads[i] < nextStart) end = Math.max(end, leads[i] + sizes[i])
        }
        return [start, end] as [number, number]
      })
    }
    const gapCenters = (intervals: Array<[number, number]>): number[] => {
      const out: number[] = []
      for (let i = 0; i < intervals.length - 1; i += 1) {
        const gapStart = intervals[i][1]
        const gapEnd = intervals[i + 1][0]
        if (gapEnd - gapStart > 10) out.push(round1((gapStart + gapEnd) / 2))
      }
      return out
    }
    const cols = bands(rects.map(rect => rect.x), rects.map(rect => rect.width))
    const rows = bands(rects.map(rect => rect.y), rects.map(rect => rect.height))
    const gapsX = gapCenters(cols)
    const gapsY = gapCenters(rows)
    const indexOf = (intervals: Array<[number, number]>, lead: number): number =>
      intervals.findIndex(([start, end]) => lead >= start - 8 && lead <= end + 1)
    const columnOf = (rect: { x: number }): number => indexOf(cols, rect.x)
    const rowOf = (rect: { y: number }): number => indexOf(rows, rect.y)
    const laneUse = new Map<string, number>()
    const files = state?.files ?? []
    /** 按钮在世界坐标系里的位置：屏内坐标 × 卡片缩放 + iframe 实际位置。 */
    const originOf = (rel: string, target: string): { x: number; y: number; inNav: boolean } | undefined => {
      const boxes = linkBoxesRef.current.get(rel) ?? []
      const box = boxes.find(item => resolveDesignNav(item.path, files) === target)
      const frame = iframesRef.current.get(rel)
      const file = files.find(item => item.rel === rel)
      if (!box || !frame || !file || !file.width) return undefined
      const frameRect = frame.getBoundingClientRect()
      const scale = frameRect.width / z / file.width
      if (!Number.isFinite(scale) || scale <= 0) return undefined
      return {
        x: round1((frameRect.left - base.left) / z + (box.x + box.width / 2) * scale),
        y: round1((frameRect.top - base.top) / z + (box.y + box.height / 2) * scale),
        inNav: Boolean(box.inNav),
      }
    }
    for (const link of visible) {
      const from = rectOf(link.from)
      const to = rectOf(link.to)
      if (!from || !to) continue
      const count = incoming.get(link.to) ?? 0
      incoming.set(link.to, count + 1)
      // 同一目标有多条入线时上下错开，避免几条曲线完全叠在一起。
      let origin = originOf(link.from, link.to)
      // 两屏互链时两条线起点几乎重合；只给字典序大的一侧平移，避免看起来像一条线。
      if (origin && every.some(item => item.from === link.to && item.to === link.from) && link.from > link.to) {
        origin = { x: origin.x + 12, y: origin.y, inNav: origin.inNav }
      }
      // 入边锚点：从按钮（量不到就用边缘中点）到目标屏朝向源的那一侧。
      const anchor = designStraightArrow(from, to, 0, origin)
      // 层级：内容里的按钮属于「功能连接」，画浅色；导航/顶栏/底栏入口、以及量不到元素时
      // 属于「页面连接」，画深色。层级靠颜色区分，不靠粗细，避免线一多整屏发花。
      const pageLevel = origin ? origin.inNav : true
      // 走线规则：横段只跑在行间空隙、竖段只跑在列间空隙，这样线不会穿过任何页面内容。
      //   源屏 →（横）列间走廊 →（竖）行间走廊 →（横）目标屏上方/下方 →（竖）进目标边。
      // 拐角交给 designRoundedPath 画圆角，不是生硬的直角折线。
      let points: Array<[number, number]> = [
        [anchor.start.x, anchor.start.y],
        [anchor.end.x, anchor.end.y],
      ]
      const sc = columnOf(from)
      const tc = columnOf(to)
      const sr = rowOf(from)
      const tr = rowOf(to)
      // 跨行才需要绕走廊；同一行的线直接在行内空隙走直线就够。
      if (sc >= 0 && tc >= 0 && sr >= 0 && tr >= 0 && sr !== tr) {
        // 同一列的上下游之间隔着中间那几屏，竖线不能穿过去：借用左右相邻的列间走廊。
        let lane: number | undefined
        if (sc !== tc) {
          lane = tc > sc ? gapsX[sc] : gapsX[sc - 1]
        } else {
          const leftGap = gapsX[sc - 1]
          const rightGap = gapsX[sc]
          lane = leftGap === undefined
            ? rightGap
            : rightGap === undefined
              ? leftGap
              : Math.abs(anchor.start.x - leftGap) <= Math.abs(anchor.start.x - rightGap) ? leftGap : rightGap
        }
        const rowGap = sr < tr ? gapsY[tr - 1] ?? gapsY[tr] : gapsY[tr] ?? gapsY[tr - 1]
        if (lane !== null && lane !== undefined && rowGap !== null && rowGap !== undefined) {
          // 同一走廊里的多条线并排走，避免完全重叠。
          const laneKey = `x:${lane}`
          const used = laneUse.get(laneKey) ?? 0
          laneUse.set(laneKey, used + 1)
          const finalLane = round1(lane + ((used % 5) - 2) * 4)
          const endX = round1(Math.min(to.x + to.width - 12, Math.max(to.x + 12, to.x + to.width / 2)))
          const endY = round1(sr < tr ? to.y : to.y + to.height)
          const elbowY = round1(rowGap)
          points = [
            [anchor.start.x, anchor.start.y],
            [finalLane, anchor.start.y],
            [finalLane, elbowY],
            [endX, elbowY],
            [endX, endY],
          ]
        }
      }
      // 相邻两屏之间没有走廊可绕，短直线看起来像用尺子画的；给一条轻微外鼓的弧，
      // 互链的两侧按字典序取相反方向，两条线就不会完全叠在一起。
      const bow = (link.from < link.to ? -1 : 1) * 10
      next.push({
        key: `${link.from}>${link.to}`,
        d: points.length > 2 ? designRoundedPath(points, 40) : designBowPath(points[0], points[1], bow),
        from: link.from,
        to: link.to,
        sx: anchor.start.x,
        sy: anchor.start.y,
        page: pageLevel,
      })
    }
    setLinkSize({ width: world.offsetWidth, height: world.offsetHeight })
    setArrows(next)
    // 缩放/切 tab 时卡片可能刚好在重建，这一帧量不到位置；补量一次，避免连线凭空消失。
    if (visible.length && next.length < visible.length && retryArrowsRef.current < 2) {
      retryArrowsRef.current += 1
      window.setTimeout(() => {
        retryArrowsRef.current -= 1
        measureArrows()
      }, 80)
    }
  }, [cam.z, state?.files, state?.links, linksFocus])

  useEffect(() => {
    if (!state?.links?.length) {
      setArrows([])
      return
    }
    const canvas = canvasRef.current
    if (!canvas) return
    const frame = window.requestAnimationFrame(measureArrows)
    // 卡片高度随 iframe 内容和缩放变化，监听容器和卡片本身比定时重算更稳。
    const observer = new ResizeObserver(() => measureArrows())
    observer.observe(canvas)
    const world = worldRef.current
    if (world) observer.observe(world)
    for (const element of cardsRef.current.values()) observer.observe(element)
    window.addEventListener('resize', measureArrows)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', measureArrows)
    }
  }, [changeKey, linkBoxVersion, measureArrows, state?.files.length, state?.links?.length, cam.z])

  useEffect(() => {
    if (!demo) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setDemo((current) => (
        current && current.stack.length > 1
          ? { stack: current.stack.slice(0, -1), dir: -1 }
          : null
      ))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [demo])

  const demoFile = demo && state
    ? state.files.find(file => file.rel === demo.stack[demo.stack.length - 1]) ?? null
    : null

  useEffect(() => {
    if (!demoFile) return
    const stage = demoStageRef.current
    if (!stage) return
    const update = (): void => {
      const width = stage.clientWidth - 72
      const height = stage.clientHeight - 72
      if (width <= 0 || height <= 0) return
      setDemoScale(Math.min(1, width / demoFile.width, height / demoFile.height))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [demoFile])

  /** 改字模式：点 iframe 里的文字直接改。 */
  const applyTextMode = useCallback((enabled: boolean): void => {
    setTextMode(enabled)
    const origin = state?.origin
    if (!origin) return
    for (const frame of iframesRef.current.values()) {
      frame.contentWindow?.postMessage({ source: 'pw-design-host', type: 'text', enabled }, origin)
    }
  }, [state?.origin])

  useEffect(() => {
    if (!textMode) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') applyTextMode(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [applyTextMode, textMode])


  /** 取色：优先系统吸管，直接复制十六进制；不支持时给出提示。 */
  const pickColor = (): void => {
    const Ctor = (window as unknown as {
      EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> }
    }).EyeDropper
    if (!Ctor) {
      setNotice('当前环境不支持吸管取色')
      return
    }
    void run(async () => {
      const picked = await new Ctor().open()
      await window.personWorkbench.clipboard.writeText(picked.sRGBHex)
      setNotice(`已复制 ${picked.sRGBHex}`)
    })
  }

  const run = useCallback(async (task: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await task()
    } catch (failure) {
      setNotice(errorText(failure))
    } finally {
      setBusy(false)
    }
  }, [busy])

  const openFolder = (): void => {
    if (!root) return
    void run(async () => {
      // 打开的是目录而不是文件，走 openFolder；用 openPath 会被「只能打开文件」拦掉。
      await window.personWorkbench.devWorkbench.openFolder(root, root)
    })
  }

  const refresh = (): void => {
    void run(async () => {
      await load()
      setNotice('已刷新')
    })
  }

  const createScreen = (): void => {
    const targetRoot = root
    if (!targetRoot) return
    void run(async () => {
      const created = await window.personWorkbench.devWorkbench.request<{
        ok: boolean
        file?: string
        origin?: string
      }>('/design/new', 'POST', { root: targetRoot, kind: newKind })
      if (rootRef.current !== targetRoot) return
      await load()
      if (rootRef.current !== targetRoot) return
      if (created?.file) {
        const normalized = created.file.split('\\').join('/')
        const normalizedRoot = targetRoot.split('\\').join('/').replace(/\/+$/, '')
        if (normalized.startsWith(normalizedRoot)) {
          setSelectedRel(normalized.slice(normalizedRoot.length).replace(/^\/+/, ''))
        }
      }
      setNotice('已新建设计屏')
    })
  }

  const takeSnapshot = (): void => {
    if (!root) return
    void run(async () => {
      await window.personWorkbench.devWorkbench.request('/design/snapshot', 'POST', {
        root,
        label: '手动快照',
      })
      await load()
      setNotice('已保存版本')
    })
  }

  const restoreVersion = (): void => {
    if (!root || !versionId) return
    if (!window.confirm('恢复这一版会覆盖当前 design/ 文件，继续？')) return
    void run(async () => {
      const result = await window.personWorkbench.devWorkbench.request<{
        ok: boolean
        restored: { count: number; total: number; failed: { rel: string; reason: string }[] }
      }>('/design/restore', 'POST', {
        root,
        id: versionId,
      })
      await load()
      const restored = result?.restored
      if (!restored) {
        setNotice('恢复结果未知，请刷新版本列表确认')
        return
      }
      if (restored.failed.length) {
        const first = restored.failed[0]
        setNotice(
          `已恢复 ${restored.count}/${restored.total} 个文件，${restored.failed.length} 个失败：${first.rel}（${first.reason}）`,
        )
        return
      }
      setNotice(`已恢复版本（${restored.count} 个文件）`)
    })
  }


  const exportImage = (): void => {
    if (!state?.origin || !state.files.length) return
    const target = state.files.find(file => file.rel === selectedRel) ?? state.files[0]
    void run(async () => {
      const url = `${state.origin}/${target.rel.split('/').map(encodeURIComponent).join('/')}`
      const result = await window.personWorkbench.design.exportImage({
        url,
        root: state.root,
        rel: target.rel,
        width: target.width,
        height: target.height,
      })
      // 用户在选目录时点了取消，不当成错误。
      if (!result) {
        setNotice('已取消导出')
        return
      }
      await window.personWorkbench.clipboard.writeText(result.path).catch(() => undefined)
      setNotice(`已导出 ${result.name} 到 ${result.dir}，路径已复制`)
    })
  }

  const startShare = (): void => {
    if (!root) return
    const file = state?.files.find(item => item.rel === selectedRel)?.rel ?? state?.files[0]?.rel ?? ''
    setShareBusy(true)
    window.personWorkbench.devWorkbench
      .request<DesignShareState>('/design/share', 'POST', { root, enabled: true, file })
      .then((next) => {
        setShare(next)
        if (!next?.on) setNotice('没有可用的局域网地址')
      })
      .catch((failure) => setNotice(errorText(failure)))
      .finally(() => setShareBusy(false))
  }

  const stopShare = (): void => {
    if (!root) return
    setShareBusy(true)
    window.personWorkbench.devWorkbench
      .request<DesignShareState>('/design/share', 'POST', { root, enabled: false })
      .then((next) => {
        setShare(next)
        setNotice('已停止手机预览')
      })
      .catch((failure) => setNotice(errorText(failure)))
      .finally(() => setShareBusy(false))
  }

  const copyShareUrl = (): void => {
    if (!share?.url) return
    void window.personWorkbench.clipboard
      .writeText(share.url)
      .then(() => setNotice('已复制预览地址'))
      .catch(() => setNotice('复制失败'))
  }

  const openSource = (rel: string): void => {
    const targetRoot = root
    if (!targetRoot) return
    void run(async () => {
      const file = await window.personWorkbench.devWorkbench.request<DesignSourceFile>(
        '/design/file',
        'POST',
        { root: targetRoot, rel },
      )
      if (rootRef.current !== targetRoot) return
      if (!file?.ok) throw new Error('读取源码失败')
      setEditor({ rel: file.rel, text: file.text, original: file.text, version: file.version, saving: false })
    })
  }

  const saveSource = (): void => {
    const targetRoot = root
    if (!targetRoot || !editor) return
    const rel = editor.rel
    const body = editor.text
    const version = editor.version
    setEditor(current => (current ? { ...current, saving: true } : current))
    window.personWorkbench.devWorkbench
      .request<{ ok: boolean; rel: string; version: string }>('/design/save', 'POST', {
        root: targetRoot,
        rel,
        text: body,
        version,
      })
      .then(async (saved) => {
        if (rootRef.current !== targetRoot) return
        // 保存期间用户可能继续输入；original 只能记“这次实际写下去的内容”，
        // 不能直接拿 current.text，否则请求过程中新敲的字会被当成已保存。
        setEditor(current =>
          current && current.rel === rel
            ? { ...current, saving: false, original: body, version: saved?.version ?? version }
            : current,
        )
        await load()
        setNotice(`已保存 ${saved?.rel ?? rel}`)
      })
      .catch((failure) => {
        if (rootRef.current !== targetRoot) return
        setEditor(current => (current && current.rel === rel ? { ...current, saving: false } : current))
        setNotice(errorText(failure))
      })
  }

  const closeEditor = (): void => {
    if (editor && editor.text !== editor.original && !window.confirm('源码还有未保存的修改，关闭？')) return
    setEditor(null)
  }

  const uploadAssets = (files: File[]): void => {
    if (!root || !files.length) return
    void run(async () => {
      let count = 0
      let firstFailure = ''
      for (const file of files) {
        try {
          const data = bytesToBase64(await file.arrayBuffer())
          const result = await window.personWorkbench.devWorkbench.request<DesignAssetUploadResult>(
            '/design/upload',
            'POST',
            { root, name: file.name, data },
          )
          if (result?.ok) count += 1
        } catch (failure) {
          if (!firstFailure) firstFailure = `${file.name}: ${errorText(failure)}`
        }
      }
      await load()
      setNotice(firstFailure ? `上传 ${count} 个，失败：${firstFailure}` : `已上传 ${count} 个素材`)
    })
  }

  const deleteAsset = (asset: DesignAsset): void => {
    const targetRoot = root
    if (!targetRoot) return
    if (!window.confirm(`把 ${asset.rel} 移到 design/.trash/？`)) return
    void run(async () => {
      await window.personWorkbench.devWorkbench.request('/design/trash', 'POST', { root: targetRoot, rel: asset.rel })
      if (rootRef.current !== targetRoot) return
      await load()
      setNotice('已移到回收站')
    })
  }

  const copyVariable = (variable: DesignVariable): void => {
    const name = variable.name.startsWith('--') ? variable.name : `--${variable.name}`
    void window.personWorkbench.clipboard
      .writeText(`${name}: ${variable.value};`)
      .then(() => setNotice(`已复制 ${name}`))
      .catch(() => setNotice('复制失败'))
  }

  const copyAsset = (asset: DesignAsset): void => {
    void window.personWorkbench.clipboard
      .writeText(asset.rel)
      .then(() => setNotice(`已复制 ${asset.rel}`))
      .catch(() => setNotice('复制失败'))
  }

  const insertAsset = (asset: DesignAsset): void => {
    if (!state) return
    void run(async () => {
      const inserted = await onHandoff(`参考设计素材：${asset.rel}（设计目录：${state.root}）`)
      setNotice(inserted ? '已插入素材引用' : '已复制到剪贴板')
    })
  }

  /** 点连线或连线列表时把目标屏选中并移到视口中央，避免长画布上找不到。 */
  const focusScreen = (rel: string): void => {
    setSelectedRel(rel)
    const card = cardsRef.current.get(rel)
    if (!card) return
    centerOn({
      x: card.offsetLeft,
      y: card.offsetTop,
      width: card.offsetWidth,
      height: card.offsetHeight,
    })
  }


  const toggleDemo = (): void => {
    if (demo) {
      setDemo(null)
      return
    }
    if (!state?.files.length) return
    setDemo({ stack: [selectedRel ?? state.files[0].rel], dir: 1 })
  }

  const focusFile = state?.files.find(file => file.rel === focusRel) ?? null
  const sideLinks = state && linksFocus
    ? state.links.filter(link => link.from === linksFocus || link.to === linksFocus)
    : []
  const devOptions = [devRoot, linkedDevRoot].filter((value, index, list): value is string => (
    Boolean(value) && list.indexOf(value) === index
  ))
  const submitDesignProject = async (): Promise<void> => {
    const name = projectDraft.trim()
    if (!name || !onCreateProject || projectBusy) return
    setProjectBusy(true)
    try {
      const created = await onCreateProject(name, null)
      if (created) {
        setCreatingProject(false)
        setProjectDraft('')
      }
    } finally {
      setProjectBusy(false)
    }
  }

  return (
    <section className="pane pane-design">
      <div className="design-toolbar">
        <div className="design-toolbar-row">
          <div className="design-title">
            <strong>设计工作台</strong>
            {projects.length ? (
              <select
                className="design-project-select"
                value={root ?? ''}
                onChange={(event) => onSelectProject?.(event.target.value)}
                aria-label="切换设计项目"
                title="设计工作台独立管理自己的设计项目"
              >
                {projects.map(item => (
                  <option key={item.root} value={item.root}>{item.name}</option>
                ))}
              </select>
            ) : <span className="design-project">还没有设计项目</span>}
            {creatingProject ? (
              <span className="design-project-create">
                <input
                  className="finput"
                  autoFocus
                  value={projectDraft}
                  placeholder="设计项目名称"
                  aria-label="设计项目名称"
                  onChange={(event) => setProjectDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void submitDesignProject()
                    if (event.key === 'Escape') { setCreatingProject(false); setProjectDraft('') }
                  }}
                />
                <button type="button" className="primary" disabled={projectBusy || !projectDraft.trim()} onClick={() => void submitDesignProject()}>
                  {projectBusy ? '创建中…' : '创建'}
                </button>
                <button type="button" onClick={() => { setCreatingProject(false); setProjectDraft('') }}>取消</button>
              </span>
            ) : (
              <>
                <button type="button" onClick={() => setCreatingProject(true)} disabled={!onCreateProject}>
                  新建设计
                </button>
                <button type="button" onClick={() => void openDesignFolder?.()} disabled={!openDesignFolder}>
                  打开设计目录
                </button>
              </>
            )}
            {root && !creatingProject ? (
              <span className="design-link" title="设计工作台可独立使用，也可选一个开发项目作为默认交接对象">
                <span>关联开发</span>
                <select
                  value={linkedDevRoot ?? ''}
                  onChange={(event) => void onLinkDev?.(event.target.value || null)}
                  disabled={!onLinkDev}
                  aria-label="关联开发项目"
                >
                  <option value="">未关联</option>
                  {devOptions.map(option => (
                    <option key={option} value={option}>{option.split(/[\\/]/).filter(Boolean).pop() ?? option}</option>
                  ))}
                </select>
                {onRemoveProject ? (
                  <button
                    type="button"
                    className="ghost"
                    title="从设计列表移除（不删除磁盘文件）"
                    onClick={() => {
                      if (window.confirm('从设计列表移除这个项目？磁盘文件会保留。')) onRemoveProject(root)
                    }}
                  >
                    移除
                  </button>
                ) : null}
              </span>
            ) : null}
          </div>
          <span className="design-root" title={root ?? ''}>{root ?? '未选择设计项目'}</span>
        </div>
        <div className="design-toolbar-row design-toolbar-row-tools">
          <div className="design-actions">
            <button type="button" onClick={openFolder} disabled={!root || busy} title="在资源管理器中打开 design 目录">
              打开目录
            </button>
            <button type="button" onClick={refresh} disabled={!root || busy || loading} title="重新读取设计文件">
              刷新
            </button>

            <button
              type="button"
              className={textMode ? 'primary' : ''}
              onClick={() => applyTextMode(!textMode)}
              disabled={!state?.files.length || busy}
              title="点页面里的文字直接改，改完自动保存（Ctrl/⌘ + Enter 提前保存，Esc 取消）"
            >
              改字
            </button>
            <button
              type="button"
              onClick={pickColor}
              disabled={!state?.files.length || busy}
              title="用系统吸管取屏幕上任意颜色，复制十六进制"
            >
              取色
            </button>

            <button type="button" onClick={takeSnapshot} disabled={!root || busy} title="保存当前 design 目录快照">
              快照
            </button>
            <button
              type="button"
              onClick={exportImage}
              disabled={!state?.files.length || busy || loading}
              title="把选中屏导出为 PNG；第一次会让你选目录，之后都导到那个目录"
            >
              导出
            </button>
            <button
              type="button"
              className={shareOpen ? 'primary' : ''}
              onClick={() => {
                if (shareOpen) {
                  // 关面板就等于结束手机预览，避免二维码收起来、服务还在局域网开着。
                  setShareOpen(false)
                  if (share?.on) stopShare()
                  return
                }
                setShareOpen(true)
                if (!share?.on) startShare()
              }}
              disabled={!state?.files.length || busy}
              title="在局域网开手机预览，扫码查看"
            >
              手机
            </button>
            <button
              type="button"
              className={demo ? 'primary' : ''}
              onClick={toggleDemo}
              disabled={!state?.files.length || busy}
              title="全屏演示：点页面里跳到别的屏的按钮可切换，Esc 返回"
            >
              演示
            </button>
            <select
              value={versionId}
              onChange={(event) => setVersionId(event.target.value)}
              disabled={!state?.versions.length || busy}
              title="选择版本"
            >
              {state?.versions.length ? state.versions.map(version => (
                <option key={version.id} value={version.id}>
                  {version.label} · {new Date(version.at).toLocaleString()}
                </option>
              )) : <option value="">无版本</option>}
            </select>
            <button type="button" onClick={restoreVersion} disabled={!versionId || busy} title="恢复选中的版本">
              恢复
            </button>

          </div>
          {notice ? <span className="design-notice">{notice}</span> : null}
        </div>
      </div>

      {!root ? (
        <div className="design-empty">
          <strong>新建设计项目，或打开已有设计目录</strong>
          <span>设计工作台可以完全独立使用，不依赖开发项目。也可以在设计完成后交给别人开发。</span>
          <div className="design-empty-actions">
            <button type="button" className="primary" onClick={() => setCreatingProject(true)} disabled={!onCreateProject}>新建设计项目</button>
            <button type="button" onClick={() => void openDesignFolder?.()} disabled={!openDesignFolder}>打开设计目录</button>
          </div>
          {creatingProject ? (
            <div className="design-project-create">
              <input
                className="finput"
                autoFocus
                value={projectDraft}
                placeholder="设计项目名称"
                aria-label="设计项目名称"
                onChange={(event) => setProjectDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submitDesignProject()
                  if (event.key === 'Escape') { setCreatingProject(false); setProjectDraft('') }
                }}
              />
              <button type="button" className="primary" disabled={projectBusy || !projectDraft.trim()} onClick={() => void submitDesignProject()}>
                {projectBusy ? '创建中…' : '创建'}
              </button>
            </div>
          ) : null}
        </div>
      ) : error ? (
        <div className="design-empty is-error">
          <strong>设计工作台加载失败</strong>
          <span>{error}</span>
          <button type="button" onClick={refresh} disabled={busy}>重试</button>
        </div>
      ) : loading && !state ? (
        <div className="design-empty"><span>正在读取设计文件…</span></div>
      ) : !state?.files.length ? (
        <div className="design-empty">
          <strong>还没有设计稿</strong>
          <div className="design-empty-actions">
            <select
              value={newKind}
              onChange={(event) => setNewKind(event.target.value as DesignKind)}
              disabled={busy}
              title="新建设计屏的尺寸类型"
            >
              {Object.entries(DESIGN_KIND_LABELS).map(([kind, label]) => (
                <option key={kind} value={kind}>{label}</option>
              ))}
            </select>
            <button type="button" className="primary" onClick={createScreen} disabled={busy}>新建设计屏</button>
          </div>
        </div>
      ) : (
        <div className="design-body">
          <div
            className={`design-canvas${grid ? '' : ' is-gridless'}${panning ? ' is-panning' : ''}`}
            ref={canvasRef}
            style={{
              backgroundSize: `${24 * cam.z}px ${24 * cam.z}px`,
              backgroundPosition: `${cam.x}px ${cam.y}px`,
            }}
            {...canvasBind}
          >
            <div
              className="design-world"
              ref={worldRef}
              style={{
                // 画布世界固定按 4 列排：跟视口等宽时只有 2 列，屏一多就整块又窄又长，全览缩到看不清。
                width: Math.max(1500, canvasSize.width || 0),
                transform: `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.z})`,
              }}
            >
            {arrows.length ? (
              <svg
                className="design-links"
                width={linkSize.width}
                height={linkSize.height}
                aria-hidden="true"
                // 线宽跟着缩放倒数给：缩小时线不跟着变细到看不见，放大时也不会糊成一条带。
                style={{ '--design-link-w': `${round1(2 / (cam.z || 1))}px` } as React.CSSProperties}
              >
                <defs>
                  <marker
                    id="design-link-tip"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    markerUnits="strokeWidth"
                    orient="auto"
                  >
                    <path d="M0 0L10 5L0 10Z" fill={DESIGN_LINK_COLOR} />
                  </marker>
                  <marker
                    id="design-link-tip-soft"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    markerUnits="strokeWidth"
                    orient="auto"
                  >
                    <path d="M0 0L10 5L0 10Z" fill={DESIGN_LINK_SOFT} />
                  </marker>
                </defs>
                {arrows.map(arrow => {
                  // 选中某屏时，和它无关的线降权：既看得见整体流程，又突出当前这屏的进出关系。
                  const dim = Boolean(selectedRel) && arrow.from !== selectedRel && arrow.to !== selectedRel
                  return (
                    <g key={arrow.key} className={`design-link${arrow.page ? ' is-page' : ''}${dim ? ' is-dim' : ''}`}>
                      <path
                        className="design-link-path"
                        d={arrow.d}
                        markerEnd={`url(#${arrow.page ? 'design-link-tip' : 'design-link-tip-soft'})`}
                        onClick={() => focusScreen(arrow.to)}
                      >
                        <title>{`${arrow.from} → ${arrow.to}（点击定位目标屏）`}</title>
                      </path>
                      <circle
                        className="design-link-dot"
                        cx={arrow.sx}
                        cy={arrow.sy}
                        r={round1(4.5 / (cam.z || 1))}
                      />
                    </g>
                  )
                })}
              </svg>
            ) : null}
            {state.files.map((file, index) => (
              <ScreenCard
                key={file.rel}
                file={file}
                index={index + 1}
                origin={state.origin}
                changeKey={changeKey}
                selected={file.rel === selectedRel}
                live={liveRef.current.has(file.rel) || file.rel === selectedRel}
                onSelect={() => {
                  setSelectedRel(file.rel)
                  setLinksFocus(file.rel)
                }}
                register={(element) => {
                  if (element) iframesRef.current.set(file.rel, element)
                  else iframesRef.current.delete(file.rel)
                }}
                registerCard={(element) => {
                  if (element) cardsRef.current.set(file.rel, element)
                  else cardsRef.current.delete(file.rel)
                }}
                onEdit={() => openSource(file.rel)}
                onFocus={() => setFocusRel(file.rel)}
                shielding={!textMode}
                onLoad={(element) => {
                  if (textMode) {
                    element.contentWindow?.postMessage(
                      { source: 'pw-design-host', type: 'text', enabled: true },
                      state.origin,
                    )
                  }
                }}
              />
            ))}
            </div>
            <DesignZoomBar
              zoom={cam.z}
              grid={grid}
              onToggleGrid={() => setGrid(value => !value)}
              onZoomIn={() => zoomBy(1.25)}
              onZoomOut={() => zoomBy(0.8)}
              onFit={fitZoom}
              onReset={resetZoom}
            />
          </div>
          <aside className="design-side">
            {shareOpen ? (
              <DesignShareCard
                share={share}
                busy={shareBusy}
                onStart={startShare}
                onStop={stopShare}
                onCopy={copyShareUrl}
                onClose={() => setShareOpen(false)}
              />
            ) : null}

            <section className="design-side-section">
              <h3>连线</h3>
              {sideLinks.length ? (
                <div className="design-link-list">
                  {sideLinks.map(link => (
                    <button
                      key={`${link.from}>${link.to}`}
                      type="button"
                      className={link.to === selectedRel ? 'is-active' : ''}
                      onClick={() => focusScreen(link.to)}
                      title="点击定位目标屏"
                    >
                      <span>{link.from.split('/').pop()}</span>
                      <small>→</small>
                      <span>{link.to.split('/').pop()}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="design-muted">{state.links.length ? '选中一屏后显示它的连线' : '页面之间还没有链接'}</p>
              )}
            </section>
            <DesignAssetList
              origin={state.origin}
              assets={state.assets}
              busy={busy}
              onCopy={copyAsset}
              onInsert={insertAsset}
              onUpload={uploadAssets}
              onDelete={deleteAsset}
            />
            <section className="design-side-section">
              <h3>设计变量</h3>
              {state.variables.length ? (
                <div className="design-vars">
                  {state.variables.map((variable) => (
                    <button
                      key={`${variable.file}:${variable.name}`}
                      type="button"
                      onClick={() => copyVariable(variable)}
                      title={`${variable.file} · 点击复制`}
                    >
                      <span>{variable.name}</span>
                      <code>{variable.value}</code>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="design-muted">tokens.css 里还没有变量</p>
              )}
            </section>
            <section className="design-side-section">
              <h3>版本</h3>
              {state.versions.length ? (
                <div className="design-versions">
                  {state.versions.map((version: DesignVersion) => (
                    <button
                      key={version.id}
                      type="button"
                      className={version.id === versionId ? 'is-active' : ''}
                      onClick={() => setVersionId(version.id)}
                    >
                      <span>{version.label}</span>
                      <small>{new Date(version.at).toLocaleString()}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="design-muted">还没有版本</p>
              )}
            </section>
          </aside>
          {demo && demoFile && state ? (
            <div className="design-demo">
              <div className="design-demo-bar">
                <button
                  type="button"
                  onClick={() => setDemo(current => (
                    current && current.stack.length > 1
                      ? { stack: current.stack.slice(0, -1), dir: -1 }
                      : current
                  ))}
                  disabled={demo.stack.length <= 1}
                  title="回到上一屏（Esc）"
                >
                  返回
                </button>
                <span className="design-demo-name">{demoFile.name}</span>
                <span className="design-demo-count">{demo.stack.length} 屏</span>
                <button type="button" onClick={() => setDemo(null)} title="退出演示">
                  退出
                </button>
              </div>
              <div className="design-demo-stage" ref={demoStageRef}>
                <div
                  className={`design-demo-device is-${demo.dir > 0 ? 'forward' : 'back'}`}
                  key={`${demoFile.rel}:${demo.stack.length}`}
                  style={{
                    width: Math.round(demoFile.width * demoScale),
                    height: Math.round(demoFile.height * demoScale),
                  }}
                >
                  <iframe
                    title={demoFile.title || demoFile.name}
                    src={`${state.origin}/${encodeURI(demoFile.rel)}?demo=${changeKey}`}
                    loading="eager"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                    style={{
                      width: demoFile.width,
                      height: demoFile.height,
                      transform: `scale(${demoScale})`,
                      transformOrigin: 'top left',
                    }}
                    onLoad={(event) => {
                      event.currentTarget.contentWindow?.postMessage(
                        { source: 'pw-design-host', type: 'demo', enabled: true },
                        state.origin,
                      )
                    }}
                  />
                </div>
              </div>
            </div>
          ) : null}
          {focusFile && state ? (
            <DesignFocusView
              key={focusFile.rel}
              file={focusFile}
              origin={state.origin}
              changeKey={changeKey}
              onEdit={() => openSource(focusFile.rel)}
              onClose={() => setFocusRel(null)}
            />
          ) : null}
        </div>
      )}
      {editor ? (
        <DesignSourceEditor
          rel={editor.rel}
          text={editor.text}
          saving={editor.saving}
          onChange={(value) => setEditor(current => (current ? { ...current, text: value } : current))}
          onSave={saveSource}
          onClose={closeEditor}
        />
      ) : null}
    </section>
  )
}
