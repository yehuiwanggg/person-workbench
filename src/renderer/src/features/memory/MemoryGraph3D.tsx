import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  BufferGeometry,
  LineSegments,
  PerspectiveCamera,
  Scene,
  Sprite,
  SpriteMaterial,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { MemoryGraph, MemoryGraphEdgeKind, MemoryGraphNode } from './memory-graph'
import { sameMemoryLayout } from './memory-layout'
import type { ProjectMemoryKind } from '../../../../shared/workbench'

interface MemoryGraph3DProps {
  graph: MemoryGraph
  selectedId: string | null
  visibleIds: ReadonlySet<string>
  highlightIds: ReadonlySet<string> | null
  kindLabels: Record<ProjectMemoryKind, string>
  reducedMotion: boolean
  onSelect: (id: string | null) => void
  onUnavailable: () => void
}

interface HoverState {
  id: string
  x: number
  y: number
}

interface GraphRuntime {
  THREE: typeof import('three')
  renderer: WebGLRenderer
  scene: Scene
  camera: PerspectiveCamera
  controls: OrbitControls
  nodeGeometry: BufferGeometry
  nodes: MemoryGraphNode[]
  nodeIndex: Map<string, number>
  edgeLines: Record<MemoryGraphEdgeKind, LineSegments>
  selection: Sprite
  selectionMaterial: SpriteMaterial
  selectionTexture: Texture
  applyState: (
    visible: ReadonlySet<string>,
    highlight: ReadonlySet<string> | null,
    selected: string | null,
  ) => void
  resetView: () => void
  focusCluster: (key: string) => void
  updateLabels: () => void
  start: () => void
  stop: () => void
  dispose: () => void
}

const KIND_COLOR: Record<ProjectMemoryKind, string> = {
  rule: '#8fc7a8',
  decision: '#9fb1d9',
  gotcha: '#d08a73',
  progress: '#d8b184',
  note: '#b9c4bd',
}

const CANDIDATE_COLOR = '#e6bd86'

const VERTEX_SHADER = `
  uniform float uPixelRatio;
  uniform float uSizeScale;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRing;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRing;

  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vRing = aRing;
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * uSizeScale * uPixelRatio / max(0.2, -view.z), 2.0, 34.0);
    gl_Position = projectionMatrix * view;
  }
`

const FRAGMENT_SHADER = `
  uniform float uAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRing;

  void main() {
    vec2 point = gl_PointCoord - vec2(0.5);
    float distanceToCenter = length(point) * 2.0;
    if (distanceToCenter > 1.0) discard;
    if (vRing > 0.5) {
      // 候选记忆画成空心环，和已确认的实心节点区分开。
      float band = smoothstep(0.58, 0.72, distanceToCenter) * smoothstep(1.0, 0.84, distanceToCenter);
      if (band < 0.02) discard;
      gl_FragColor = vec4(vColor, band * vAlpha * uAlpha);
    } else {
      float core = pow(max(0.0, 1.0 - distanceToCenter), 1.8);
      gl_FragColor = vec4(vColor, vAlpha * uAlpha * (0.35 + 0.65 * core));
    }
  }
`

function dateTick(time: number): string {
  if (!time) return ''
  const date = new Date(time)
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
}

function seededRandom(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return value / 4294967296
  }
}

function ringTexture(THREE: typeof import('three')): Texture {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const context = canvas.getContext('2d')
  if (context) {
    context.strokeStyle = '#e8f2ec'
    context.lineWidth = 5
    context.beginPath()
    context.arc(64, 64, 48, 0, Math.PI * 2)
    context.stroke()
    context.strokeStyle = '#e8f2ec66'
    context.lineWidth = 10
    context.beginPath()
    context.arc(64, 64, 48, 0, Math.PI * 2)
    context.stroke()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

export function MemoryGraph3D({
  graph: latest,
  selectedId,
  visibleIds,
  highlightIds,
  kindLabels,
  reducedMotion,
  onSelect,
  onUnavailable,
}: MemoryGraph3DProps): ReactElement {
  const layoutRef = useRef(latest)
  const nodesRef = useRef(latest.nodes)
  if (!sameMemoryLayout(layoutRef.current, latest)) layoutRef.current = latest
  const graph = layoutRef.current
  nodesRef.current = latest.nodes
  const hostRef = useRef<HTMLDivElement | null>(null)
  const runtimeRef = useRef<GraphRuntime | null>(null)
  const clusterElsRef = useRef(new Map<string, HTMLDivElement>())
  const visibleRef = useRef(visibleIds)
  const highlightRef = useRef(highlightIds)
  const selectedRef = useRef(selectedId)
  const selectRef = useRef(onSelect)
  const unavailableRef = useRef(onUnavailable)
  const reducedRef = useRef(reducedMotion)
  const [ready, setReady] = useState(false)
  const [hover, setHover] = useState<HoverState | null>(null)

  visibleRef.current = visibleIds
  highlightRef.current = highlightIds
  selectedRef.current = selectedId
  selectRef.current = onSelect
  unavailableRef.current = onUnavailable
  reducedRef.current = reducedMotion

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    let runtime: GraphRuntime | null = null

    const boot = async (): Promise<void> => {
      const THREE = await import('three')
      const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js')
      if (cancelled) return

      const probe = document.createElement('canvas')
      if (!probe.getContext('webgl2')) {
        unavailableRef.current()
        return
      }

      setReady(false)
      const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.setClearColor(0x0b100d, 1)
      renderer.outputColorSpace = THREE.SRGBColorSpace
      host.replaceChildren(renderer.domElement)
      renderer.domElement.className = 'memory-graph-canvas-element'

      const scene = new THREE.Scene()
      scene.fog = new THREE.Fog(0x0b100d, 12, 34)
      const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 120)
      const extent = Math.max(
        3.4,
        graph.clusters.reduce((max, cluster) => Math.max(max, Math.hypot(cluster.x, cluster.z)), 0) + 1.4,
      )
      const distance = Math.max(8.5, extent * 1.7)
      const home = { x: 0, y: extent * 0.5, z: distance }
      camera.position.set(home.x, home.y, home.z)
      camera.lookAt(0, 0, 0)
      const controls = new OrbitControls(camera, renderer.domElement)
      controls.target.set(0, 0, 0)
      controls.enableDamping = !reducedRef.current
      controls.dampingFactor = 0.075
      controls.enablePan = false
      controls.minDistance = Math.max(3.5, distance * 0.35)
      controls.maxDistance = distance * 2.4
      controls.minPolarAngle = Math.PI * 0.06
      controls.maxPolarAngle = Math.PI * 0.88
      controls.autoRotate = false
      controls.update()

      const nodeGeometry = new THREE.BufferGeometry()
      const count = graph.nodes.length
      const positions = new Float32Array(count * 3)
      const colors = new Float32Array(count * 3)
      const sizes = new Float32Array(count)
      const alphas = new Float32Array(count)
      const rings = new Float32Array(count)
      const nodeIndex = new Map<string, number>()
      const color = new THREE.Color()
      graph.nodes.forEach((node, index) => {
        positions[index * 3] = node.x
        positions[index * 3 + 1] = node.y
        positions[index * 3 + 2] = node.z
        color.set(node.candidate ? CANDIDATE_COLOR : KIND_COLOR[node.kind])
        colors[index * 3] = color.r
        colors[index * 3 + 1] = color.g
        colors[index * 3 + 2] = color.b
        sizes[index] = node.radius
        alphas[index] = node.opacity
        rings[index] = node.candidate ? 1 : 0
        nodeIndex.set(node.id, index)
      })
      nodeGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      nodeGeometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
      nodeGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
      nodeGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1))
      nodeGeometry.setAttribute('aRing', new THREE.BufferAttribute(rings, 1))

      const uniforms = {
        uPixelRatio: { value: renderer.getPixelRatio() },
        uSizeScale: { value: 2400 },
        uAlpha: { value: 1 },
      }
      const nodeMaterial = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
      })
      const nodePoints = new THREE.Points(nodeGeometry, nodeMaterial)
      nodePoints.frustumCulled = false

      const haloMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uPixelRatio: { value: renderer.getPixelRatio() },
          uSizeScale: { value: 5600 },
          uAlpha: { value: 0.16 },
        },
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
      const haloPoints = new THREE.Points(nodeGeometry, haloMaterial)
      haloPoints.frustumCulled = false

      const group = new THREE.Group()
      group.add(haloPoints, nodePoints)
      scene.add(group)

      const starRandom = seededRandom(20261129)
      const starPositions = new Float32Array(680 * 3)
      for (let index = 0; index < 680; index += 1) {
        const theta = starRandom() * Math.PI * 2
        const phi = Math.acos(starRandom() * 2 - 1)
        const radius = 14 + starRandom() * 12
        starPositions[index * 3] = radius * Math.sin(phi) * Math.cos(theta)
        starPositions[index * 3 + 1] = radius * Math.cos(phi) * 0.7
        starPositions[index * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta)
      }
      const starGeometry = new THREE.BufferGeometry()
      starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3))
      const starMaterial = new THREE.PointsMaterial({
        color: 0x8fa69a,
        size: 0.035,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
      })
      scene.add(new THREE.Points(starGeometry, starMaterial))

      for (const ringY of [-1.7, 0, 1.7]) {
        const points = Array.from({ length: 96 }, (_, index) => {
          const angle = (index / 96) * Math.PI * 2
          return new THREE.Vector3(Math.cos(angle) * extent * 0.92, ringY, Math.sin(angle) * extent * 0.92)
        })
        const ringGeometry = new THREE.BufferGeometry().setFromPoints(points)
        const ringMaterial = new THREE.LineBasicMaterial({
          color: 0x2a3d33,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
        })
        scene.add(new THREE.LineLoop(ringGeometry, ringMaterial))
      }

      const edgeMaterial = (colorValue: number, opacity: number) => new THREE.LineBasicMaterial({
        color: colorValue,
        transparent: true,
        opacity,
        depthWrite: false,
      })
      const edgeLines = {
        topic: new THREE.LineSegments(new THREE.BufferGeometry(), edgeMaterial(0x6f8a7d, 0.22)),
        supersedes: new THREE.LineSegments(new THREE.BufferGeometry(), edgeMaterial(0xd8b184, 0.55)),
        evidence: new THREE.LineSegments(new THREE.BufferGeometry(), edgeMaterial(0x8fa4c8, 0.16)),
      }
      for (const line of Object.values(edgeLines)) {
        line.frustumCulled = false
        scene.add(line)
      }

      const selectionTexture = ringTexture(THREE)
      const selectionMaterial = new THREE.SpriteMaterial({
        map: selectionTexture,
        color: 0xeaf4ef,
        transparent: true,
        depthTest: false,
        opacity: 0.95,
      })
      const selection = new THREE.Sprite(selectionMaterial)
      selection.visible = false
      scene.add(selection)

      const rebuildEdges = (
        visible: ReadonlySet<string>,
        highlight: ReadonlySet<string> | null,
      ): void => {
        const buffers: Record<MemoryGraphEdgeKind, number[]> = {
          topic: [],
          supersedes: [],
          evidence: [],
        }
        const indexById = nodeIndex
        for (const edge of graph.edges) {
          const from = indexById.get(edge.from)
          const to = indexById.get(edge.to)
          if (from === undefined || to === undefined) continue
          if (!visible.has(edge.from) || !visible.has(edge.to)) continue
          // 搜索时只保留和命中节点相连的线，避免背景仍是一团亮线。
          if (highlight && !highlight.has(edge.from) && !highlight.has(edge.to)) continue
          const buffer = buffers[edge.kind]
          buffer.push(
            positions[from * 3], positions[from * 3 + 1], positions[from * 3 + 2],
            positions[to * 3], positions[to * 3 + 1], positions[to * 3 + 2],
          )
        }
        for (const kind of Object.keys(edgeLines) as MemoryGraphEdgeKind[]) {
          const values = buffers[kind]
          const line = edgeLines[kind]
          line.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(values), 3))
          line.geometry.setDrawRange(0, values.length / 3)
        }
      }

      const applyState = (
        visible: ReadonlySet<string>,
        highlight: ReadonlySet<string> | null,
        selected: string | null,
      ): void => {
        const sizeAttribute = nodeGeometry.getAttribute('aSize')
        const alphaAttribute = nodeGeometry.getAttribute('aAlpha')
        const visibleCount = new Map<string, number>()
        const clusterSizes = new Map(graph.clusters.map(cluster => [cluster.key, cluster.count]))
        nodesRef.current.forEach((node, index) => {
          const isVisible = visible.has(node.id)
          if (isVisible) visibleCount.set(node.cluster, (visibleCount.get(node.cluster) ?? 0) + 1)
          const dim = !isVisible ? 0.04 : highlight && !highlight.has(node.id) ? 0.16 : 1
          const selectedBoost = node.id === selected ? 1.4 : 1
          const highlightBoost = highlight?.has(node.id) ? 1.15 : 1
          // 合并簇动辄几百个光晕，按节点数收一点尺寸和透明度，避免加法混合叠成白块。
          const dense = (clusterSizes.get(node.cluster) ?? 0) > 80
          sizes[index] = node.radius * selectedBoost * highlightBoost * (dense ? 0.7 : 1)
          alphas[index] = node.opacity * dim * (node.id === selected ? 1.15 : 1) * (dense ? 0.42 : 1)
        })
        sizeAttribute.needsUpdate = true
        alphaAttribute.needsUpdate = true
        rebuildEdges(visible, highlight)
        for (const cluster of graph.clusters) {
          const element = clusterElsRef.current.get(cluster.key)
          if (element) element.style.display = (visibleCount.get(cluster.key) ?? 0) > 0 ? '' : 'none'
        }
        const index = selected ? nodeIndex.get(selected) : undefined
        if (index === undefined) {
          selection.visible = false
        } else {
          const node = nodesRef.current[index]
          selection.position.set(node.x, node.y, node.z)
          selection.scale.setScalar(Math.max(0.42, node.radius * 7.5))
          selection.visible = true
        }
      }

      const updateLabels = (): void => {
        const width = renderer.domElement.clientWidth
        const height = renderer.domElement.clientHeight
        if (!width || !height) return
        camera.updateMatrixWorld()
        // 簇多时标签会互相压住；按节点数从多到少贪心摆放，重叠就试上下偏移，仍放不下才隐藏。
        const placedRects: Array<{ left: number; right: number; top: number; bottom: number }> = []
        const ordered = [...graph.clusters].sort((left, right) => {
          const rankOf = (cluster: typeof left): number => (
            cluster.key === '__other__' ? -1 : cluster.key === '__untitled__' ? -0.5 : cluster.count
          )
          return rankOf(right) - rankOf(left)
        })
        for (const cluster of ordered) {
          const element = clusterElsRef.current.get(cluster.key)
          if (!element || element.style.display === 'none') continue
          const projected = new THREE.Vector3(cluster.x, cluster.y, cluster.z).project(camera)
          if (projected.z < -1 || projected.z > 1) {
            element.style.opacity = '0'
            continue
          }
          const centerX = (projected.x * 0.5 + 0.5) * width
          const centerY = (-projected.y * 0.5 + 0.5) * height
          const labelWidth = element.offsetWidth || 48
          const labelHeight = element.offsetHeight || 12
          let chosen: { x: number; y: number } | null = null
          for (const offsetY of [0, -14, 14]) {
            const x = centerX
            const y = centerY + offsetY
            const rect = {
              left: x - labelWidth / 2 - 4,
              right: x + labelWidth / 2 + 4,
              top: y - labelHeight / 2 - 2,
              bottom: y + labelHeight / 2 + 2,
            }
            if (rect.left < 0 || rect.right > width || rect.top < 26 || rect.bottom > height - 20) continue
            const overlaps = placedRects.some(other => (
              rect.left < other.right
              && rect.right > other.left
              && rect.top < other.bottom
              && rect.bottom > other.top
            ))
            if (overlaps) continue
            placedRects.push(rect)
            chosen = { x, y }
            break
          }
          if (!chosen) {
            element.style.opacity = '0'
            continue
          }
          element.style.opacity = ''
          element.style.left = `${chosen.x}px`
          element.style.top = `${chosen.y}px`
        }
      }

      const findHovered = (clientX: number, clientY: number): string | null => {
        const rect = renderer.domElement.getBoundingClientRect()
        if (!rect.width || !rect.height) return null
        const x = clientX - rect.left
        const y = clientY - rect.top
        camera.updateMatrixWorld()
        const projected = new THREE.Vector3()
        let best: string | null = null
        let bestDistance = 18
        for (const node of graph.nodes) {
          const index = nodeIndex.get(node.id)
          if (index === undefined || alphas[index] < 0.05) continue
          projected.set(node.x, node.y, node.z).project(camera)
          if (projected.z < -1 || projected.z > 1) continue
          const screenX = (projected.x * 0.5 + 0.5) * rect.width
          const screenY = (-projected.y * 0.5 + 0.5) * rect.height
          const distance = Math.hypot(screenX - x, screenY - y)
          if (distance < bestDistance) {
            bestDistance = distance
            best = node.id
          }
        }
        return best
      }

      let hovered: string | null = null
      let downX = 0
      let downY = 0
      const onPointerMove = (event: PointerEvent): void => {
        const id = findHovered(event.clientX, event.clientY)
        hovered = id
        renderer.domElement.style.cursor = id ? 'pointer' : 'grab'
        if (!id) {
          setHover(null)
          return
        }
        const rect = renderer.domElement.getBoundingClientRect()
        setHover({ id, x: event.clientX - rect.left, y: event.clientY - rect.top })
      }
      const onPointerLeave = (): void => {
        hovered = null
        setHover(null)
        renderer.domElement.style.cursor = 'grab'
      }
      const onPointerDown = (event: PointerEvent): void => {
        downX = event.clientX
        downY = event.clientY
      }
      const onClick = (event: MouseEvent): void => {
        if (Math.hypot(event.clientX - downX, event.clientY - downY) > 4) return
        selectRef.current(hovered)
      }
      const onDoubleClick = (event: MouseEvent): void => {
        const id = findHovered(event.clientX, event.clientY)
        if (!id) {
          resetView()
          return
        }
        const node = graph.nodes.find(entry => entry.id === id)
        if (node) focusCluster(node.cluster)
      }
      renderer.domElement.addEventListener('pointermove', onPointerMove)
      renderer.domElement.addEventListener('pointerleave', onPointerLeave)
      renderer.domElement.addEventListener('pointerdown', onPointerDown)
      renderer.domElement.addEventListener('click', onClick)
      renderer.domElement.addEventListener('dblclick', onDoubleClick)

      const resize = (): void => {
        const width = host.clientWidth
        const height = host.clientHeight
        if (!width || !height) return
        renderer.setSize(width, height, false)
        camera.aspect = width / height
        camera.updateProjectionMatrix()
        uniforms.uPixelRatio.value = renderer.getPixelRatio()
        updateLabels()
      }
      const observer = new ResizeObserver(resize)
      observer.observe(host)
      resize()

      let frame = 0
      let running = false
      // 双击聚焦用两段插值：相机位置和观察目标同时过渡，避免瞬间跳过去。
      type ViewTween = {
        fromPosition: Vector3
        toPosition: Vector3
        fromTarget: Vector3
        toTarget: Vector3
        startedAt: number
        duration: number
      }
      let viewTween: ViewTween | null = null
      const startViewTween = (toPosition: Vector3, toTarget: Vector3): void => {
        viewTween = {
          fromPosition: camera.position.clone(),
          toPosition,
          fromTarget: controls.target.clone(),
          toTarget,
          startedAt: performance.now(),
          duration: 520,
        }
      }
      const tick = (): void => {
        if (!running) return
        frame = requestAnimationFrame(tick)
        if (viewTween) {
          const progress = Math.min(1, (performance.now() - viewTween.startedAt) / viewTween.duration)
          const eased = 1 - Math.pow(1 - progress, 3)
          camera.position.lerpVectors(viewTween.fromPosition, viewTween.toPosition, eased)
          controls.target.lerpVectors(viewTween.fromTarget, viewTween.toTarget, eased)
          if (progress >= 1) viewTween = null
        }
        controls.update()
        renderer.render(scene, camera)
      }
      const start = (): void => {
        if (running) return
        running = true
        frame = requestAnimationFrame(tick)
      }
      const stop = (): void => {
        running = false
        cancelAnimationFrame(frame)
      }
      const onVisibility = (): void => {
        if (document.hidden) stop()
        else start()
      }
      document.addEventListener('visibilitychange', onVisibility)
      controls.addEventListener('change', updateLabels)
      start()

      const resetView = (): void => {
        startViewTween(new THREE.Vector3(home.x, home.y, home.z), new THREE.Vector3(0, 0, 0))
      }
      const focusCluster = (key: string): void => {
        const cluster = graph.clusters.find(entry => entry.key === key)
        if (!cluster) return
        const target = new THREE.Vector3(cluster.x, cluster.y, cluster.z)
        let radius = 0.8
        for (const node of graph.nodes) {
          if (node.cluster !== key) continue
          radius = Math.max(radius, Math.hypot(node.x - cluster.x, node.y - cluster.y, node.z - cluster.z))
        }
        // 星团半径决定拉近到什么距离；同时受 OrbitControls 的最近/最远限制约束。
        const focusDistance = Math.min(
          controls.maxDistance,
          Math.max(controls.minDistance, Math.max(4.2, radius * 3.2 + 2.2)),
        )
        const direction = camera.position.clone().sub(controls.target)
        if (direction.lengthSq() < 1e-6) direction.set(0, 0, 1)
        direction.normalize()
        startViewTween(target.clone().add(direction.multiplyScalar(focusDistance)), target)
      }

      runtime = {
        THREE,
        renderer,
        scene,
        camera,
        controls,
        nodeGeometry,
        nodes: graph.nodes,
        nodeIndex,
        edgeLines,
        selection,
        selectionMaterial,
        selectionTexture,
        applyState,
        resetView,
        focusCluster,
        updateLabels,
        start,
        stop,
        dispose: () => {
          stop()
          document.removeEventListener('visibilitychange', onVisibility)
          controls.removeEventListener('change', updateLabels)
          observer.disconnect()
          renderer.domElement.removeEventListener('pointermove', onPointerMove)
          renderer.domElement.removeEventListener('pointerleave', onPointerLeave)
          renderer.domElement.removeEventListener('pointerdown', onPointerDown)
          renderer.domElement.removeEventListener('click', onClick)
          renderer.domElement.removeEventListener('dblclick', onDoubleClick)
          controls.dispose()
          selectionTexture.dispose()
          selectionMaterial.dispose()
          scene.traverse((object) => {
            const mesh = object as { geometry?: BufferGeometry; material?: { dispose?: () => void } | { dispose?: () => void }[] }
            mesh.geometry?.dispose()
            const material = mesh.material
            if (Array.isArray(material)) material.forEach(entry => entry.dispose?.())
            else material?.dispose?.()
          })
          renderer.dispose()
          renderer.forceContextLoss()
          renderer.domElement.remove()
        },
      }
      runtimeRef.current = runtime
      applyState(visibleRef.current, highlightRef.current, selectedRef.current)
      updateLabels()
      setReady(true)
    }

    void boot().catch(() => {
      if (!cancelled) unavailableRef.current()
    })

    return () => {
      cancelled = true
      runtime?.dispose()
      runtimeRef.current = null
    }
  }, [graph])

  useEffect(() => {
    const runtime = runtimeRef.current
    if (!runtime) return
    runtime.applyState(visibleIds, highlightIds, selectedId)
    setHover(previous => (previous && visibleIds.has(previous.id) ? previous : null))
  }, [latest, visibleIds, highlightIds, selectedId])

  const hoveredNode = hover ? latest.nodes.find(node => node.id === hover.id) : undefined
  const topTick = dateTick(latest.timeMax)
  const middleTick = dateTick((latest.timeMin + latest.timeMax) / 2)
  const bottomTick = dateTick(latest.timeMin)

  return (
    <div className="memory-graph-stage">
      <div
        className="memory-graph-canvas"
        ref={hostRef}
        role="img"
        aria-label="记忆星图：拖动旋转，滚轮缩放，点击节点查看详情，双击星团聚焦"
      />
      <div className="memory-graph-labels">
        {graph.clusters.map(cluster => (
          <div
            className="memory-graph-cluster-label"
            key={cluster.key}
            role="button"
            tabIndex={0}
            title="聚焦到这个星团"
            onClick={() => runtimeRef.current?.focusCluster(cluster.key)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                runtimeRef.current?.focusCluster(cluster.key)
              }
            }}
            ref={(element) => {
              if (element) clusterElsRef.current.set(cluster.key, element)
              else clusterElsRef.current.delete(cluster.key)
            }}
          >
            {cluster.label}
          </div>
        ))}
      </div>
      {latest.timeMax ? (
        <div className="memory-graph-axis" aria-hidden="true">
          <span>{topTick}</span>
          <span>{middleTick}</span>
          <span>{bottomTick}</span>
        </div>
      ) : null}
      <button
        type="button"
        className="memory-graph-reset"
        onClick={() => runtimeRef.current?.resetView()}
        title="恢复初始视角"
      >
        重置视角
      </button>
      <div className="memory-graph-legend" aria-label="记忆类型图例">
        {(Object.keys(kindLabels) as ProjectMemoryKind[]).map(kind => (
          <span className="memory-graph-legend-item" key={kind}>
            <i style={{ background: KIND_COLOR[kind] }} />
            {kindLabels[kind]}
          </span>
        ))}
      </div>
      {!ready ? <div className="memory-graph-loading">加载星图…</div> : null}
      {hover && hoveredNode ? (
        <div className="memory-graph-hover" style={{ left: hover.x, top: hover.y }}>
          <span>{kindLabels[hoveredNode.kind]}</span>
          <span>{hoveredNode.topic}</span>
          <time>{dateTick(Date.parse(hoveredNode.at))}</time>
        </div>
      ) : null}
    </div>
  )
}
