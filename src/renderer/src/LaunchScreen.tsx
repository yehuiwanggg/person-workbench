import { useEffect, useRef, type ReactElement } from 'react'
import './launch.css'

interface LaunchScreenProps {
  progress: number
  label: string
  detail: string
  error?: string | null
  leaving?: boolean
  port?: number | null
  onRetry?: () => void
}

const BASE = { x1: -3.9, x2: 3.9, y1: -2.9, y2: 2.9 }
const PANELS = [
  { id: 'files', x: -3.15, y: -1.7, w: 1.9, d: 0.12, h: 2.05, start: 0.95 },
  { id: 'preview', x: -0.95, y: 0.15, w: 2.55, d: 0.12, h: 2.35, start: 1.55 },
  { id: 'chat', x: 1.85, y: -1.15, w: 1.75, d: 0.12, h: 2.0, start: 2.1 },
] as const

const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v))
const smooth = (a: number, b: number, t: number): number => {
  const v = clamp((t - a) / (b - a))
  return v * v * (3 - 2 * v)
}
const easeOut = (v: number): number => 1 - Math.pow(1 - clamp(v), 3)
const lerp = (a: number, b: number, v: number): number => a + (b - a) * v

type Point = { x: number; y: number }
type Panel = (typeof PANELS)[number]

function drawScene(canvas: HTMLCanvasElement, progress: number, now = 0): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const width = window.innerWidth
  const height = window.innerHeight
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const unit = Math.min(width / 21, height / 13)
  const cx = width * 0.5
  const cy = height * 0.49
  // 0.45 让底板在 0% 时已经有一半轮廓；最后 100% 正好落在 5.1s 的终态。
  const t = 0.45 + clamp(progress / 100) * 4.65

  const iso = (x: number, y: number, z = 0): Point => ({
    x: cx + (x - y) * 0.8660254 * unit,
    y: cy + (x + y) * 0.5 * unit - z * unit,
  })

  const poly = (points: Point[], fill: string | CanvasGradient | null, stroke: string | CanvasGradient | null, lineWidth = 1): void => {
    if (!points.length) return
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y)
    ctx.closePath()
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill()
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = lineWidth
      ctx.stroke()
    }
  }

  const line = (a: Point, b: Point, stroke: string | CanvasGradient, lineWidth = 1, dash: number[] | null = null): void => {
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.strokeStyle = stroke
    ctx.lineWidth = lineWidth
    if (dash) ctx.setLineDash(dash)
    ctx.stroke()
    if (dash) ctx.setLineDash([])
  }

  const panelPoint = (p: Panel, u: number, v: number): Point => iso(p.x + u, p.y + p.d, v)
  const panelTop = (p: Panel): Point => iso(p.x + p.w / 2, p.y + p.d / 2, p.h)

  const drawBase = (): void => {
    const reveal = easeOut(clamp((t - 0.1) / 1.15))
    if (reveal <= 0) return
    const fade = smooth(0.1, 0.9, t)
    const inset = 0.12
    const outer = [iso(BASE.x1, BASE.y1, 0), iso(BASE.x2, BASE.y1, 0), iso(BASE.x2, BASE.y2, 0), iso(BASE.x1, BASE.y2, 0)]
    const inner = [
      iso(BASE.x1 + inset, BASE.y1 + inset, 0),
      iso(BASE.x2 - inset, BASE.y1 + inset, 0),
      iso(BASE.x2 - inset, BASE.y2 - inset, 0),
      iso(BASE.x1 + inset, BASE.y2 - inset, 0),
    ]

    ctx.save()
    ctx.globalAlpha = fade
    poly(outer, 'rgba(234,238,230,0.72)', `rgba(35,63,48,${0.24 * reveal})`, 1)
    poly(inner, 'rgba(255,255,255,0.62)', null)

    ctx.save()
    ctx.beginPath()
    ctx.moveTo(inner[0].x, inner[0].y)
    for (let i = 1; i < inner.length; i += 1) ctx.lineTo(inner[i].x, inner[i].y)
    ctx.closePath()
    ctx.clip()
    for (let x = -3.6; x <= 3.6; x += 0.6) {
      const a = iso(x, BASE.y1 + 0.22, 0)
      const b = iso(x, BASE.y2 - 0.22, 0)
      const m = lerp(0.5, 1, reveal)
      line(
        { x: lerp(a.x, b.x, 0.5 - 0.5 * m), y: lerp(a.y, b.y, 0.5 - 0.5 * m) },
        { x: lerp(a.x, b.x, 0.5 + 0.5 * m), y: lerp(a.y, b.y, 0.5 + 0.5 * m) },
        `rgba(35,63,48,${0.075 * reveal})`,
        1,
      )
    }
    for (let y = -2.6; y <= 2.6; y += 0.6) {
      const a = iso(BASE.x1 + 0.22, y, 0)
      const b = iso(BASE.x2 - 0.22, y, 0)
      const m = lerp(0.5, 1, reveal)
      line(
        { x: lerp(a.x, b.x, 0.5 - 0.5 * m), y: lerp(a.y, b.y, 0.5 - 0.5 * m) },
        { x: lerp(a.x, b.x, 0.5 + 0.5 * m), y: lerp(a.y, b.y, 0.5 + 0.5 * m) },
        `rgba(35,63,48,${0.06 * reveal})`,
        1,
      )
    }
    ctx.restore()

    outer.forEach((corner) => {
      const dx = cx - corner.x
      const dy = cy - corner.y
      const mag = Math.hypot(dx, dy) || 1
      line(corner, { x: corner.x + (dx / mag) * 12, y: corner.y + (dy / mag) * 12 }, `rgba(109,170,222,${0.3 * reveal})`, 1)
    })

    // 引擎启动经常有几秒没新事件；让底板有一道缓慢的巡检光，避免画面看起来卡死。
    if (progress < 100) {
      const sweep = (now % 4200) / 4200
      const sx = lerp(BASE.x1 + 0.15, BASE.x2 - 0.15, sweep)
      const sa = iso(sx, BASE.y1 + 0.25, 0)
      const sb = iso(sx, BASE.y2 - 0.25, 0)
      const sweepGrad = ctx.createLinearGradient(sa.x, sa.y, sb.x, sb.y)
      sweepGrad.addColorStop(0, 'rgba(109,170,222,0)')
      sweepGrad.addColorStop(0.5, 'rgba(109,170,222,0.11)')
      sweepGrad.addColorStop(1, 'rgba(109,170,222,0)')
      line(sa, sb, sweepGrad, 14)
    }

    const scan = smooth(2.35, 4.15, t)
    if (scan > 0 && scan < 1) {
      const sx = lerp(BASE.x1, BASE.x2, scan)
      const a = iso(sx, BASE.y1 + 0.2, 0)
      const b = iso(sx, BASE.y2 - 0.2, 0)
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
      grad.addColorStop(0, 'rgba(109,170,222,0)')
      grad.addColorStop(0.5, 'rgba(109,170,222,0.55)')
      grad.addColorStop(1, 'rgba(109,170,222,0)')
      line(a, b, grad, 1)
    }
    ctx.restore()
  }

  const drawFilesDetail = (p: Panel, h: number): void => {
    const u0 = p.w * 0.18
    const u1 = p.w * 0.84
    const rows = [0.7, 0.61, 0.52, 0.43, 0.34]
    rows.forEach((v, i) => {
      const y = h * v
      if (i === 1) {
        poly(
          [
            panelPoint(p, u0 - 0.07, y + 0.055),
            panelPoint(p, u1 + 0.02, y + 0.055),
            panelPoint(p, u1 + 0.02, y - 0.055),
            panelPoint(p, u0 - 0.07, y - 0.055),
          ],
          'rgba(109,170,222,0.075)',
          null,
        )
      }
      const dot = panelPoint(p, u0, y)
      ctx.beginPath()
      ctx.arc(dot.x, dot.y, 1.5, 0, Math.PI * 2)
      ctx.fillStyle = i === 1 ? 'rgba(109,170,222,0.65)' : 'rgba(35,63,48,0.28)'
      ctx.fill()
      const a = panelPoint(p, u0 + 0.14, y)
      const b = panelPoint(p, u1 - (i % 2) * p.w * 0.1, y)
      line(a, b, i === 1 ? 'rgba(109,170,222,0.4)' : 'rgba(35,63,48,0.18)', 1)
    })
  }

  const drawPreviewDetail = (p: Panel, h: number): void => {
    const a = panelPoint(p, p.w * 0.16, h * 0.82)
    const b = panelPoint(p, p.w * 0.84, h * 0.82)
    const c = panelPoint(p, p.w * 0.84, h * 0.26)
    const d = panelPoint(p, p.w * 0.16, h * 0.26)
    poly([a, b, c, d], 'rgba(237,241,234,0.78)', 'rgba(35,63,48,0.16)', 1)
    // 播放键画在面板平面上（和面板内容同一套等轴测坐标），并居中在预览区中心。
    const cu = p.w * 0.5
    const cv = h * 0.54
    const tr = 0.18
    const tA = panelPoint(p, cu - tr * 0.45, cv - tr * 0.7)
    const tB = panelPoint(p, cu + tr * 0.8, cv)
    const tC = panelPoint(p, cu - tr * 0.45, cv + tr * 0.7)
    ctx.beginPath()
    ctx.moveTo(tA.x, tA.y)
    ctx.lineTo(tB.x, tB.y)
    ctx.lineTo(tC.x, tC.y)
    ctx.closePath()
    ctx.fillStyle = 'rgba(109,170,222,0.7)'
    ctx.fill()
    const p0 = panelPoint(p, p.w * 0.18, h * 0.18)
    const p1 = panelPoint(p, p.w * 0.7, h * 0.18)
    line(p0, p1, 'rgba(35,63,48,0.12)', 2)
    line(p0, panelPoint(p, p.w * 0.55, h * 0.18), 'rgba(109,170,222,0.68)', 2)
  }

  const bubble = (p: Panel, u0: number, u1: number, v0: number, v1: number, right = false): void => {
    poly(
      [panelPoint(p, u0, v1), panelPoint(p, u1, v1), panelPoint(p, u1, v0), panelPoint(p, u0, v0)],
      right ? 'rgba(109,170,222,0.07)' : 'rgba(35,63,48,0.045)',
      'rgba(35,63,48,0.14)',
      1,
    )
  }

  const drawChatDetail = (p: Panel, h: number): void => {
    bubble(p, p.w * 0.16, p.w * 0.74, h * 0.64, h * 0.72)
    bubble(p, p.w * 0.34, p.w * 0.84, h * 0.49, h * 0.57, true)
    bubble(p, p.w * 0.16, p.w * 0.64, h * 0.34, h * 0.42)
    poly(
      [
        panelPoint(p, p.w * 0.16, h * 0.19),
        panelPoint(p, p.w * 0.84, h * 0.19),
        panelPoint(p, p.w * 0.84, h * 0.12),
        panelPoint(p, p.w * 0.16, h * 0.12),
      ],
      'rgba(255,255,255,0.72)',
      'rgba(35,63,48,0.16)',
      1,
    )
    const dot = panelPoint(p, p.w * 0.78, h * 0.155)
    ctx.beginPath()
    ctx.arc(dot.x, dot.y, 1.6, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(189,117,64,0.8)'
    ctx.fill()
  }

  const drawPanel = (p: Panel): void => {
    const raw = clamp((t - p.start) / 0.95)
    if (raw <= 0) return
    const rise = easeOut(raw)
    const h = p.h * rise
    const scanX = lerp(BASE.x1, BASE.x2, smooth(2.35, 4.15, t))
    const beam = Math.exp(-((p.x + p.w / 2 - scanX) ** 2) / 0.28) * (t > 2.2 && t < 4.3 ? 1 : 0)
    const ready = smooth(4.8, 5.5, t)
    // 等待引擎时让面板边缘有极轻的呼吸，避免低进度阶段完全静止。
    const pulse = 0.5 + 0.5 * Math.sin(now / 720 + p.start * 3)
    const idlePulse = (1 - ready) * pulse * 0.09
    const glow = clamp(beam * 0.65 + ready * 0.45 + idlePulse)

    const foot = [iso(p.x, p.y, 0), iso(p.x + p.w, p.y, 0), iso(p.x + p.w, p.y + p.d, 0), iso(p.x, p.y + p.d, 0)]
    const front = [
      iso(p.x, p.y + p.d, 0),
      iso(p.x + p.w, p.y + p.d, 0),
      iso(p.x + p.w, p.y + p.d, h),
      iso(p.x, p.y + p.d, h),
    ]
    const right = [
      iso(p.x + p.w, p.y, 0),
      iso(p.x + p.w, p.y + p.d, 0),
      iso(p.x + p.w, p.y + p.d, h),
      iso(p.x + p.w, p.y, h),
    ]
    const top = [iso(p.x, p.y, h), iso(p.x + p.w, p.y, h), iso(p.x + p.w, p.y + p.d, h), iso(p.x, p.y + p.d, h)]

    ctx.save()
    poly(foot, 'rgba(31,58,45,0.14)', null)
    poly(right, 'rgba(255,255,255,0.74)', `rgba(35,63,48,${0.1 + glow * 0.12})`, 1)
    poly(top, 'rgba(255,255,255,0.94)', `rgba(35,63,48,${0.12 + glow * 0.14})`, 1)

    const grad = ctx.createLinearGradient(front[3].x, front[3].y, front[0].x, front[0].y)
    grad.addColorStop(0, 'rgba(255,255,255,0.98)')
    grad.addColorStop(1, 'rgba(247,249,244,0.98)')
    poly(front, grad, `rgba(109,170,222,${0.34 + glow * 0.36})`, 1.1)

    const detailAlpha = smooth(0.58, 0.96, rise)
    if (detailAlpha > 0.01) {
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(front[0].x, front[0].y)
      for (let i = 1; i < front.length; i += 1) ctx.lineTo(front[i].x, front[i].y)
      ctx.closePath()
      ctx.clip()
      ctx.globalAlpha = detailAlpha
      ctx.lineCap = 'round'
      if (p.id === 'files') drawFilesDetail(p, h)
      if (p.id === 'preview') drawPreviewDetail(p, h)
      if (p.id === 'chat') drawChatDetail(p, h)
      ctx.restore()
    }

    line(panelPoint(p, p.w * 0.08, h), panelPoint(p, p.w * 0.92, h), `rgba(189,117,64,${0.3 + glow * 0.24})`, 1)
    ctx.restore()
  }

  const drawWires = (): void => {
    const show = smooth(2.9, 3.9, t)
    if (show <= 0) return
    const points: Array<[Point, Point]> = [
      [panelTop(PANELS[0]), panelTop(PANELS[1])],
      [panelTop(PANELS[1]), panelTop(PANELS[2])],
    ]
    points.forEach(([a, b], i) => {
      const midX = (a.x + b.x) / 2
      const midY = Math.min(a.y, b.y) - 36 - i * 8
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.quadraticCurveTo(midX, midY, b.x, b.y)
      ctx.strokeStyle = `rgba(109,170,222,${0.45 * show})`
      ctx.lineWidth = 1
      ctx.setLineDash([2, 6])
      ctx.lineDashOffset = -t * 30
      ctx.stroke()
      ctx.setLineDash([])

      const q = (t * 0.22 + i * 0.33) % 1
      const x = (1 - q) * (1 - q) * a.x + 2 * (1 - q) * q * midX + q * q * b.x
      const y = (1 - q) * (1 - q) * a.y + 2 * (1 - q) * q * midY + q * q * b.y
      ctx.shadowColor = 'rgba(109,170,222,0.5)'
      ctx.shadowBlur = 8
      ctx.beginPath()
      ctx.arc(x, y, 2.1, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(109,170,222,${0.78 * show})`
      ctx.fill()
      ctx.shadowBlur = 0
    })
  }

  const traceRipple = (r: number): void => {
    ctx.beginPath()
    for (let k = 0; k <= 96; k += 1) {
      const angle = (k / 96) * Math.PI * 2
      const pt = iso(Math.cos(angle) * r, Math.sin(angle) * r * 0.72, 0)
      if (k === 0) ctx.moveTo(pt.x, pt.y)
      else ctx.lineTo(pt.x, pt.y)
    }
  }

  // 水波纹：一圈宽而淡的过渡带 + 细亮波峰 + 内侧波谷，向外扩散时逐渐化开。
  const drawRings = (): void => {
    const ready = smooth(4.1, 4.9, t)
    if (ready <= 0) return
    ctx.save()
    const inset = 0.14
    const innerBase = [
      iso(BASE.x1 + inset, BASE.y1 + inset, 0),
      iso(BASE.x2 - inset, BASE.y1 + inset, 0),
      iso(BASE.x2 - inset, BASE.y2 - inset, 0),
      iso(BASE.x1 + inset, BASE.y2 - inset, 0),
    ]
    ctx.beginPath()
    ctx.moveTo(innerBase[0].x, innerBase[0].y)
    for (let i = 1; i < innerBase.length; i += 1) ctx.lineTo(innerBase[i].x, innerBase[i].y)
    ctx.closePath()
    ctx.clip()
    ctx.globalCompositeOperation = 'lighter'
    const RINGS = 4
    for (let i = 0; i < RINGS; i += 1) {
      const q = ((t - 4.1) / 3.4 + i / RINGS) % 1
      const r = 1.0 + q * 3.0
      const fade = Math.pow(1 - q, 1.8) * ready

      // 水面外缘：宽而淡的过渡带
      traceRipple(r)
      ctx.strokeStyle = `rgba(150,198,236,${0.2 * fade})`
      ctx.lineWidth = 3.6
      ctx.stroke()

      // 波峰：细亮线 + 轻微辉光
      traceRipple(r)
      ctx.strokeStyle = `rgba(176,214,246,${0.72 * fade})`
      ctx.lineWidth = 1
      ctx.shadowColor = 'rgba(150,198,236,0.55)'
      ctx.shadowBlur = 8
      ctx.stroke()
      ctx.shadowBlur = 0

      // 波谷：略靠内的一条更淡的线，形成水波的来回
      traceRipple(r * 0.955)
      ctx.strokeStyle = `rgba(132,182,226,${0.26 * fade})`
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.restore()
  }

  drawBase()
  drawRings()
  ;[...PANELS].sort((a, b) => a.x + a.y - (b.x + b.y)).forEach(drawPanel)
  drawWires()
}

export function LaunchScreen(props: LaunchScreenProps): ReactElement {
  const { progress, label, detail, error, leaving, port, onRetry } = props
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      drawScene(canvas, progress)
      return
    }
    let raf = 0
    let last = 0
    const loop = (now: number): void => {
      // 30fps 足够表现巡检光，避免启动阶段无谓占满 GPU。
      if (now - last >= 32) {
        drawScene(canvas, progress, now)
        last = now
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [progress])

  const pct = Math.max(0, Math.min(100, Math.round(progress)))

  return (
    <div className={`launch-screen ${leaving ? 'is-leaving' : ''} ${error ? 'has-error' : ''}`}>
      <div className="launch-grid" aria-hidden="true" />
      <canvas ref={canvasRef} className="launch-scene" aria-hidden="true" />
      <div className="launch-vignette" aria-hidden="true" />
      <div className="launch-grain" aria-hidden="true" />
      <span className="launch-corner tl" aria-hidden="true" />
      <span className="launch-corner tr" aria-hidden="true" />
      <span className="launch-corner bl" aria-hidden="true" />
      <span className="launch-corner br" aria-hidden="true" />

      <header className="launch-brand">
        <span className="launch-mark" aria-hidden="true"><i /><i /></span>
        <span className="launch-brand-name">Person Workbench</span>
      </header>

      {error ? (
        <div className="launch-error" role="alert">
          <div className="launch-error-title">工作台启动失败</div>
          <div className="launch-error-detail">{error}</div>
          {onRetry ? (
            <button type="button" className="launch-retry" onClick={onRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      <footer className="launch-boot" aria-live="polite">
        <div className="launch-boot-top">
          <span className="launch-beacon" aria-hidden="true" />
          <span className="launch-phase">{label}</span>
          <span className="launch-step">{pct}%</span>
        </div>
        <div className="launch-track"><i style={{ width: `${pct}%` }} /></div>
        <div className="launch-meta">
          <span>{detail}</span>
          <span>{String(pct).padStart(2, '0')}</span>
        </div>
      </footer>

      <ol className="launch-telemetry" aria-label="启动状态">
        <li className={progress >= 18 ? 'on' : ''}><span>engine</span><span>{port ? `127.0.0.1:${port}` : 'spawn'}</span></li>
        <li className={progress >= 45 ? 'on' : ''}><span>token</span><span>ready</span></li>
        <li className={progress >= 78 ? 'on' : ''}><span>webview</span><span>dom-ready</span></li>
        <li className={progress >= 94 ? 'on' : ''}><span>plugin</span><span>ready</span></li>
      </ol>
    </div>
  )
}