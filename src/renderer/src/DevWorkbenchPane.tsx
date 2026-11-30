import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as QRCode from 'qrcode'
import hljs from 'highlight.js/lib/common'
import powershell from 'highlight.js/lib/languages/powershell'
import dos from 'highlight.js/lib/languages/dos'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import groovy from 'highlight.js/lib/languages/groovy'
import type {
  MouseEvent as ReactMouseEvent,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode,
} from 'react'
import { GitDialog } from './GitDialog'
import { EnvironmentDialog } from './EnvironmentDialog'
import { SshPanel } from './SshPanel'
import {
  DEFAULT_H5_DEVICE_ID,
  H5_DEVICES,
  findH5Device,
  h5DeviceLabel,
  isLoopbackUrl,
  toPhoneUrl,
} from '../../shared/h5-devices'
import { DEFAULT_LAYOUT, MIN_DEV_SIDE_WIDTH } from '../../shared/layout'
import type { RootSwitchRequest } from '../../shared/session-center'

import type { EnvironmentState } from '../../shared/environment'
import type { HotReloadInspection, HotReloadStatus } from '../../shared/hot-reload'
import { syntaxLanguageFor } from '../../shared/file-preview'
import { logLineTone } from '../../shared/log-line'
import type { FilePreviewResult } from '../../shared/file-preview'
import type {
  DevDeploy,
  DevFindItem,
  DevFindResponse,
  DevJob,
  DevLogsResponse,
  DevProject,
  DevRunnable,
  DevScanResponse,
  DevSessionCreateResponse,
  DevStateSnapshot,
  DevTarget,
  DevTreeEntry,
  DevTreeResponse,
  DevWorkspace,
  DevWorkspacesResponse,
  DevContextResponse,
  DevWorkbenchEvent,
} from '../../shared/dev-workbench'
import { mergeTreeEntries, replaceTreeDir } from '../../shared/tree-merge'
import type { EmbeddedPreviewDevice } from '../../shared/preview'
import { PREVIEW_PARTITION } from '../../shared/preview'
import type { WebviewElement } from './webview'

// common 包已包含大部分前端/后端语言，这里补常见但不在 common 里的几种。
hljs.registerLanguage('powershell', powershell)
hljs.registerLanguage('dos', dos)
hljs.registerLanguage('dockerfile', dockerfile)
hljs.registerLanguage('groovy', groovy)

function escapeCodeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  )
}

const ROOT_KEY = 'person-workbench.dev-root'
const ACTIVE_KEY = 'person-workbench.dev-active'
const HISTORY_KEY = 'person-workbench.dev-history'
const TABS_KEY = 'person-workbench.dev-tabs'
const PREVIEW_MODE_KEY = 'person-workbench.dev-preview-modes'
const DEVICE_KEY = 'person-workbench.dev-h5-devices'
const HOT_KEY = 'person-workbench.dev-hot-reload'
const MAX_OPEN_TABS = 8
// v2 起映射对应“workspace 会话”；旧版 cwd-only 会话打不开，直接忽略旧键。
const SESSION_KEY = 'person-workbench.dev-sessions.v2'

type PreviewMode = 'web' | 'h5'

function api() {
  return window.personWorkbench.devWorkbench
}

function pathKey(value: string): string {
  // 统一分隔符再比较：localStorage / 复制粘贴可能带双反斜杠或正斜杠，
  // 直接按字符串比会生成两个同名 tab。
  return value
    .trim()
    .replace(/[\\/]+/g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase()
}

function samePath(left?: string | null, right?: string | null): boolean {
  if (!left || !right) return false
  return pathKey(left) === pathKey(right)
}

function sessionKey(path: string): string {
  return pathKey(path)
}

function readSessionMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const map: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value) map[key] = value
    }
    return map
  } catch {
    return {}
  }
}

function readOpenTabs(): string[] {
  try {
    const raw = localStorage.getItem(TABS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    const list: string[] = []
    for (const item of parsed) {
      if (typeof item === 'string' && item && !list.some((path) => samePath(path, item))) {
        list.push(item)
      }
    }
    return list.slice(-MAX_OPEN_TABS)
  } catch {
    return []
  }
}

function readPreviewModes(): Record<string, PreviewMode> {
  try {
    const raw = localStorage.getItem(PREVIEW_MODE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const modes: Record<string, PreviewMode> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (value === 'h5' || value === 'web') modes[key] = value
    }
    return modes
  } catch {
    return {}
  }
}

function readDeviceModes(): Record<string, string> {
  try {
    const raw = localStorage.getItem(DEVICE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const devices: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && H5_DEVICES.some((device) => device.id === value)) {
        devices[key] = value
      }
    }
    return devices
  } catch {
    return {}
  }
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || path
}

function fileSizeLabel(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function parentPath(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return index > 0 ? path.slice(0, index) : path
}

function isPathUnder(path: string, base: string): boolean {
  const child = pathKey(path)
  const parent = pathKey(base)
  return child === parent || child.startsWith(`${parent}\\`)
}

interface FileTarget {
  path: string
  name: string
  dir: boolean
}

interface FileMenuState {
  x: number
  y: number
  target: FileTarget | null
}

type FilePromptMode = 'file' | 'folder' | 'rename'

interface FilePromptState {
  mode: FilePromptMode
  parent: string
  path?: string
  value: string
}

// 每个打开的文件一份独立状态：切 tab 不丢草稿，关闭前只确认脏的那一份。
interface FileTab {
  path: string
  preview: FilePreviewResult | null
  loading: boolean
  error: string | null
  editing: boolean
  draft: string
  saving: boolean
  saveError: string | null
  seq: number
}

interface TabMenuState {
  x: number
  y: number
  path: string
}

interface ProjectConfigState {
  path: string
  name: string
  devCommand: string
  buildCommand: string
  port: string
  miniprogram: boolean
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function relativeLabel(path: string, root: string | null): string {
  if (!root || samePath(path, root)) return baseName(path)
  const normalized = root.replace(/[\\/]+$/, '')
  if (path.toLowerCase().startsWith(`${normalized.toLowerCase()}\\`)) {
    return path.slice(normalized.length + 1)
  }
  return baseName(path)
}

function collectRunnable(
  root: string,
  project: DevProject | undefined,
  scan: DevScanResponse | null,
): DevRunnable[] {
  const list: DevRunnable[] = []
  const add = (item: DevRunnable): void => {
    if (item.path && !list.some((entry) => samePath(entry.path, item.path))) list.push(item)
  }
  if (project?.detected?.devCommand) {
    add({
      path: project.path,
      name: project.name,
      devCommand: project.detected.devCommand,
      buildCommand: project.detected.buildCommand,
      testCommand: project.detected.testCommand,
      port: project.detected.port,
      framework: project.detected.framework,
    })
  }
  for (const item of scan?.runnable ?? []) {
    if (item.devCommand) add(item)
  }
  // 有些目录探测不到根命令，但子目录可运行；此时保留根作为兜底，让按钮给出明确错误。
  if (!list.length) add({ path: root, name: baseName(root) })
  return list
}

function serverLabel(status?: string): string {
  switch (status) {
    case 'starting':
      return '启动中'
    case 'installing':
      return '安装依赖'
    case 'running':
      return '运行中'
    case 'exited':
      return '已退出'
    case 'error':
      return '失败'
    default:
      return '未运行'
  }
}

function tabClosable(status?: string): boolean {
  return status !== 'running' && status !== 'starting' && status !== 'installing'
}

function elapsed(ms?: number): string {
  if (!ms || ms < 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${Math.round(ms / 1000)}s`
}

interface TreeRowProps {
  entry: DevTreeEntry
  depth: number
  expanded: Record<string, boolean>
  selected: string | null
  onToggle: (entry: DevTreeEntry) => void
  onSelect: (path: string) => void
  onOpen: (path: string) => void
  onMenu: (event: ReactMouseEvent<HTMLElement>, entry: DevTreeEntry) => void
  project?: DevRunnable | null
  serverStatus?: string | null
  projectFor?: (path: string) => DevRunnable | null
  serverStatusFor?: (path: string) => string | null
  onLaunch?: (item: DevRunnable) => void
  onStop?: (path: string) => void
  onConfig?: (item: DevRunnable) => void
}

function TreeRow(props: TreeRowProps): ReactElement {
  const {
    entry,
    depth,
    expanded,
    selected,
    onToggle,
    onSelect,
    onOpen,
    onMenu,
    project,
    serverStatus,
    onLaunch,
    onStop,
    onConfig,
  } = props
  const open = Boolean(expanded[entry.path])
  const running = serverStatus === 'running'
  const starting = serverStatus === 'starting' || serverStatus === 'installing'
  const miniprogram = Boolean(project?.miniprogram)
  const launchable = Boolean(project?.runnable) && !miniprogram
  const actionTitle = miniprogram
    ? '微信小程序：配置构建命令'
    : !launchable
      ? '配置启动命令'
      : running
        ? '停止'
        : starting
          ? '启动中…'
          : '启动'
  const activate = (): void => {
    if (entry.dir) onToggle(entry)
    else {
      onSelect(entry.path)
      onOpen(entry.path)
    }
  }
  return (
    <div>
      <div
        className={`tree-row${selected === entry.path ? ' is-selected' : ''}`}
        style={{ paddingLeft: 7 + depth * 13 }}
        title={entry.path}
        role="button"
        tabIndex={0}
        onClick={activate}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            activate()
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onMenu(event, entry)
        }}
      >
        <span className="tree-caret">{entry.dir ? (open ? '▾' : '▸') : ''}</span>
        {entry.dir ? (
          <svg className={`tree-folder${open ? ' is-open' : ''}`} viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M1.6 3.4c0-.7.5-1.2 1.2-1.2h3.1l1.5 1.5h5.8c.7 0 1.2.5 1.2 1.2v1H1.6v-2.5Z" fill="#d9a521" />
            <path d="M1.6 4.9h12.8v7.5c0 .7-.5 1.2-1.2 1.2H2.8c-.7 0-1.2-.5-1.2-1.2V4.9Z" fill="#f0c24b" />
            <path d="M1.6 4.9h12.8v1.1H1.6V4.9Z" fill="#f7d878" />
          </svg>
        ) : null}
        <span className={`tree-name${entry.dir ? ' is-dir' : ''}`}>{entry.name}</span>
        {project ? (
          <span
            className={`tree-run${running ? ' is-running' : ''}${starting ? ' is-starting' : ''}${miniprogram ? ' is-mini' : ''}${!launchable && !miniprogram ? ' is-config' : ''}`}
            role="button"
            tabIndex={0}
            title={actionTitle}
            aria-label={actionTitle}
            onClick={(event) => {
              event.stopPropagation()
              if (miniprogram) onLaunch?.(project)
              else if (!launchable) onConfig?.(project)
              else if (running || starting) onStop?.(entry.path)
              else onLaunch?.(project)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              if (miniprogram) onLaunch?.(project)
              else if (running || starting) onStop?.(entry.path)
              else onLaunch?.(project)
            }}
          >
            {starting ? '◌' : running ? '■' : miniprogram ? '▣' : '▶'}
          </span>
        ) : null}
        {entry.more ? <span className="tree-more">…</span> : null}
      </div>
      {entry.dir && open && entry.children
        ? entry.children.map((child) => (
            <TreeRow
              key={child.path}
              entry={child}
              depth={depth + 1}
              expanded={expanded}
              selected={selected}
              onToggle={onToggle}
              onSelect={onSelect}
              onOpen={onOpen}
              onMenu={onMenu}
              project={props.projectFor?.(child.path) ?? null}
              serverStatus={props.serverStatusFor?.(child.path) ?? null}
              projectFor={props.projectFor}
              serverStatusFor={props.serverStatusFor}
              onLaunch={onLaunch}
              onStop={onStop}
              onConfig={onConfig}
            />
          ))
        : null}
    </div>
  )
}

interface Props {
  port: number | null
  publishHost: HTMLElement | null
  active: boolean
  onOpenSession: (sessionId: string) => void
  onRootChange: (root: string | null) => void
  rootRequest: RootSwitchRequest | null
  devSideWidth: number
  maxDevSideWidth: number
  onDevSideWidthChange: (width: number) => void
}

interface EmbeddedPreviewProps {
  url: string
  width: number
  height: number
  webviewRef: MutableRefObject<WebviewElement | null>
  onGuest: (id: number | null) => void
  onError: (message: string) => void
}

// 内嵌预览用 <webview> 而不是 iframe：它有自己的 DevTools 目标和真实的
// 浏览上下文，同时仍然留在工作台面板里，不需要再开一个独立窗口。
// 宽高必须显式传给 webview：Electron 在元素初始高度为 0 时会按默认 150px
// 建 guest，之后只改 CSS 高度不会同步到页面视口。
function EmbeddedPreview({ url, width, height, webviewRef, onGuest, onError }: EmbeddedPreviewProps) {
  useEffect(() => {
    const element = webviewRef.current
    if (!element) return
    const ready = (): void => {
      onError('')
      const id = element.getWebContentsId?.()
      if (id) onGuest(id)
    }
    const failed = (event: Event): void => {
      const detail = event as Event & { errorCode?: number; errorDescription?: string }
      if (detail.errorCode === -3) return
      onError(detail.errorDescription || '预览页面加载失败')
    }
    element.addEventListener('dom-ready', ready)
    element.addEventListener('did-fail-load', failed)
    return () => {
      element.removeEventListener('dom-ready', ready)
      element.removeEventListener('did-fail-load', failed)
      onGuest(null)
    }
  }, [webviewRef, onGuest, onError])

  useEffect(() => {
    const element = webviewRef.current
    if (element && url && element.src !== url) element.src = url
  }, [url, webviewRef])

  return (
    <webview
      ref={webviewRef as never}
      className="dev-preview-webview"
      src={url}
      partition={PREVIEW_PARTITION}
      style={{ width, height }}
    />
  )
}

export function DevWorkbenchPane({
  port,
  publishHost,
  active,
  onOpenSession,
  onRootChange,
  rootRequest,
  devSideWidth,
  maxDevSideWidth,
  onDevSideWidthChange,
}: Props): ReactElement {
  const [root, setRoot] = useState<string | null>(null)
  const handledRootRequestRef = useRef(0)
  const [recentRoots, setRecentRoots] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : []
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return []
    }
  })
  const [workspaces, setWorkspaces] = useState<DevWorkspace[]>([])
  const [snapshot, setSnapshot] = useState<DevStateSnapshot | null>(null)
  const [environment, setEnvironment] = useState<EnvironmentState | null>(null)
  const [envOpen, setEnvOpen] = useState(false)
  const [gitPath, setGitPath] = useState<string | null>(null)
  const [scan, setScan] = useState<DevScanResponse | null>(null)
  const [activePath, setActivePath] = useState<string | null>(() => {
    // 先恢复上次选中的运行目标；否则首帧 activePath=null 的 effect 会先清掉
    // localStorage，随后 root 初始化只能退回第一个 tab，刷新后选中项会丢。
    try {
      return localStorage.getItem(ACTIVE_KEY)
    } catch {
      return null
    }
  })
  const [openPaths, setOpenPaths] = useState<string[]>(readOpenTabs)
  // 每个应用记住自己的预览宽度：H5 项目下次切回来仍是手机宽度。
  const [previewModes, setPreviewModes] = useState<Record<string, PreviewMode>>(readPreviewModes)
  // 设备也按应用记：同一个项目下次切回 H5 还是上次选的机型。
  const [deviceModes, setDeviceModes] = useState<Record<string, string>>(readDeviceModes)
  const [previewGuestId, setPreviewGuestId] = useState<number | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewStage, setPreviewStage] = useState({ width: 0, height: 0 })
  const previewWebviewRef = useRef<WebviewElement | null>(null)
  const previewStageRef = useRef<HTMLDivElement | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
  const [qrUrl, setQrUrl] = useState('')
  const [qrImage, setQrImage] = useState('')
  const [qrError, setQrError] = useState('')
  const [qrBusy, setQrBusy] = useState(false)
  const [qrCopied, setQrCopied] = useState(false)
  const [tree, setTree] = useState<DevTreeEntry[] | null>(null)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // 初始树只读 3 层；更深的目录在第一次展开时单独补读，避免一次请求扫全仓库。
  const loadingDirsRef = useRef<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [previewTab, setPreviewTab] = useState<'app' | 'file'>('app')
  // 文件预览改为多 tab：每个文件保留自己的读取结果、编辑草稿和保存错误。
  const [fileTabs, setFileTabs] = useState<FileTab[]>([])
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null)
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null)
  const activeFileTab = fileTabs.find((tab) => samePath(tab.path, activeFilePath)) ?? null
  const filePreviewPath = activeFileTab?.path ?? null
  const filePreview = activeFileTab?.preview ?? null
  const filePreviewLoading = activeFileTab?.loading ?? false
  const filePreviewError = activeFileTab?.error ?? null
  const fileEditing = activeFileTab?.editing ?? false
  const fileDraft = activeFileTab?.draft ?? ''
  const fileSaving = activeFileTab?.saving ?? false
  const fileSaveError = activeFileTab?.saveError ?? null
  const fileDirty = Boolean(
    activeFileTab?.editing &&
      activeFileTab.preview?.kind === 'text' &&
      activeFileTab.draft !== (activeFileTab.preview.text ?? ''),
  )
  const [fileMenu, setFileMenu] = useState<FileMenuState | null>(null)
  const [filePrompt, setFilePrompt] = useState<FilePromptState | null>(null)
  const [projectConfig, setProjectConfig] = useState<ProjectConfigState | null>(null)
  const [projectSaving, setProjectSaving] = useState(false)
  const [fileBusy, setFileBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<DevFindItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [view, setView] = useState<'preview' | 'logs'>('preview')
  const [logsByPath, setLogsByPath] = useState<Record<string, string[]>>({})
  // SSE 事件只做“该刷新了”的提醒，真正的状态仍以 /state、/logs 的返回为准。
  const serverIdRef = useRef<string | null>(null)
  const loadLogsRef = useRef<(() => void) | null>(null)
  const stateRefreshTimerRef = useRef<number | null>(null)
  // 日志跟随：用户在底部时自动追新，往上翻看旧日志时不抢滚动位置。
  const logsRef = useRef<HTMLPreElement | null>(null)
  const logsStickRef = useRef(true)
  // 启动时还没有预览地址的项目先停在日志页，等 Host 报出 URL 再切预览。
  const autoPreviewPathRef = useRef<string | null>(null)
  const [skipBuild, setSkipBuild] = useState(false)
  const [publishTab, setPublishTab] = useState<'publish' | 'ssh'>('publish')
  const [hotInfo, setHotInfo] = useState<HotReloadInspection | null>(null)
  const [hotEnabled, setHotEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HOT_KEY) === '1'
    } catch {
      return false
    }
  })
  const [hotStatus, setHotStatus] = useState<HotReloadStatus | null>(null)
  const [sideDragging, setSideDragging] = useState(false)
  const sideSplitRef = useRef<HTMLDivElement | null>(null)
  const sideDragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    latest: number
  } | null>(null)
  const sideRafRef = useRef<number | null>(null)

  // 路径 → DSH sessionId。只做“这个目录上次聊过哪条会话”的本地记忆；
  // 不写 DSH 的 workspace，避免用户还要在 DSH 里手动同步建项目。
  const initialSessionMap = useMemo(readSessionMap, [])
  const sessionMapRef = useRef<Record<string, string>>(initialSessionMap)
  const onOpenSessionRef = useRef(onOpenSession)
  const onRootChangeRef = useRef(onRootChange)
  const linkingRef = useRef<string | null>(null)
  const openPathsRef = useRef(openPaths)

  useEffect(() => {
    onOpenSessionRef.current = onOpenSession
  }, [onOpenSession])

  useEffect(() => {
    onRootChangeRef.current = onRootChange
  }, [onRootChange])

  useEffect(() => {
    onRootChangeRef.current(root)
  }, [root])

  useEffect(() => {
    openPathsRef.current = openPaths
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(openPaths))
    } catch {
      // 标签只是视图状态，localStorage 写失败不影响本次使用。
    }
  }, [openPaths])

  useEffect(() => {
    try {
      localStorage.setItem(PREVIEW_MODE_KEY, JSON.stringify(previewModes))
    } catch {
      // 预览宽度只是视图偏好，写失败回退到 Web 即可。
    }
  }, [previewModes])

  useEffect(() => {
    try {
      localStorage.setItem(DEVICE_KEY, JSON.stringify(deviceModes))
    } catch {
      // 设备只是视图偏好，写失败回退到默认机型即可。
    }
  }, [deviceModes])

  // 别的入口（例如插件面板）启动的服务也要出现在 tab 里，否则用户
  // 只能看到当前 activePath 的应用，跑着的服务会被藏起来。
  useEffect(() => {
    const running = (snapshot?.servers ?? [])
      .filter((item) => item.status === 'running' || item.status === 'starting' || item.status === 'installing')
      .flatMap((item) => (item.path ? [item.path] : []))
    if (!running.length) return
    setOpenPaths((current) => {
      let next = current
      for (const path of running) {
        if (!next.some((item) => samePath(item, path))) next = [...next, path].slice(-MAX_OPEN_TABS)
      }
      return next
    })
  }, [snapshot])

  useEffect(() => {
    if (!port) {
      setWorkspaces([])
      setRoot(null)
      setSnapshot(null)
      setTree(null)
      setTreeError(null)
      return
    }
    let alive = true
    void (async () => {
      const [workspaceResult, contextResult] = await Promise.all([
        api()
          .request<DevWorkspacesResponse>('/workspaces')
          .catch(() => null),
        api()
          .request<DevContextResponse>('/context')
          .catch(() => null),
      ])
      if (!alive) return
      setWorkspaces(workspaceResult?.workspaces ?? [])
      const saved = localStorage.getItem(ROOT_KEY)
      const next =
        saved ||
        contextResult?.root ||
        contextResult?.directory ||
        workspaceResult?.workspaces?.[0]?.path ||
        null
      setRoot(next)
    })()
    return () => {
      alive = false
    }
  }, [port])

  useEffect(() => {
    if (!root || !port) return
    let alive = true
    localStorage.setItem(ROOT_KEY, root)
    // 记录最近打开过的目录。项目本身不是 DSH workspace，只靠 /workspaces
    // 无法让它在切走之后继续留在下拉里；最近目录是独立于工作区名单的。
    setRecentRoots((current) => {
      const next = [root, ...current.filter((item) => !samePath(item, root))].slice(0, 8)
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
      } catch {
        // localStorage 写满时不影响当前选择，最多丢历史。
      }
      return next
    })
    setTree(null)
    setTreeError(null)
    setExpanded({})
    setSelected(null)
    setResults(null)
    setQuery('')
    setGitPath(null)
    setNotice(null)
    setScan(null)

    void (async () => {
      try {
        // addWorkspace 对同一路径是幂等的；这样即使还没在插件里打开过这个目录，
        // 下面的 build/deploy/server 也能按 path 直接找到项目。
        await api().request('/workspace', 'POST', { action: 'add', path: root })
        const [treeResult, stateResult, scanResult] = await Promise.all([
          api().request<DevTreeResponse>(`/tree?path=${encodeURIComponent(root)}&depth=3`),
          api().request<DevStateSnapshot>('/state'),
          api()
            .request<DevScanResponse>(`/scan?path=${encodeURIComponent(root)}`)
            .catch(() => null),
        ])
        if (!alive) return
        setTree(treeResult.tree.entries)
        setSnapshot(stateResult)
        setScan(scanResult)
        const rootProject = stateResult.projects?.find((item) => samePath(item.path, root))
        const runnable = collectRunnable(root, rootProject, scanResult)
        const savedActive = localStorage.getItem(ACTIVE_KEY)
        const preferred =
          runnable.find((item) => samePath(item.path, savedActive)) ??
          runnable.find((item) => samePath(item.path, root)) ??
          runnable[0]
        // 切目录时不要把已经打开的 tab 踢掉；只有当前目标不属于任何 tab
        // 且不是新目录的默认目标时，才回到默认目标。
        setActivePath((current) => {
          const inTabs = Boolean(current && openPathsRef.current.some((item) => samePath(item, current)))
          if (current && (inTabs || samePath(current, preferred?.path) || samePath(current, root))) {
            return current
          }
          const stored = localStorage.getItem(ACTIVE_KEY)
          if (stored && openPathsRef.current.some((item) => samePath(item, stored))) return stored
          if (openPathsRef.current.length) return openPathsRef.current[0]
          return preferred?.path ?? root
        })
      } catch (error) {
        if (alive) setTreeError(errorText(error))
      }
    })()

    return () => {
      alive = false
    }
  }, [root, port, reloadKey])

  useEffect(() => {
    if (!port) return
    if (activePath) localStorage.setItem(ACTIVE_KEY, activePath)
    else localStorage.removeItem(ACTIVE_KEY)
    if (!activePath) return
    let alive = true
    void (async () => {
      try {
        await api().request('/workspace', 'POST', { action: 'add', path: activePath })
        const next = await api().request<DevStateSnapshot>('/state')
        if (alive) setSnapshot(next)
      } catch {
        // 目标还不能登记时先保持目录状态，启动动作会给出具体原因。
      }
    })()
    return () => {
      alive = false
    }
  }, [activePath, port])

  const loadEnvironment = useCallback(
    async (path: string | null, force = false): Promise<EnvironmentState | null> => {
      if (!path) {
        setEnvironment(null)
        return null
      }
      try {
        const next = await window.personWorkbench.environment.getState(path, force)
        setEnvironment(next)
        return next
      } catch {
        // 环境服务不可用时仍允许运行（回退到系统环境），不阻塞工作台。
        setEnvironment(null)
        return null
      }
    },
    [],
  )

  useEffect(() => {
    void loadEnvironment(activePath ?? root)
  }, [activePath, root, loadEnvironment])

  // 会话中心可能在壳层直接改当前项目的映射（新建/打开历史会话）。Pane 内部缓存是
  // 初始化时读的，不刷新就会在切回开发 tab 时把右栏抢回旧会话。
  useEffect(() => {
    if (!root) return
    const key = sessionKey(root)
    const stored = readSessionMap()[key]
    if (stored && stored !== sessionMapRef.current[key]) {
      sessionMapRef.current = { ...sessionMapRef.current, [key]: stored }
    }
  }, [active, root])

  // 左栏选中的工作区根目录才对应右侧聊天；预览目标（activePath）只是启动/构建的作用对象，
  // 不能因为它自动选到某个子目录就把聊天工作区也切过去。
  useEffect(() => {
    // 非开发工作台时不碰右侧聊天：设计/记忆 tab 有自己的会话，
    // 这里继续跑会把用户刚切过去的会话又抢回开发目录。
    if (!active || !root || !port) return
    const key = sessionKey(root)
    const existing = sessionMapRef.current[key]
    if (existing) {
      onOpenSessionRef.current(existing)
      return
    }
    if (linkingRef.current === key) return
    linkingRef.current = key
    let alive = true
    // 工作区切换后等 300ms 再建，避免连续切换时建出一串空会话。
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const created = await api().request<DevSessionCreateResponse>('/session', 'POST', {
            path: root,
          })
          if (!alive || !created?.sessionId) return
          const next = { ...sessionMapRef.current, [key]: created.sessionId }
          sessionMapRef.current = next
          try {
            localStorage.setItem(SESSION_KEY, JSON.stringify(next))
          } catch {
            // localStorage 写满时只丢映射，不阻断这次聊天。
          }
          onOpenSessionRef.current(created.sessionId)
        } catch (error) {
          if (alive) setNotice({ tone: 'error', text: `聊天关联失败：${errorText(error)}` })
        } finally {
          if (linkingRef.current === key) linkingRef.current = null
        }
      })()
    }, 300)
    return () => {
      alive = false
      window.clearTimeout(timer)
      if (linkingRef.current === key) linkingRef.current = null
    }
  }, [root, port, active])

  useEffect(() => {
    const text = query.trim()
    if (!root || !text) {
      setResults(null)
      setSearching(false)
      return
    }
    let alive = true
    setSearching(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await api().request<DevFindResponse>(
            `/find?path=${encodeURIComponent(root)}&q=${encodeURIComponent(text)}&limit=40`,
          )
          if (alive) setResults(result.items)
        } catch {
          if (alive) setResults([])
        } finally {
          if (alive) setSearching(false)
        }
      })()
    }, 220)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [query, root, port])

  const rootProject = useMemo<DevProject | null>(
    () => snapshot?.projects?.find((item) => samePath(item.path, root)) ?? null,
    [snapshot, root],
  )
  const activeProject = useMemo<DevProject | null>(
    () => snapshot?.projects?.find((item) => samePath(item.path, activePath)) ?? null,
    [snapshot, activePath],
  )
  // 根目录可能只是一个容器（例如 D:\project），真正能启动的是它的子目录。
  // 这里把根项目和 scan 找到的可运行子项目并成一组，避免“启动”只认根命令。
  const targetOptions = useMemo<DevRunnable[]>(() => {
    if (!root) return []
    const list = collectRunnable(root, rootProject ?? undefined, scan)
    if (activePath && !list.some((item) => samePath(item.path, activePath))) {
      list.push({
        path: activePath,
        name: baseName(activePath),
        devCommand: activeProject?.detected?.devCommand,
        port: activeProject?.detected?.port,
      })
    }
    return list
  }, [root, rootProject, scan, activePath, activeProject])
  const activeTarget = useMemo(
    () => targetOptions.find((item) => samePath(item.path, activePath)) ?? null,
    [targetOptions, activePath],
  )
  const server = useMemo(
    () =>
      (activeProject ? snapshot?.servers?.find((item) => item.id === activeProject.id) : null) ??
      snapshot?.servers?.find((item) => samePath(item.path, activePath)) ??
      null,
    [snapshot, activeProject, activePath],
  )
  const serverForPath = useCallback(
    (path: string) => snapshot?.servers?.find((item) => samePath(item.path, path)) ?? null,
    [snapshot],
  )
  // 树行图标只认“已识别的项目”：项目记录（含用户覆盖的启动命令）+ /scan 的两层结果。
  // 更深目录在展开时再按需 /inspect，不在这里对每个文件夹跑完整探测。
  const projectByPath = useMemo(() => {
    const map = new Map<string, DevRunnable>()
    const add = (item: DevRunnable | null | undefined): void => {
      if (item?.path) map.set(pathKey(item.path), item)
    }
    for (const project of snapshot?.projects ?? []) {
      const detected = project.detected
      const devCommand = project.devCommand || detected?.devCommand || ''
      if (!devCommand && !detected?.hbuilderx && !detected?.miniprogram) continue
      add({
        path: project.path,
        name: project.name || baseName(project.path),
        devCommand,
        buildCommand: project.buildCommand || detected?.buildCommand,
        testCommand: detected?.testCommand,
        port: project.port ?? detected?.port ?? 0,
        framework: detected?.framework,
        runnable: Boolean(devCommand) && !detected?.miniprogram,
        hbuilderx: Boolean(detected?.hbuilderx),
        miniprogram: Boolean(detected?.miniprogram),
        manager: detected?.manager,
        managerFallback: detected?.managerFallback,
      })
    }
    for (const item of scan?.projects ?? []) {
      if (!map.has(pathKey(item.path))) add(item)
    }
    return map
  }, [snapshot, scan])
  const projectForPath = useCallback(
    (path: string): DevRunnable | null => projectByPath.get(pathKey(path)) ?? null,
    [projectByPath],
  )
  const serverStatusForPath = useCallback(
    (path: string): string | null => serverForPath(path)?.status ?? null,
    [serverForPath],
  )
  // 小程序没有可访问的开发服务器；从树行/扫描结果取标记，避免只依赖项目记录。
  const activeEntry = activePath ? projectForPath(activePath) : null
  const isMiniprogram = Boolean(activeEntry?.miniprogram)
  const activeBuildCommand = activeEntry?.buildCommand || activeProject?.buildCommand || ''
  const targets = activeProject?.targets ?? []
  const running = server?.status === 'running'
  const starting = server?.status === 'starting' || server?.status === 'installing'

  useEffect(() => {
    if (!activePath) {
      setHotInfo(null)
      setHotStatus(null)
      return
    }
    let alive = true
    void window.personWorkbench.hotReload
      .inspect(activePath)
      .then((info) => {
        if (alive) setHotInfo(info)
      })
      .catch(() => {
        if (alive) setHotInfo(null)
      })
    return () => {
      alive = false
    }
  }, [activePath])

  useEffect(() => {
    return window.personWorkbench.hotReload.onStatus((status) => {
      setHotStatus(status)
    })
  }, [])

  // 热更新是“运行中才有意义”的旁路：服务起来后自动开监听，停止/切项目时关掉。
  // 清理函数必须 stop，否则旧项目的 watcher 会在后台继续编译。
  useEffect(() => {
    if (!activePath || !running || !hotEnabled || !hotInfo?.supported || !hotInfo.devtools) return
    let alive = true
    void window.personWorkbench.hotReload.start(activePath).then((status) => {
      if (alive) setHotStatus(status)
    })
    return () => {
      alive = false
      void window.personWorkbench.hotReload.stop(activePath)
    }
  }, [activePath, running, hotEnabled, hotInfo?.supported, hotInfo?.devtools])

  const activeHotStatus =
    hotStatus && activePath && samePath(hotStatus.path, activePath) ? hotStatus : null
  const hotPhase = hotEnabled ? activeHotStatus?.phase ?? 'off' : 'off'
  const hotTitle = !hotInfo
    ? '正在检查项目'
    : !hotInfo.supported
      ? hotInfo.reason ?? '项目不支持热更新'
      : !hotInfo.devtools
        ? '项目缺少 spring-boot-devtools，点击添加'
        : !running
          ? '启动应用后监听源码变更'
          : activeHotStatus?.message ?? '运行中监听源码变更'
  const previewUrl = isMiniprogram
    ? ''
    : server?.url ||
      (activeProject?.detected?.port
        ? `http://127.0.0.1:${activeProject.detected.port}/`
        : activeTarget?.port
          ? `http://127.0.0.1:${activeTarget.port}/`
          : '')
  const hasPreview = !isMiniprogram && running && Boolean(previewUrl)
  // 只认已探测到的端口/地址：没有预览能力的项目启动后不该被强行拽到预览页。
  const previewKnownFor = useCallback(
    (path: string): boolean => {
      const item = snapshot?.servers?.find(
        (entry) => typeof entry.path === 'string' && samePath(entry.path, path),
      )
      if (item?.url) return true
      const project = snapshot?.projects?.find((entry) => samePath(entry.path, path))
      if (project?.detected?.port) return true
      const target = targetOptions.find((entry) => samePath(entry.path, path))
      return Boolean(target?.port)
    },
    [snapshot, targetOptions],
  )
  useEffect(() => {
    const pending = autoPreviewPathRef.current
    // 只切当前应用，避免上一个项目迟到的 URL 把新 tab 拽走。
    if (!pending || !previewUrl || !activePath || !samePath(pending, activePath)) return
    autoPreviewPathRef.current = null
    logsStickRef.current = true
    setView('preview')
  }, [previewUrl, activePath])
  // 小程序没有网页可预览，切过去时直接落到日志，避免停在空预览页。
  useEffect(() => {
    if (!isMiniprogram) return
    autoPreviewPathRef.current = null
    if (view !== 'logs') setView('logs')
  }, [isMiniprogram, view])
  // 给 iframe 一个跟“这次运行”绑定的 key：切 tab / 重启服务时 React 会换掉
  // 整个 iframe，旧页面立即消失；否则浏览器会一直显示上一个项目的画面，
  // 直到新地址响应，用户会以为串台了。
  const previewMode: PreviewMode = activePath
    ? previewModes[sessionKey(activePath)] ?? 'web'
    : 'web'
  const setPreviewMode = useCallback(
    (mode: PreviewMode): void => {
      if (!activePath) return
      setPreviewModes((current) => ({ ...current, [sessionKey(activePath)]: mode }))
    },
    [activePath],
  )
  const h5Device = findH5Device(
    activePath ? deviceModes[sessionKey(activePath)] ?? DEFAULT_H5_DEVICE_ID : DEFAULT_H5_DEVICE_ID,
  )
  const setH5Device = useCallback(
    (id: string): void => {
      if (!activePath) return
      setDeviceModes((current) => ({ ...current, [sessionKey(activePath)]: id }))
    },
    [activePath],
  )
  const h5PreviewScale =
    previewMode === 'h5'
      ? Math.max(
          0.2,
          Math.min(
            1,
            previewStage.width > 0 ? (previewStage.width - 24) / h5Device.width : 1,
            previewStage.height > 0 ? (previewStage.height - 24) / h5Device.height : 1,
          ),
        )
      : 1
  // H5 只缩显示比例，逻辑视口始终等于设备宽度；webview 的 CSS 尺寸
  // 保持设备逻辑尺寸，外层再套一个缩放后的盒子。
  const h5FrameWidth = Math.round(h5Device.width * h5PreviewScale)
  const h5FrameHeight = Math.round(h5Device.height * h5PreviewScale)

  const handlePreviewGuest = useCallback((id: number | null): void => {
    setPreviewGuestId(id)
  }, [])

  const handlePreviewError = useCallback((message: string): void => {
    setPreviewError(message)
  }, [])

  // 设备档案变化时重新下发模拟参数；webview 保留当前页面，不重新加载。
  useEffect(() => {
    if (!previewGuestId) return
    const device: EmbeddedPreviewDevice | null =
      previewMode === 'h5'
        ? { width: h5Device.width, height: h5Device.height, dpr: h5Device.dpr }
        : null
    void window.personWorkbench.preview
      .setEmbeddedDevice(previewGuestId, device)
      .then(() => setPreviewError(''))
      .catch((error) => setPreviewError(errorText(error)))
  }, [previewGuestId, previewMode, h5Device])

  // 预览区尺寸变化时重算 H5 缩放，逻辑视口保持设备宽度，不被压扁。
  useEffect(() => {
    const element = previewStageRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect) setPreviewStage({ width: rect.width, height: rect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasPreview, view])

  const refreshPreview = useCallback((): void => {
    previewWebviewRef.current?.reload?.()
  }, [])

  const openPreviewDevtools = useCallback((): void => {
    previewWebviewRef.current?.openDevTools?.()
  }, [])

  const openPreviewExternal = useCallback((): void => {
    if (!previewUrl) return
    void window.personWorkbench.preview
      .external(previewUrl)
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }, [previewUrl])

  const qrLoopback = isLoopbackUrl(previewUrl)
  const openPhoneAccess = useCallback(async (): Promise<void> => {
    if (!previewUrl) return
    setQrOpen(true)
    setQrBusy(true)
    setQrImage('')
    setQrError('')
    setQrCopied(false)
    setQrUrl('')
    try {
      const lanAddress = await window.personWorkbench.network.lanAddress()
      const phoneUrl = toPhoneUrl(previewUrl, lanAddress)
      setQrUrl(phoneUrl)
      const image = await QRCode.toDataURL(phoneUrl, {
        width: 240,
        margin: 1,
        color: { dark: '#1f2d26', light: '#ffffff' },
      })
      setQrImage(image)
    } catch (error) {
      setQrError(error instanceof Error ? error.message : String(error))
    } finally {
      setQrBusy(false)
    }
  }, [previewUrl])

  const copyQrUrl = useCallback(async (): Promise<void> => {
    if (!qrUrl) return
    try {
      await window.personWorkbench.clipboard.writeText(qrUrl)
      setQrCopied(true)
      setQrError('')
      window.setTimeout(() => setQrCopied(false), 1500)
    } catch {
      setQrError('复制失败，请手动选中地址')
    }
  }, [qrUrl])

  useEffect(() => {
    if (!qrOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setQrOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [qrOpen])

  const lastBuild = useMemo<DevJob | null>(() => {
    if (!activePath) return null
    return (
      snapshot?.jobs?.find(
        (item) => item.kind === 'build' && samePath(item.path, activePath),
      ) ?? null
    )
  }, [snapshot, activePath])
  const lastDeploy = useMemo<DevDeploy | null>(() => {
    if (!activePath) return null
    return snapshot?.deploys?.find((item) => samePath(item.path, activePath)) ?? null
  }, [snapshot, activePath])

  // 日志按路径分开保存：切换 tab 时看到的是该应用自己的输出，
  // 停止后也保留最后一份，方便回看报错。只有显式清空才删除。
  const logs = activePath ? logsByPath[sessionKey(activePath)] ?? [] : []
  const onLogsScroll = useCallback(() => {
    const el = logsRef.current
    if (!el) return
    // 24px 容差：触控板/字体渲染会让 scrollTop 停在离底部几个像素的位置。
    logsStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }, [])
  useEffect(() => {
    // 切项目或切回日志页时重新跟随底部；否则用户刚才翻旧日志的意图会被新日志顶掉。
    logsStickRef.current = true
  }, [activePath, view])
  useEffect(() => {
    const el = logsRef.current
    if (!el || !logsStickRef.current) return
    el.scrollTop = el.scrollHeight
  }, [logs.length, view, activePath])

  useEffect(() => {
    if (!port || !activePath || !server?.id) return
    // 显式 stop 后 Host 会清空日志环；但 error/exited 期间的报错还要能读出来。
    // 下面写入时也会保护已缓存的非空日志，避免被空结果覆盖。
    if (server.status === 'stopped') return
    const path = activePath
    const key = sessionKey(path)
    let alive = true
    let cursorQuery = ''
    const load = async (): Promise<void> => {
      try {
        const result = await api().request<DevLogsResponse>(
          `/logs?id=${encodeURIComponent(server.id)}${cursorQuery}`,
        )
        if (alive) {
          const lines = (result.lines ?? []).map((line) =>
            typeof line === 'string' ? line : line.text,
          )
          cursorQuery = result.generation && result.cursor !== undefined
            ? `&generation=${encodeURIComponent(result.generation)}&cursor=${result.cursor}` : ''
          setLogsByPath((current) => {
            if (result.delta) {
              if (!lines.length) return current
              return { ...current, [key]: [...(current[key] ?? []), ...lines].slice(-result.total) }
            }
            // 停止后接口返回空数组，不能把停止前的最后一份日志覆盖掉。
            if (!lines.length && !result.generation && (current[key] ?? []).length) return current
            return { ...current, [key]: lines }
          })
        }
      } catch {
        // 日志是辅助信息，打不开就保持上一份，不打断预览。
      }
    }
    // 插件每次写日志都会广播 logs 事件，这里只按事件增量拉取，不再定时轮询。
    let timer: number | undefined
    let loading = false
    let pending = false
    const trigger = (): void => {
      pending = true
      if (loading || timer !== undefined) return
      // 同一批日志合并读取，且上一批写完游标后才读下一批，避免重复追加。
      timer = window.setTimeout(() => {
        timer = undefined
        pending = false
        loading = true
        void load().finally(() => {
          loading = false
          if (alive && pending) trigger()
        })
      }, 100)
    }
    loadLogsRef.current = trigger
    trigger()
    return () => {
      alive = false
      window.clearTimeout(timer)
      if (loadLogsRef.current === trigger) loadLogsRef.current = null
    }
  }, [activePath, server?.id, server?.status, port])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const refreshState = useCallback(async (): Promise<void> => {
    if (!port) return
    try {
      setSnapshot(await api().request<DevStateSnapshot>('/state'))
    } catch {
      // 保留上一份状态；下一次动作或 SSE 事件会再触发。
    }
  }, [port])

  // 启动/停止会在短时间内连发多条 server/state 事件，合并成一次 /state 读取。
  const scheduleStateRefresh = useCallback((): void => {
    if (stateRefreshTimerRef.current !== null) return
    stateRefreshTimerRef.current = window.setTimeout(() => {
      stateRefreshTimerRef.current = null
      void refreshState()
    }, 120)
  }, [refreshState])

  useEffect(() => {
    return () => {
      if (stateRefreshTimerRef.current !== null) {
        window.clearTimeout(stateRefreshTimerRef.current)
        stateRefreshTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    serverIdRef.current = server?.id ?? null
  }, [server?.id])

  // 插件 /events 已经推送 server/state/logs，渲染层不再定时轮询；
  // 断线重连后主动补一次 /state，避免错过重连期间的完成/退出事件。
  useEffect(() => {
    if (!port) return
    const off = window.personWorkbench.devWorkbench.onEvent((event: DevWorkbenchEvent) => {
      if (event.type === 'connected') loadLogsRef.current?.()
      if (['connected', 'state', 'server', 'builds', 'jobs', 'deploys'].includes(event.type)) {
        scheduleStateRefresh()
        return
      }
      if (event.type === 'logs' && event.id && event.id === serverIdRef.current) {
        loadLogsRef.current?.()
      }
    })
    scheduleStateRefresh()
    return off
  }, [port, scheduleStateRefresh])

  // 文件树跟随磁盘：让壳监听当前根目录，变化时只重读受影响的目录。
  // 通过 ref 调最新实现，避免把刷新函数写进依赖导致反复重订阅。
  const refreshTreeDirsRef = useRef<(dirs: string[]) => Promise<void>>(async () => {})
  useEffect(() => {
    if (!root) return
    window.personWorkbench.devWorkbench.watchTree(root)
    const off = window.personWorkbench.devWorkbench.onTreeChange((event) => {
      if (!samePath(event.root, root)) return
      void refreshTreeDirsRef.current(event.dirs)
    })
    return () => {
      off()
      window.personWorkbench.devWorkbench.watchTree(null)
    }
  }, [root])

  const refreshTree = useCallback(async (): Promise<void> => {
    if (!root || !port) return
    try {
      const result = await api().request<DevTreeResponse>(
        `/tree?path=${encodeURIComponent(root)}&depth=3`,
      )
      // 整体刷新也走合并：节点引用稳定，界面不会整棵重建。
      setTree((current) => mergeTreeEntries(current ?? [], result.tree.entries))
      setTreeError(null)
    } catch (error) {
      setTreeError(errorText(error))
    }
  }, [root, port])

  /**
   * 磁盘变化（外部编辑器保存、DSH 写文件）后只重读受影响的目录。
   * 没变化就什么都不做——不 setTree、不切 loading，界面完全无感。
   */
  const refreshTreeDirs = useCallback(
    async (dirs: string[]): Promise<void> => {
      if (!root || !port) return
      const unique = [...new Set(dirs.map(pathKey))]
      // 串行读取：一次保存通常只涉及一两个目录，串行不会慢，还能避免
      // 父目录与子目录同时读时后到的旧结果覆盖新结果。
      for (const key of unique) {
        try {
          const result = await api().request<DevTreeResponse>(
            `/tree?path=${encodeURIComponent(key)}&depth=1`,
          )
          setTree((current) =>
            current ? replaceTreeDir(current, root, key, result.tree.entries)[0] : current,
          )
        } catch {
          // 目录在两次读之间被删掉是正常竞态，下一次事件会带回新状态。
        }
      }
    },
    [root, port],
  )
  refreshTreeDirsRef.current = refreshTreeDirs

  const runAction = useCallback(
    async (key: string, task: () => Promise<unknown>, okText: string): Promise<boolean> => {
      setBusy(key)
      setNotice(null)
      try {
        await task()
        setNotice({ tone: 'ok', text: okText })
        await refreshState()
        return true
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
        return false
      } finally {
        setBusy(null)
      }
    },
    [refreshState],
  )

  const addTab = useCallback((path: string): void => {
    setOpenPaths((current) => {
      if (current.some((item) => samePath(item, path))) return current
      return [...current, path].slice(-MAX_OPEN_TABS)
    })
  }, [])

  const closeTab = useCallback(
    (path: string): void => {
      const next = openPaths.filter((item) => !samePath(item, path))
      setOpenPaths(next)
      if (samePath(activePath, path)) setActivePath(next[0] ?? null)
    },
    [activePath, openPaths],
  )

  const envFor = useCallback(
    async (path: string): Promise<Record<string, string>> => {
      // 每次启动都重新解析，避免用户刚改完环境还拿旧变量。
      const next = await loadEnvironment(path, true)
      if (next?.resolved?.blocking) {
        setEnvOpen(true)
        throw new Error(next.resolved.blocking)
      }
      return next?.resolved?.vars ?? {}
    },
    [loadEnvironment],
  )

  const startTarget = useCallback(
    (path: string): void => {
      setActivePath(path)
      const known = previewKnownFor(path)
      // 没有已知预览地址时先看日志：启动失败/纯命令行项目停在预览页只会是一片空白。
      autoPreviewPathRef.current = known ? null : path
      setView(known ? 'preview' : 'logs')
      addTab(path)
      void runAction(
        'start',
        async () => {
          const env = await envFor(path)
          return api().request('/server', 'POST', { action: 'start', path, env })
        },
        '已启动',
      )
    },
    [addTab, envFor, previewKnownFor, runAction],
  )

  const openProjectConfig = useCallback((item: DevRunnable): void => {
    setFileMenu(null)
    if (item.path) setActivePath(item.path)
    setProjectConfig({
      path: item.path,
      name: item.name || baseName(item.path),
      devCommand: item.devCommand ?? '',
      buildCommand: item.buildCommand ?? '',
      port: item.port ? String(item.port) : '',
      miniprogram: Boolean(item.miniprogram),
    })
  }, [])

  const buildProjectAt = useCallback(
    (path: string): void => {
      if (!path) return
      void runAction(
        'build',
        async () => {
          const env = await envFor(path)
          return api().request('/build', 'POST', { path, env })
        },
        '已开始构建',
      )
    },
    [envFor, runAction],
  )

  const launchProject = useCallback(
    (item: DevRunnable): void => {
      if (item.miniprogram) {
        // 小程序没有可启动的服务：先把它设为当前项目，有构建命令就直接构建，
        // 没有就打开配置让用户填 build:mp-weixin。
        setActivePath(item.path)
        setOpenPaths((current) => (current.some((path) => samePath(path, item.path)) ? current : [...current, item.path]))
        if (item.buildCommand) buildProjectAt(item.path)
        else openProjectConfig(item)
        return
      }
      if (!item.runnable) {
        // HBuilderX 这类工程没有命令行启动方式，点图标先让用户填命令。
        openProjectConfig(item)
        return
      }
      startTarget(item.path)
    },
    [buildProjectAt, openProjectConfig, startTarget],
  )

  const stopProject = useCallback(
    (path: string): void => {
      void runAction(
        'stop',
        () => api().request('/server', 'POST', { action: 'stop', path }),
        '已停止',
      )
    },
    [runAction],
  )

  const saveProjectConfig = useCallback(async (): Promise<void> => {
    if (!projectConfig || projectSaving || !root) return
    const portText = projectConfig.port.trim()
    const port = portText ? Number(portText) : null
    // 小程序没有端口；只校验并保存构建命令。
    if (!projectConfig.miniprogram && port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      setNotice({ tone: 'error', text: '端口需在 1–65535 之间' })
      return
    }
    setProjectSaving(true)
    try {
      const added = await api().request<{ project?: { id?: string } }>('/workspace', 'POST', {
        action: 'add',
        path: projectConfig.path,
      })
      const id = added?.project?.id
      if (!id) throw new Error('项目登记失败')
      await api().request('/workspace', 'POST', {
        action: 'update',
        id,
        patch: {
          devCommand: projectConfig.devCommand.trim(),
          buildCommand: projectConfig.buildCommand.trim(),
          port: projectConfig.miniprogram ? null : port,
        },
      })
      setProjectConfig(null)
      setNotice({ tone: 'ok', text: '启动配置已保存' })
      await refreshState()
      const result = await api().request<DevScanResponse>(
        `/scan?path=${encodeURIComponent(root)}`,
      )
      setScan(result)
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error) })
    } finally {
      setProjectSaving(false)
    }
  }, [projectConfig, projectSaving, refreshState, root])

  const discardFileEdit = useCallback((): boolean => {
    const dirtyCount = fileTabs.filter(
      (tab) =>
        tab.editing &&
        tab.preview?.kind === 'text' &&
        tab.draft !== (tab.preview.text ?? ''),
    ).length
    if (!dirtyCount) return true
    return window.confirm(
      dirtyCount === 1
        ? '文件有未保存的修改，确定放弃吗？'
        : `${dirtyCount} 个文件有未保存的修改，确定放弃吗？`,
    )
  }, [fileTabs])

  // 会话中心点开其他项目的会话时，由壳层发 rootRequest；这里像用户自己切项目一样
  // 先处理未保存文件，再切 root。切完后的会话恢复交给上面的映射 effect。
  useEffect(() => {
    if (!rootRequest || rootRequest.seq === handledRootRequestRef.current) return
    handledRootRequestRef.current = rootRequest.seq
    if (!rootRequest.path || samePath(root, rootRequest.path)) return
    if (!discardFileEdit()) {
      setNotice({ tone: 'error', text: '已取消切换：文件有未保存修改' })
      return
    }
    setRoot(rootRequest.path)
  }, [discardFileEdit, root, rootRequest])

  const fileSeqRef = useRef(0)

  const previewFile = useCallback(async (path: string, reload = false): Promise<void> => {
    setSelected(path)
    setPreviewTab('file')
    setActiveFilePath(path)
    const seq = ++fileSeqRef.current
    setFileTabs((current) => {
      const existing = current.find((tab) => samePath(tab.path, path))
      const next: FileTab = {
        path,
        // 重新读取时先保留旧内容，避免整块闪成空白；首次打开才从 loading 开始。
        preview: reload ? existing?.preview ?? null : existing?.preview ?? null,
        loading: true,
        error: null,
        editing: existing?.editing ?? false,
        draft: existing?.draft ?? '',
        saving: false,
        saveError: null,
        seq,
      }
      return existing
        ? current.map((tab) => (samePath(tab.path, path) ? next : tab))
        : [...current, next]
    })
    if (!root) {
      setFileTabs((current) =>
        current.map((tab) =>
          samePath(tab.path, path) && tab.seq === seq
            ? { ...tab, loading: false, error: '没有打开工作区' }
            : tab,
        ),
      )
      return
    }
    try {
      const result = await window.personWorkbench.files.readFile(root, path)
      // 同一个文件重复点开时只让最后一次请求落地；其他 tab 不受影响。
      setFileTabs((current) =>
        current.map((tab) =>
          samePath(tab.path, path) && tab.seq === seq
            ? { ...tab, preview: result, loading: false, error: null }
            : tab,
        ),
      )
    } catch (error) {
      setFileTabs((current) =>
        current.map((tab) =>
          samePath(tab.path, path) && tab.seq === seq
            ? { ...tab, loading: false, error: errorText(error) }
            : tab,
        ),
      )
    }
  }, [root])

  const closeFileTab = useCallback(
    (path: string, force = false): boolean => {
      const index = fileTabs.findIndex((tab) => samePath(tab.path, path))
      if (index < 0) return true
      const tab = fileTabs[index]
      const dirty =
        tab.editing &&
        tab.preview?.kind === 'text' &&
        tab.draft !== (tab.preview.text ?? '')
      if (dirty && !force && !window.confirm(`「${tab.preview?.name ?? baseName(path)}」有未保存的修改，确定关闭吗？`)) {
        return false
      }
      const next = fileTabs.filter((item) => !samePath(item.path, path))
      setFileTabs(next)
      if (samePath(activeFilePath, path)) {
        const fallback = next[Math.min(index, next.length - 1)]?.path ?? null
        setActiveFilePath(fallback)
        if (!fallback) setPreviewTab('app')
      }
      return true
    },
    [activeFilePath, fileTabs],
  )

  // 批量关闭（其他/右侧/全部）只确认一次，避免脏文件多时连续弹窗。
  const closeFileTabs = useCallback(
    (paths: string[], force = false): void => {
      const closing = fileTabs.filter((tab) => paths.some((path) => samePath(path, tab.path)))
      const dirtyCount = closing.filter(
        (tab) =>
          tab.editing &&
          tab.preview?.kind === 'text' &&
          tab.draft !== (tab.preview.text ?? ''),
      ).length
      if (dirtyCount && !force && !window.confirm(`${dirtyCount} 个文件有未保存的修改，确定关闭吗？`)) {
        return
      }
      const next = fileTabs.filter((tab) => !paths.some((path) => samePath(path, tab.path)))
      setFileTabs(next)
      if (activeFilePath && paths.some((path) => samePath(path, activeFilePath))) {
        setActiveFilePath(next[next.length - 1]?.path ?? null)
        if (!next.length) setPreviewTab('app')
      }
      setTabMenu(null)
    },
    [activeFilePath, fileTabs],
  )

  const openExternalFile = useCallback(async (path: string): Promise<void> => {
    if (!root) return
    try {
      await api().openPath(path, root)
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error) })
    }
  }, [root])

  const startFileEditing = useCallback((): void => {
    if (!filePreviewPath || !filePreview || filePreview.kind !== 'text' || !filePreview.editable) return
    setFileTabs((current) =>
      current.map((tab) =>
        samePath(tab.path, filePreviewPath)
          ? { ...tab, draft: tab.preview?.text ?? '', editing: true, saveError: null }
          : tab,
      ),
    )
  }, [filePreview, filePreviewPath])

  const cancelFileEditing = useCallback((): void => {
    if (!filePreviewPath || fileSaving) return
    if (!discardFileEdit()) return
    setFileTabs((current) =>
      current.map((tab) =>
        samePath(tab.path, filePreviewPath)
          ? { ...tab, editing: false, draft: '', saveError: null }
          : tab,
      ),
    )
  }, [discardFileEdit, filePreviewPath, fileSaving])

  const saveFileEdits = useCallback(async (): Promise<void> => {
    if (!activeFileTab || !root) return
    const tab = activeFileTab
    if (!tab.editing || !tab.preview || tab.preview.kind !== 'text' || tab.saving) return
    if (tab.draft === (tab.preview.text ?? '')) return
    const expectedVersion = tab.preview.version
    if (!expectedVersion) {
      setFileTabs((current) =>
        current.map((item) =>
          samePath(item.path, tab.path)
            ? { ...item, saveError: '缺少文件版本，请重新打开文件' }
            : item,
        ),
      )
      return
    }

    // 保存期间把 textarea 设为只读，确保下面提交的就是用户按下保存时的内容。
    const draft = tab.draft
    const path = tab.path
    setFileTabs((current) =>
      current.map((item) =>
        samePath(item.path, path) ? { ...item, saving: true, saveError: null } : item,
      ),
    )
    try {
      let result = await window.personWorkbench.files.writeFile(root, path, draft, expectedVersion, false)
      if (result.conflict) {
        // 磁盘版本已经变了：必须让用户确认覆盖，不能静默丢掉别人的修改。
        const overwrite = window.confirm('文件已在磁盘上修改。继续保存会覆盖磁盘上的版本，是否继续？')
        if (!overwrite) {
          setFileTabs((current) =>
            current.map((item) =>
              samePath(item.path, path)
                ? { ...item, saving: false, saveError: '文件已在磁盘上修改，未保存' }
                : item,
            ),
          )
          return
        }
        result = await window.personWorkbench.files.writeFile(
          root,
          path,
          draft,
          result.currentVersion ?? expectedVersion,
          true,
        )
      }
      if (!result.ok || !result.version) {
        setFileTabs((current) =>
          current.map((item) =>
            samePath(item.path, path)
              ? { ...item, saving: false, saveError: result.conflict ? '文件仍在被修改，未保存' : '保存失败' }
              : item,
          ),
        )
        return
      }
      setFileTabs((current) =>
        current.map((item) =>
          samePath(item.path, path) && item.preview
            ? {
                ...item,
                preview: {
                  ...item.preview,
                  text: draft,
                  size: result.size ?? item.preview.size,
                  version: result.version,
                },
                draft,
                saving: false,
              }
            : item,
        ),
      )
    } catch (error) {
      setFileTabs((current) =>
        current.map((item) =>
          samePath(item.path, path) ? { ...item, saving: false, saveError: errorText(error) } : item,
        ),
      )
    }
  }, [activeFileTab, root])

  useEffect(() => {
    if (!fileEditing || previewTab !== 'file') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveFileEdits()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [fileEditing, previewTab, saveFileEdits])

  useEffect(() => {
    // 根目录变了，旧预览可能已经不在工作区内；直接清空所有文件 tab，避免读到越界路径。
    setPreviewTab('app')
    setFileTabs([])
    setActiveFilePath(null)
    setTabMenu(null)
  }, [root])

  const toggleDir = (entry: DevTreeEntry): void => {
    const opening = !expanded[entry.path]
    setExpanded((current) => ({ ...current, [entry.path]: opening }))
    // 初始树到第 3 层为止，更深的目录没有 children。展开时补读这一层；
    // 否则点击只会翻转箭头，看起来“点了也不展开”。
    if (!opening || !root || !entry.dir || entry.children !== undefined) return
    if (loadingDirsRef.current.has(entry.path)) return
    loadingDirsRef.current.add(entry.path)
    void api()
      .request<DevTreeResponse>(`/tree?path=${encodeURIComponent(entry.path)}&depth=1`)
      .then((result) => {
        setTree((current) =>
          current ? replaceTreeDir(current, root, entry.path, result.tree.entries)[0] : current,
        )
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
      .finally(() => loadingDirsRef.current.delete(entry.path))
    // 初始扫描只看两层；展开更深的目录时顺手探测一次，识别到项目就在行尾补启动图标。
    void api()
      .request<{ detected?: DevRunnable }>(`/inspect?path=${encodeURIComponent(entry.path)}`)
      .then((result) => {
        const detected = result?.detected
        if (!detected || (!detected.runnable && !detected.hbuilderx)) return
        setScan((current) => {
          if (!current) return current
          const projects = [
            ...(current.projects ?? []),
            { ...detected, path: entry.path, name: detected.name || entry.name },
          ].filter(
            (item, index, list) =>
              list.findIndex((other) => samePath(other.path, item.path)) === index,
          )
          return { ...current, projects, runnable: projects.filter((item) => item.runnable) }
        })
      })
      .catch(() => {
        // 探测失败（无权限/竞赛删除）不影响展开，图标等下次扫描。
      })
  }

  const startServer = (): void => {
    if (!activePath) return
    startTarget(activePath)
  }

  const stopServer = (): void => {
    autoPreviewPathRef.current = null
    const id = activeProject?.id || server?.id
    if (!id) return
    void runAction('stop', () => api().request('/server', 'POST', { action: 'stop', id }), '已停止')
  }

  const toggleHotReload = (): void => {
    if (!activePath) return
    if (!hotInfo || !hotInfo.supported) {
      setNotice({ tone: 'error', text: hotInfo?.reason ?? '项目不支持热更新' })
      return
    }
    if (hotEnabled) {
      setHotEnabled(false)
      localStorage.setItem(HOT_KEY, '0')
      void window.personWorkbench.hotReload.stop(activePath)
      setHotStatus(null)
      return
    }
    if (!hotInfo.devtools) {
      if (!window.confirm('项目还没有 spring-boot-devtools。现在添加到 pom.xml？添加后需要重启应用。')) return
      void (async () => {
        try {
          const result = await window.personWorkbench.hotReload.addDevtools(activePath)
          setHotInfo(result.inspection)
          setNotice({ tone: 'ok', text: result.message })
        } catch (error) {
          setNotice({ tone: 'error', text: errorText(error) })
        }
      })()
      return
    }
    setHotEnabled(true)
    localStorage.setItem(HOT_KEY, '1')
  }

  const clearLogs = (): void => {
    const id = activeProject?.id || server?.id
    if (!id || !activePath) return
    const key = sessionKey(activePath)
    void runAction('clear', () => api().request('/server', 'POST', { action: 'clear', id }), '日志已清空').then(
      (ok) => {
        if (ok) setLogsByPath((current) => ({ ...current, [key]: [] }))
      },
    )
  }

  const buildProject = (): void => {
    if (activePath) buildProjectAt(activePath)
  }

  const deployProject = (target?: DevTarget): void => {
    if (!activePath) return
    void runAction(
      'deploy',
      async () => {
        const env = await envFor(activePath)
        return api().request('/deploy', 'POST', {
          path: activePath,
          target: target?.id ?? '',
          skipBuild,
          env,
        })
      },
      '已开始部署',
    )
  }

  const pickFolder = (): void => {
    void api()
      .pickFolder()
      .then((picked) => {
        // 切工作区会清空预览；有未保存草稿时先让用户确认，不能静默丢修改。
        if (picked && !samePath(picked, root) && !discardFileEdit()) return
        if (picked) setRoot(picked)
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const workspaceOptions = useMemo<DevWorkspace[]>(() => {
    const options: DevWorkspace[] = []
    const seen = new Set<string>()
    // 原生 select 的 value 必须和 option 的字符串完全一致，所以这里统一用
    // 原始 path 作为 value，只把归一化后的路径用于去重。
    // 来源：当前目录 + 最近打开目录 + DSH 工作区。
    // 项目不是 DSH workspace，只把 /workspaces 当来源时，切走后项目就会
    // 从下拉里消失；最近目录保证“选过的 project 还在”。
    const push = (item: DevWorkspace): void => {
      if (!item.path) return
      const key = item.path.replace(/[\\/]+$/, '').toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      options.push(item)
    }
    if (root) push({ id: 'current', path: root, title: baseName(root) })
    for (const path of recentRoots) push({ id: `recent:${path}`, path, title: baseName(path) })
    for (const item of workspaces) push(item)
    return options
  }, [workspaces, root, recentRoots])

  const openFileMenuAt = (x: number, y: number, target: FileTarget | null): void => {
    if (!root) return
    setFileMenu({
      // 菜单是 fixed 定位；贴边右键时往回收，避免跑出窗口。
      x: Math.max(8, Math.min(x, window.innerWidth - 198)),
      y: Math.max(8, Math.min(y, window.innerHeight - 248)),
      target,
    })
  }

  const openFileMenu = (
    event: ReactMouseEvent<HTMLElement>,
    target: FileTarget | null,
  ): void => {
    openFileMenuAt(event.clientX, event.clientY, target)
  }

  const menuParent = (): string | null => {
    if (!root) return null
    if (!fileMenu?.target) return root
    return fileMenu.target.dir ? fileMenu.target.path : parentPath(fileMenu.target.path)
  }

  const beginCreate = (mode: 'file' | 'folder'): void => {
    const parent = menuParent()
    if (!parent) return
    setFileMenu(null)
    setFilePrompt({ mode, parent, value: '' })
  }

  const beginRename = (): void => {
    const target = fileMenu?.target
    if (!target) return
    setFileMenu(null)
    setFilePrompt({
      mode: 'rename',
      parent: parentPath(target.path),
      path: target.path,
      value: target.name,
    })
  }

  const copyFilePath = (path: string): void => {
    setFileMenu(null)
    void window.personWorkbench.clipboard
      .writeText(path)
      .then(() => setNotice({ tone: 'ok', text: '路径已复制' }))
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const revealFile = (path: string): void => {
    setFileMenu(null)
    if (!root) return
    void window.personWorkbench.files
      .reveal(root, path)
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const trashFile = (): void => {
    const target = fileMenu?.target
    if (!root || !target) return
    setFileMenu(null)
    // 正在运行或已在 tab 里的目录先不动：改名/删除会让运行目标瞬间失效。
    if (
      target.dir &&
      ((activePath && isPathUnder(activePath, target.path)) ||
        openPaths.some((path) => isPathUnder(path, target.path)))
    ) {
      setNotice({ tone: 'error', text: '这个目录正在运行或已打开，先停止并关闭后再删除' })
      return
    }
    if (!window.confirm(`移到回收站？\n${target.path}`)) return
    void window.personWorkbench.files
      .trash(root, target.path)
      .then(async () => {
        if (selected && isPathUnder(selected, target.path)) setSelected(null)
        await refreshTree()
        setNotice({ tone: 'ok', text: '已移到回收站' })
      })
      .catch((error) => setNotice({ tone: 'error', text: errorText(error) }))
  }

  const submitFilePrompt = (event?: { preventDefault: () => void }): void => {
    event?.preventDefault()
    if (!root || !filePrompt || fileBusy) return
    const name = filePrompt.value.trim()
    if (!name) return
    setFileBusy(true)
    void (async () => {
      try {
        let nextPath: string
        if (filePrompt.mode === 'file') {
          nextPath = await window.personWorkbench.files.createFile(root, filePrompt.parent, name)
        } else if (filePrompt.mode === 'folder') {
          nextPath = await window.personWorkbench.files.createFolder(root, filePrompt.parent, name)
        } else {
          nextPath = await window.personWorkbench.files.rename(
            root,
            filePrompt.path ?? '',
            name,
          )
        }
        const source = filePrompt.path
        setFilePrompt(null)
        if (filePrompt.mode === 'folder') {
          setExpanded((current) => ({ ...current, [filePrompt.parent]: true }))
        }
        if (source && filePrompt.mode === 'rename') {
          setExpanded((current) => {
            const next: Record<string, boolean> = {}
            for (const [key, value] of Object.entries(current)) {
              next[isPathUnder(key, source) ? nextPath + key.slice(source.length) : key] = value
            }
            return next
          })
          setSelected((current) =>
            current && isPathUnder(current, source)
              ? nextPath + current.slice(source.length)
              : current,
          )
        } else {
          setSelected(nextPath)
        }
        await refreshTree()
        setNotice({
          tone: 'ok',
          text:
            filePrompt.mode === 'rename'
              ? '已重命名'
              : filePrompt.mode === 'folder'
                ? '文件夹已创建'
                : '文件已创建',
        })
      } catch (error) {
        setNotice({ tone: 'error', text: errorText(error) })
      } finally {
        setFileBusy(false)
      }
    })()
  }

  useEffect(() => {
    if (!fileMenu) return
    const close = (): void => setFileMenu(null)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [fileMenu])

  const renderTree = (entry: DevTreeEntry): ReactNode => (
    <TreeRow
      key={entry.path}
      entry={entry}
      depth={0}
      expanded={expanded}
      selected={selected}
      onToggle={toggleDir}
      onSelect={setSelected}
      onOpen={(path) => void previewFile(path)}
      onMenu={(event, item) =>
        openFileMenu(event, { path: item.path, name: item.name, dir: item.dir })
      }
      project={projectForPath(entry.path)}
      serverStatus={serverStatusForPath(entry.path)}
      projectFor={projectForPath}
      serverStatusFor={serverStatusForPath}
      onLaunch={launchProject}
      onStop={stopProject}
      onConfig={openProjectConfig}
    />
  )

  // 一次高亮整份文件，再和左侧行号一起渲染；按行高亮会打断跨行的注释/字符串。
  const fileCode = useMemo(() => {
    if (filePreview?.kind !== 'text') return null
    const source = (filePreview.text ?? '').split('\n').slice(0, 4000).join('\n')
    const language = syntaxLanguageFor(filePreview.name)
    let html: string
    try {
      html = language
        ? hljs.highlight(source, { language, ignoreIllegals: true }).value
        : escapeCodeHtml(source)
    } catch {
      html = escapeCodeHtml(source)
    }
    return { html, lines: source.split('\n').length }
  }, [filePreview])

  const finishSideDrag = useCallback((): void => {
    const drag = sideDragRef.current
    if (!drag) return
    sideDragRef.current = null
    if (sideRafRef.current !== null) {
      cancelAnimationFrame(sideRafRef.current)
      sideRafRef.current = null
    }
    onDevSideWidthChange(drag.latest)
    setSideDragging(false)
    document.body.classList.remove('dragging-side')
    const splitter = sideSplitRef.current
    if (splitter?.hasPointerCapture(drag.pointerId)) {
      splitter.releasePointerCapture(drag.pointerId)
    }
  }, [onDevSideWidthChange])

  useEffect(() => {
    const end = (): void => finishSideDrag()
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
      document.body.classList.remove('dragging-side')
    }
  }, [finishSideDrag])

  // 文件树宽度也允许拖；和左/右分栏一样用 pointer capture，避免鼠标
  // 移动到预览 iframe 后事件被网页吃掉。
  const startSideDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    sideDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: devSideWidth,
      latest: devSideWidth,
    }
    setSideDragging(true)
    document.body.classList.add('dragging-side')
  }

  const moveSideDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = sideDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      finishSideDrag()
      return
    }
    drag.latest = Math.max(
      MIN_DEV_SIDE_WIDTH,
      Math.min(maxDevSideWidth, drag.startWidth + event.clientX - drag.startX),
    )
    if (sideRafRef.current !== null) return
    sideRafRef.current = requestAnimationFrame(() => {
      sideRafRef.current = null
      const current = sideDragRef.current
      if (current) onDevSideWidthChange(current.latest)
    })
  }

  return (
    <div className="dev-pane">
      <div className="dev-head">
        <span className="dev-title">开发工作台</span>
        <select
          className="dev-select"
          value={root ?? ''}
          onChange={(event) => {
            const next = event.target.value || null
            // 切工作区会清空预览；有未保存草稿时先让用户确认，不能静默丢修改。
            if (!samePath(next, root) && !discardFileEdit()) return
            setRoot(next)
          }}
          disabled={!workspaceOptions.length}
        >
          <option value="">选择工作区</option>
          {workspaceOptions.map((item) => (
            <option key={`${item.id}:${item.path}`} value={item.path}>
              {item.title || baseName(item.path)}
            </option>
          ))}
        </select>
        <button type="button" onClick={pickFolder} disabled={!port} title="选择一个本地文件夹作为工作区">
          打开文件夹
        </button>
        <button
          type="button"
          onClick={() => setReloadKey((value) => value + 1)}
          disabled={!root}
          title="重新读取目录树、Git 信息和运行状态"
        >
          刷新
        </button>
        <button
          type="button"
          className={`dev-env${environment?.resolved?.blocking || environment?.resolved?.warnings.length ? ' is-warn' : ''}`}
          onClick={() => setEnvOpen(true)}
          title="环境设置：检测/配置 JDK、Maven、本地仓库和 Git"
        >
          环境{environment?.resolved?.blocking ? ' !' : ''}
        </button>
      </div>

      <div className="dev-body">
        <aside className="dev-side" style={{ width: devSideWidth }}>
          <section className="dev-section dev-files">
            <div className="dev-section-head">
              <span>文件</span>
              <input
                className="dev-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索文件"
                spellCheck={false}
                disabled={!root}
              />
              <button
                type="button"
                className="dev-files-more"
                title="文件操作"
                disabled={!root}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect()
                  openFileMenuAt(rect.right - 190, rect.bottom + 4, null)
                }}
              >
                ⋯
              </button>
            </div>
            <div
              className="dev-tree"
              onContextMenu={(event) => {
                if ((event.target as HTMLElement).closest('.tree-row')) return
                event.preventDefault()
                openFileMenu(event, null)
              }}
            >
              {treeError ? <div className="dev-note error">{treeError}</div> : null}
              {!tree && !treeError ? <div className="dev-note">读取目录…</div> : null}
              {query.trim() ? (
                searching ? (
                  <div className="dev-note">搜索中…</div>
                ) : results && results.length ? (
                  results.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      className={`tree-row tree-result${selected === item.path ? ' is-selected' : ''}`}
                      title={item.path}
                      onClick={() => {
                        setSelected(item.path)
                        void previewFile(item.path)
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        openFileMenu(event, {
                          path: item.path,
                          name: item.rel || item.name || baseName(item.path),
                          dir: false,
                        })
                      }}
                    >
                      <span className="tree-name">{item.rel || item.name}</span>
                      <span className="tree-path">{item.path}</span>
                    </button>
                  ))
                ) : (
                  <div className="dev-note">没有匹配的文件</div>
                )
              ) : (
                tree?.map(renderTree)
              )}
            </div>
          </section>

          {publishHost ? createPortal(
            <section className="dev-section dev-publish">
              <div className="dev-section-head">
                <span>{publishTab === 'publish' ? '发布' : '服务器'}</span>
                {publishTab === 'publish' && activePath ? (
                  <span className="dev-sub">{baseName(activePath)}</span>
                ) : null}
                <div className="dev-publish-tabs">
                  <button
                    type="button"
                    className={publishTab === 'publish' ? 'is-active' : ''}
                    onClick={() => setPublishTab('publish')}
                  >
                    发布
                  </button>
                  <button
                    type="button"
                    className={publishTab === 'ssh' ? 'is-active' : ''}
                    onClick={() => setPublishTab('ssh')}
                  >
                    服务器
                  </button>
                </div>
              </div>

              <div className={`dev-publish-body${publishTab === 'ssh' ? ' is-server' : ''}`}>
                {publishTab === 'publish' ? (
                  <>
            <div className="dev-actions">
              <button type="button" disabled={!activePath} onClick={() => setGitPath(activePath)}>Git</button>
            </div>

            <div className="dev-targets">
              {targets.length ? (
                targets.map((target) => (
                  <div className="dev-target" key={target.id}>
                    <div className="dev-target-name">
                      {target.name || target.type || target.id}
                      <span className="dev-muted">{target.env || ''}</span>
                    </div>
                    <button type="button" onClick={() => deployProject(target)} disabled={Boolean(busy)}>
                      部署
                    </button>
                  </div>
                ))
              ) : (
                <div className="dev-muted">未配置发布目标</div>
              )}
              <div className="dev-actions">
                <button type="button" onClick={buildProject} disabled={Boolean(busy)}>
                  构建
                </button>
                <label className="dev-check">
                  <input
                    type="checkbox"
                    checked={skipBuild}
                    onChange={(event) => setSkipBuild(event.target.checked)}
                  />
                  跳过构建
                </label>
              </div>
              {lastDeploy ? (
                <div className="dev-muted">
                  上次部署：{lastDeploy.status || ''} · {lastDeploy.targetName || lastDeploy.target || ''}
                </div>
              ) : null}
            </div>
                  </>
                ) : null}
                <SshPanel active={publishTab === 'ssh'} />
              </div>
          </section>,
          publishHost,
        ) : null}
        </aside>

        <div
          ref={sideSplitRef}
          className="dev-side-splitter"
          onPointerDown={startSideDrag}
          onPointerMove={moveSideDrag}
          onPointerUp={finishSideDrag}
          onPointerCancel={finishSideDrag}
          onLostPointerCapture={finishSideDrag}
          onDoubleClick={() => onDevSideWidthChange(Math.min(maxDevSideWidth, DEFAULT_LAYOUT.devSideWidth))}
        />

        <section className="dev-main">
          {fileTabs.length ? (
            <div className="dev-open-tabs">
              <button
                type="button"
                className={previewTab === 'app' ? 'is-active' : ''}
                onClick={() => setPreviewTab('app')}
              >
                应用预览
              </button>
              {fileTabs.map((tab) => {
                const dirty =
                  tab.editing &&
                  tab.preview?.kind === 'text' &&
                  tab.draft !== (tab.preview.text ?? '')
                const active = previewTab === 'file' && samePath(tab.path, activeFilePath)
                return (
                  <div
                    key={tab.path}
                    className={`dev-open-file-tab${active ? ' is-active' : ''}`}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      setTabMenu({
                        x: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)),
                        y: Math.max(8, Math.min(event.clientY, window.innerHeight - 150)),
                        path: tab.path,
                      })
                    }}
                  >
                    <button
                      type="button"
                      className="dev-open-file-name"
                      title={tab.path}
                      onClick={() => {
                        setActiveFilePath(tab.path)
                        setPreviewTab('file')
                      }}
                    >
                      {tab.preview?.name ?? baseName(tab.path)}
                      {dirty ? (
                        <span className="dev-file-dirty" title="有未保存的修改">
                          {' '}
                          ●
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="dev-open-file-close"
                      title="关闭文件预览"
                      onClick={() => closeFileTab(tab.path)}
                    >
                      ×
                    </button>
                  </div>
                )
              })}
            </div>
          ) : null}

          <div className={`dev-app-view${previewTab === 'file' ? ' is-hidden' : ''}`}>
          <div className="dev-preview-head">
            <div className="dev-tabs">
              {!isMiniprogram ? (
                <button
                  type="button"
                  className={view === 'preview' ? 'is-active' : ''}
                  onClick={() => {
                    autoPreviewPathRef.current = null
                    setView('preview')
                  }}
                >
                  预览
                </button>
              ) : null}
              <button
                type="button"
                className={view === 'logs' ? 'is-active' : ''}
                onClick={() => {
                  autoPreviewPathRef.current = null
                  setView('logs')
                }}
              >
                日志
              </button>
            </div>
            {!isMiniprogram ? (
              <div className="dev-view-mode" title="预览宽度">
                <button
                  type="button"
                  className={previewMode === 'web' ? 'is-active' : ''}
                  onClick={() => setPreviewMode('web')}
                  disabled={!activePath}
                >
                  Web
                </button>
                <button
                  type="button"
                  className={previewMode === 'h5' ? 'is-active' : ''}
                  onClick={() => setPreviewMode('h5')}
                  disabled={!activePath}
                >
                  H5
                </button>
              </div>
            ) : null}
            {previewMode === 'h5' && !isMiniprogram ? (
              <>
                <select
                  className="dev-device-select"
                  value={h5Device.id}
                  onChange={(event) => setH5Device(event.target.value)}
                  title="H5 设备（真实逻辑视口与 DPR）"
                  aria-label="H5 设备"
                  disabled={!activePath}
                >
                  {H5_DEVICES.map((device) => (
                    <option key={device.id} value={device.id}>
                      {h5DeviceLabel(device)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="dev-phone-access"
                  onClick={() => void openPhoneAccess()}
                  disabled={!running || !previewUrl}
                  title="用手机扫码打开"
                >
                  手机访问
                </button>
              </>
            ) : null}
            {!isMiniprogram ? (
              <button
                type="button"
                className={`dev-hot${hotEnabled ? ' is-on' : ''} is-${hotPhase}`}
                onClick={toggleHotReload}
                disabled={!activePath || !hotInfo || !hotInfo.supported}
                title={hotTitle}
              >
                <span className={`dev-hot-dot is-${hotPhase}`} />
                热更新
              </button>
            ) : null}
            <div className="dev-actions">
              {view === 'preview' && !isMiniprogram ? (
                <>
                  <button
                    type="button"
                    onClick={refreshPreview}
                    disabled={!hasPreview}
                    title="刷新预览页面"
                  >
                    刷新预览
                  </button>
                  <button
                    type="button"
                    onClick={openPreviewDevtools}
                    disabled={!hasPreview}
                    title="打开预览的 DevTools"
                  >
                    DevTools
                  </button>
                </>
              ) : null}
              {isMiniprogram ? (
                <button
                  type="button"
                  className="primary"
                  onClick={buildProject}
                  disabled={Boolean(busy) || !activeBuildCommand}
                  title={
                    activeBuildCommand
                      ? activeBuildCommand
                      : '没有构建命令，先在配置里填写（例如 npm run build:mp-weixin）'
                  }
                >
                  构建小程序
                </button>
              ) : running || starting ? (
                // 启动/安装阶段也要能中断：进程已经拉起，但端口还没就绪时，
                // 只显示禁用的「启动」会让用户只能等超时或去杀进程。
                <button type="button" onClick={stopServer} disabled={Boolean(busy)}>
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  onClick={startServer}
                  disabled={!activePath || Boolean(busy)}
                >
                  启动
                </button>
              )}
              {!isMiniprogram ? (
                <button type="button" onClick={buildProject} disabled={Boolean(busy)}>
                  构建
                </button>
              ) : null}
              <button type="button" onClick={clearLogs} disabled={!server || Boolean(busy)}>
                清空
              </button>
              {!isMiniprogram ? (
                <button
                  type="button"
                  onClick={openPreviewExternal}
                  disabled={!previewUrl}
                >
                  浏览器
                </button>
              ) : null}
            </div>
          </div>

          <div className="dev-run-tabs">
            {openPaths.map((path) => {
              const tab = serverForPath(path)
              const active = samePath(activePath, path)
              const closable = tabClosable(tab?.status) && !busy
              return (
                <div className={`dev-run-tab${active ? ' is-active' : ''}`} key={path}>
                  <button
                    type="button"
                    className="dev-run-tab-main"
                    title={path}
                    onClick={() => {
                      setActivePath(path)
                      autoPreviewPathRef.current = null
                      setView(previewKnownFor(path) ? 'preview' : 'logs')
                    }}
                  >
                    <span className={`dev-dot ${tab?.status ?? 'stopped'}`} />
                    <span className="dev-run-tab-name">{relativeLabel(path, root)}</span>
                    <span className="dev-muted">{serverLabel(tab?.status)}</span>
                  </button>
                  <button
                    type="button"
                    className="dev-run-tab-close"
                    title={closable ? '关闭标签' : '先停止应用再关闭'}
                    disabled={!closable}
                    onClick={() => closeTab(path)}
                  >
                    ×
                  </button>
                </div>
              )
            })}
            </div>

          <div className="dev-server-line">
            <span className={`dev-dot ${server?.status ?? 'stopped'}`} />
            <span>{serverLabel(server?.status)}</span>
            <span className="dev-muted">
              {isMiniprogram
                ? activeBuildCommand
                  ? `构建：${activeBuildCommand}`
                  : '未配置构建命令'
                : activeTarget?.devCommand || server?.command || '未探测到启动命令'}
            </span>
            <span className="dev-spacer" />
            <span className="dev-muted">{isMiniprogram ? '微信小程序 · mp-weixin' : previewUrl}</span>
          </div>

          <div className="dev-preview-body">
            {isMiniprogram ? (
              <div className="dev-note">
                微信小程序不能网页预览；构建后在微信开发者工具里打开 unpackage/dist/build/mp-weixin。
              </div>
            ) : null}
            {view === 'preview' && hasPreview ? (
              <div
                className={`dev-preview-stage${previewMode === 'h5' ? ' is-h5' : ''}`}
                ref={previewStageRef}
              >
                {previewMode === 'h5' ? (
                  <div
                    className="dev-preview-phone"
                    style={{ width: h5FrameWidth, height: h5FrameHeight }}
                  >
                    <div
                      className="dev-preview-phone-inner"
                      style={{
                        width: h5Device.width,
                        height: h5Device.height,
                        transform: `scale(${h5PreviewScale})`,
                      }}
                    >
                      <EmbeddedPreview
                        url={previewUrl ?? ''}
                        width={h5Device.width}
                        height={h5Device.height}
                        webviewRef={previewWebviewRef}
                        onGuest={handlePreviewGuest}
                        onError={handlePreviewError}
                      />
                    </div>
                  </div>
                ) : previewStage.width > 0 && previewStage.height > 0 ? (
                  <EmbeddedPreview
                    url={previewUrl ?? ''}
                    width={Math.round(previewStage.width)}
                    height={Math.round(previewStage.height)}
                    webviewRef={previewWebviewRef}
                    onGuest={handlePreviewGuest}
                    onError={handlePreviewError}
                  />
                ) : null}
                {previewError ? <div className="dev-preview-error">{previewError}</div> : null}
              </div>
            ) : null}
            {view === 'logs' || (!hasPreview && logs.length > 0) ? (
              <pre className="dev-logs" ref={logsRef} onScroll={onLogsScroll}>{logs.length ? logs.map((line, index) => {
                const tone = logLineTone(line)
                return (
                  <span key={index} className={tone ? `log-line log-${tone}` : 'log-line'}>
                    {line}{index < logs.length - 1 ? '\n' : ''}
                  </span>
                )
              }) : '暂无日志'}</pre>
            ) : !hasPreview ? (
              <div className="dev-empty">
                {isMiniprogram
                  ? activeBuildCommand
                    ? '微信小程序不能网页预览。构建后在微信开发者工具里打开 unpackage/dist/build/mp-weixin。'
                    : '微信小程序不能网页预览。先在配置里填写构建命令（例如 npm run build:mp-weixin）。'
                  : '服务未运行'}
              </div>
            ) : null}
          </div>

          {lastBuild ? (
            <div className="dev-build-line">
              构建：{lastBuild.status || ''} · {lastBuild.name || ''}
              {lastBuild.duration ? ` · ${elapsed(lastBuild.duration)}` : ''}
            </div>
          ) : null}
          </div>
          {previewTab === 'file' ? (
            <div className="dev-file-preview">
              <div className="dev-file-head">
                <span className="dev-file-name">
                  {filePreview?.name ?? (filePreviewPath ? baseName(filePreviewPath) : '文件预览')}
                </span>
                <span className="dev-file-path">
                  {filePreviewPath ? relativeLabel(filePreviewPath, root) : ''}
                </span>
                {filePreview ? <span className="dev-muted">{fileSizeLabel(filePreview.size)}</span> : null}
                {fileDirty ? <span className="dev-file-dirty">未保存</span> : null}
                <span className="dev-spacer" />
                {filePreview?.kind === 'text' && filePreview.editable ? (
                  fileEditing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void saveFileEdits()}
                        disabled={fileSaving || !fileDirty}
                      >
                        {fileSaving ? '保存中…' : '保存'}
                      </button>
                      <button type="button" onClick={cancelFileEditing} disabled={fileSaving}>
                        退出编辑
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={startFileEditing}>
                      编辑
                    </button>
                  )
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (filePreviewPath) void openExternalFile(filePreviewPath)
                  }}
                  disabled={!filePreviewPath}
                >
                  用默认程序打开
                </button>
                {fileSaveError ? (
                  <span className="dev-file-save-error" role="alert">
                    {fileSaveError}
                  </span>
                ) : null}
              </div>
              <div className="dev-file-body">
                {filePreviewLoading ? (
                  <div className="dev-file-empty">
                    <span className="spinner" />
                    <span>读取文件…</span>
                  </div>
                ) : filePreviewError ? (
                  <div className="dev-file-empty">
                    <span>{filePreviewError}</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (filePreviewPath) void previewFile(filePreviewPath)
                      }}
                    >
                      重试
                    </button>
                  </div>
                ) : filePreview?.kind === 'text' && fileEditing ? (
                  <div className="dev-file-editor">
                    <textarea
                      value={fileDraft}
                      onChange={(event) => {
                        const value = event.target.value
                        setFileTabs((current) =>
                          current.map((tab) =>
                            samePath(tab.path, activeFilePath)
                              ? { ...tab, draft: value, saveError: null }
                              : tab,
                          ),
                        )
                      }}
                      readOnly={fileSaving}
                      spellCheck={false}
                      autoFocus
                      wrap="off"
                      aria-label={`编辑 ${filePreview.name}`}
                    />
                  </div>
                ) : filePreview?.kind === 'text' && fileCode ? (
                  <div className="dev-file-code">
                    <div className="dev-code-gutter" aria-hidden="true">
                      {Array.from({ length: fileCode.lines }, (_, index) => (
                        <span key={index}>{index + 1}</span>
                      ))}
                    </div>
                    <pre className="dev-code-highlight">
                      <code
                        // highlight.js 会先转义源码，再生成受控的 span 标记。
                        dangerouslySetInnerHTML={{ __html: fileCode.html }}
                      />
                    </pre>
                  </div>
                ) : filePreview?.kind === 'image' ? (
                  <div className="dev-file-image">
                    <img src={filePreview.dataUrl} alt={filePreview.name} draggable={false} />
                  </div>
                ) : filePreview ? (
                  <div className="dev-file-empty">
                    <span>{filePreview.reason ?? '无法预览这个文件'}</span>
                    <button
                      type="button"
                      onClick={() => {
                        if (filePreviewPath) void openExternalFile(filePreviewPath)
                      }}
                    >
                      用默认程序打开
                    </button>
                  </div>
                ) : null}
                {!fileEditing && filePreview?.kind === 'text' && (filePreview.text?.split('\n').length ?? 0) > 4000 ? (
                  <div className="dev-file-note">文件较长，仅显示前 4000 行。</div>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </div>

      {sideDragging ? (
        <div
          className="drag-shield"
          onPointerMove={moveSideDrag}
          onPointerUp={finishSideDrag}
          onPointerCancel={finishSideDrag}
        />
      ) : null}

      {gitPath && gitPath === activePath ? (
        <GitDialog key={gitPath} path={gitPath} paths={openPaths} onPath={p => { setGitPath(p); setActivePath(p) }} onClose={() => setGitPath(null)} />
      ) : null}

      {qrOpen
        ? createPortal(
            <div
              className="env-overlay qr-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setQrOpen(false)
              }}
            >
              <section className="env-panel qr-panel" role="dialog" aria-modal="true" aria-label="手机访问">
                <div className="env-head">
                  <div>
                    <b>手机访问</b>
                    <span>{h5DeviceLabel(h5Device)}</span>
                  </div>
                  <button type="button" onClick={() => setQrOpen(false)}>
                    关闭
                  </button>
                </div>
                <div className="env-body qr-body">
                  <div className="qr-stage">
                    {qrBusy ? (
                      <span className="spinner" />
                    ) : qrImage ? (
                      <img className="qr-image" src={qrImage} alt="手机访问二维码" />
                    ) : (
                      <div className="qr-error">{qrError || '二维码生成失败'}</div>
                    )}
                  </div>
                  <input
                    className="qr-url"
                    readOnly
                    value={qrUrl || previewUrl}
                    onFocus={(event) => event.currentTarget.select()}
                    aria-label="手机访问地址"
                  />
                  <div className="env-actions">
                    <button type="button" onClick={() => void copyQrUrl()} disabled={!qrUrl}>
                      {qrCopied ? '已复制' : '复制地址'}
                    </button>
                  </div>
                  {qrError && qrImage ? <div className="env-muted qr-copy-error">{qrError}</div> : null}
                  {qrLoopback ? (
                    <div className="env-muted">
                      手机打不开时，启动命令需要加 --host 0.0.0.0，让开发服务器监听局域网。
                    </div>
                  ) : null}
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}

      {tabMenu ? createPortal(
        <div className="file-menu-backdrop" onMouseDown={() => setTabMenu(null)}>
          <div
            className="file-menu"
            style={{ left: tabMenu.x, top: tabMenu.y }}
            role="menu"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button type="button" role="menuitem" onClick={() => closeFileTabs([tabMenu.path])}>
              关闭
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                closeFileTabs(
                  fileTabs.filter((tab) => !samePath(tab.path, tabMenu.path)).map((tab) => tab.path),
                )
              }
            >
              关闭其他
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const index = fileTabs.findIndex((tab) => samePath(tab.path, tabMenu.path))
                closeFileTabs(fileTabs.slice(index + 1).map((tab) => tab.path))
              }}
            >
              关闭右侧
            </button>
            <div className="file-menu-sep" />
            <button
              type="button"
              role="menuitem"
              onClick={() => closeFileTabs(fileTabs.map((tab) => tab.path))}
            >
              全部关闭
            </button>
          </div>
        </div>,
        document.body,
      ) : null}

      {fileMenu ? createPortal(
        <div className="file-menu-backdrop" onMouseDown={() => setFileMenu(null)}>
          <div
            className="file-menu"
            style={{ left: fileMenu.x, top: fileMenu.y }}
            role="menu"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button type="button" role="menuitem" onClick={() => beginCreate('file')}>
              新建文件
            </button>
            <button type="button" role="menuitem" onClick={() => beginCreate('folder')}>
              新建文件夹
            </button>
            {fileMenu.target ? (
              <>
                {(() => {
                  const item = fileMenu.target?.dir
                    ? projectForPath(fileMenu.target.path) ?? {
                        path: fileMenu.target.path,
                        name: fileMenu.target.name,
                        devCommand: '',
                        runnable: false,
                      }
                    : null
                  if (!item) return null
                  const status = serverStatusForPath(item.path)
                  const live = status === 'running' || status === 'starting' || status === 'installing'
                  return (
                    <>
                      {item.miniprogram ? (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={!item.buildCommand}
                            title={item.buildCommand || '先在配置里填写构建命令'}
                            onClick={() => {
                              setFileMenu(null)
                              buildProjectAt(item.path)
                            }}
                          >
                            构建小程序
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => openProjectConfig(item)}
                          >
                            配置构建命令…
                          </button>
                        </>
                      ) : (
                        <>
                          {item.runnable ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setFileMenu(null)
                                launchProject(item)
                              }}
                            >
                              启动
                            </button>
                          ) : null}
                          {live ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setFileMenu(null)
                                stopProject(item.path)
                              }}
                            >
                              停止
                            </button>
                          ) : null}
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => openProjectConfig(item)}
                          >
                            配置启动命令…
                          </button>
                        </>
                      )}
                    </>
                  )
                })()}
                <div className="file-menu-sep" />
                {!fileMenu.target.dir ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const path = fileMenu.target?.path
                      setFileMenu(null)
                      if (path) void openExternalFile(path)
                    }}
                  >
                    用默认程序打开
                  </button>
                ) : null}
                <button type="button" role="menuitem" onClick={beginRename}>
                  重命名
                </button>
                <button type="button" role="menuitem" className="is-danger" onClick={trashFile}>
                  删除
                </button>
              </>
            ) : null}
            <div className="file-menu-sep" />
            <button
              type="button"
              role="menuitem"
              onClick={() => revealFile(fileMenu.target?.path ?? root ?? '')}
            >
              在资源管理器显示
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => copyFilePath(fileMenu.target?.path ?? root ?? '')}
            >
              复制路径
            </button>
            <div className="file-menu-sep" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setFileMenu(null)
                void refreshTree()
              }}
            >
              刷新
            </button>
          </div>
        </div>,
        document.body,
      ) : null}

      {projectConfig ? createPortal(
        <div
          className="file-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !projectSaving) setProjectConfig(null)
          }}
        >
          <form
            className="file-dialog project-config-dialog"
            onSubmit={(event) => {
              event.preventDefault()
              void saveProjectConfig()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !projectSaving) setProjectConfig(null)
            }}
          >
            <div className="file-dialog-title">
              {projectConfig.miniprogram ? '构建配置' : '启动配置'} · {projectConfig.name}
            </div>
            <div className="dev-muted project-config-path">{projectConfig.path}</div>
            {projectConfig.miniprogram ? (
              <label className="project-config-field">
                <span>构建命令</span>
                <input
                  autoFocus
                  value={projectConfig.buildCommand}
                  onChange={(event) =>
                    setProjectConfig({ ...projectConfig, buildCommand: event.target.value })
                  }
                  placeholder="例如 npm run build:mp-weixin"
                  spellCheck={false}
                />
              </label>
            ) : (
              <>
                <label className="project-config-field">
                  <span>启动命令</span>
                  <input
                    autoFocus
                    value={projectConfig.devCommand}
                    onChange={(event) =>
                      setProjectConfig({ ...projectConfig, devCommand: event.target.value })
                    }
                    placeholder="例如 npm run dev:h5"
                    spellCheck={false}
                  />
                </label>
                <label className="project-config-field">
                  <span>端口</span>
                  <input
                    value={projectConfig.port}
                    onChange={(event) =>
                      setProjectConfig({ ...projectConfig, port: event.target.value })
                    }
                    placeholder="留空则从启动日志识别"
                    inputMode="numeric"
                    spellCheck={false}
                  />
                </label>
              </>
            )}
            <div className="file-dialog-actions">
              <button
                type="button"
                onClick={() => setProjectConfig(null)}
                disabled={projectSaving}
              >
                取消
              </button>
              <button type="submit" className="primary" disabled={projectSaving}>
                {projectSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      ) : null}

      {filePrompt ? createPortal(
        <div
          className="file-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setFilePrompt(null)
          }}
        >
          <form
            className="file-dialog"
            onSubmit={submitFilePrompt}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setFilePrompt(null)
            }}
          >
            <div className="file-dialog-title">
              {filePrompt.mode === 'file'
                ? '新建文件'
                : filePrompt.mode === 'folder'
                  ? '新建文件夹'
                  : '重命名'}
            </div>
            <input
              autoFocus
              value={filePrompt.value}
              onChange={(event) => setFilePrompt({ ...filePrompt, value: event.target.value })}
              placeholder="名称"
              aria-label="名称"
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
            <div className="file-dialog-actions">
              <button type="button" onClick={() => setFilePrompt(null)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={!filePrompt.value.trim() || fileBusy}>
                {fileBusy ? '处理中…' : '确定'}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      ) : null}

      {envOpen ? (
        <EnvironmentDialog
          projectPath={activePath ?? root}
          onClose={() => setEnvOpen(false)}
          onChanged={() => {
            void loadEnvironment(activePath ?? root, true)
          }}
        />
      ) : null}

      {notice ? (
        <div className={`dev-toast ${notice.tone}`} onDoubleClick={() => setNotice(null)}>
          {notice.text}
        </div>
      ) : null}
    </div>
  )
}
