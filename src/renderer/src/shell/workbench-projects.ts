import { pathKey } from '../features/dev-workbench/project-path'
import { projectRootOfDesign } from '../../../shared/design'

/**
 * 独立工作台的项目登记与作用域会话绑定。
 *
 * 开发工作台沿用 project-session 的 v2 映射；设计、视频各自维护独立映射，
 * 记忆管理会话单独保存。旧版本把视频/设计会话混在开发映射里，这里在首次
 * 读取时做一次只读迁移：原目录、原会话 ID 都不变，只补上工作台归属。
 */

export type ScopedWorkbench = 'design' | 'video'

export interface DesignProject {
  root: string
  name: string
  /** 可选的默认开发项目，仅用于展示和显式交接，不影响设计会话归属。 */
  linkedDevRoot: string | null
  updatedAt: number
}

export interface VideoProject {
  root: string
  name: string
  workspaceRoot: string
  updatedAt: number
}

export interface DesignState {
  active: string | null
  projects: DesignProject[]
}

export interface VideoState {
  activeProject: string | null
  activeWorkspace: string | null
  workspaces: string[]
  projects: VideoProject[]
}

const DESIGN_KEY = 'person-workbench.design-projects.v1'
const VIDEO_KEY = 'person-workbench.video-projects.v1'
const SCOPED_SESSIONS_KEY = 'person-workbench.scoped-sessions.v1'
const LEGACY_DEV_SESSIONS_KEY = 'person-workbench.dev-sessions.v2'
const LEGACY_WORKBENCH_SESSIONS_KEY = 'person-workbench.workbench-sessions.v1'

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as T : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 本地登记写失败只影响下次恢复，不影响本次操作。
  }
}

function readLegacyDevBindings(): Record<string, string> {
  const raw = readJson<Record<string, unknown>>(LEGACY_DEV_SESSIONS_KEY, {})
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value) result[pathKey(key)] = value
  }
  return result
}

function baseName(root: string): string {
  const parts = root.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? root
}

export function readDesignState(): DesignState {
  const stored = readJson<Partial<DesignState>>(DESIGN_KEY, {})
  const projects: DesignProject[] = []
  const seen = new Set<string>()
  const push = (project: DesignProject): void => {
    const key = pathKey(project.root)
    if (!key || seen.has(key)) return
    seen.add(key)
    projects.push({ ...project, root: key })
  }
  for (const item of Array.isArray(stored.projects) ? stored.projects : []) {
    if (!item || typeof item.root !== 'string' || !item.root) continue
    push({
      root: item.root,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : baseName(item.root),
      linkedDevRoot: typeof item.linkedDevRoot === 'string' && item.linkedDevRoot ? item.linkedDevRoot : null,
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
    })
  }
  // 旧数据兼容：把以前直接登记在开发映射里的 design 目录原地登记成设计项目。
  for (const key of Object.keys(readLegacyDevBindings())) {
    if (!/(^|\\)design$/.test(key)) continue
    push({
      root: key,
      name: `${baseName(projectRootOfDesign(key)) || '项目'} · 设计`,
      linkedDevRoot: projectRootOfDesign(key) || null,
      updatedAt: 0,
    })
  }
  const active = typeof stored.active === 'string' && stored.active
    ? pathKey(stored.active)
    : projects[0]?.root ?? null
  return { active: active && projects.some(item => pathKey(item.root) === active) ? active : null, projects }
}

export function writeDesignState(state: DesignState): void {
  writeJson(DESIGN_KEY, state)
}

export function upsertDesignProject(
  state: DesignState,
  input: { root: string; name?: string; linkedDevRoot?: string | null },
): DesignState {
  const key = pathKey(input.root)
  if (!key) return state
  const existing = state.projects.find(item => pathKey(item.root) === key)
  const project: DesignProject = {
    root: key,
    name: (input.name ?? existing?.name ?? baseName(key)).trim() || baseName(key),
    linkedDevRoot: input.linkedDevRoot !== undefined ? input.linkedDevRoot : existing?.linkedDevRoot ?? null,
    updatedAt: Date.now(),
  }
  const projects = existing
    ? state.projects.map(item => pathKey(item.root) === key ? project : item)
    : [...state.projects, project]
  return { active: key, projects }
}

export function removeDesignProject(state: DesignState, root: string): DesignState {
  const key = pathKey(root)
  const projects = state.projects.filter(item => pathKey(item.root) !== key)
  return {
    active: state.active && pathKey(state.active) !== key ? state.active : projects[0]?.root ?? null,
    projects,
  }
}

export function linkDesignProject(state: DesignState, root: string, linkedDevRoot: string | null): DesignState {
  return {
    ...state,
    projects: state.projects.map(item => (
      pathKey(item.root) === pathKey(root) ? { ...item, linkedDevRoot } : item
    )),
  }
}

export function readVideoState(): VideoState {
  const stored = readJson<Partial<VideoState>>(VIDEO_KEY, {})
  const workspaces: string[] = []
  const seenWorkspaces = new Set<string>()
  const pushWorkspace = (root: string): void => {
    const key = pathKey(root)
    if (!key || seenWorkspaces.has(key)) return
    seenWorkspaces.add(key)
    workspaces.push(key)
  }
  for (const item of Array.isArray(stored.workspaces) ? stored.workspaces : []) {
    if (typeof item === 'string' && item) pushWorkspace(item)
  }
  const projects: VideoProject[] = []
  const seenProjects = new Set<string>()
  const pushProject = (project: VideoProject): void => {
    const key = pathKey(project.root)
    if (!key || seenProjects.has(key)) return
    seenProjects.add(key)
    pushWorkspace(project.workspaceRoot)
    projects.push({ ...project, root: key, workspaceRoot: pathKey(project.workspaceRoot) })
  }
  for (const item of Array.isArray(stored.projects) ? stored.projects : []) {
    if (!item || typeof item.root !== 'string' || !item.root) continue
    const workspaceRoot = typeof item.workspaceRoot === 'string' && item.workspaceRoot
      ? item.workspaceRoot
      : item.root
    pushProject({
      root: item.root,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : baseName(item.root),
      workspaceRoot,
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
    })
  }
  // 旧数据兼容：以前挂在开发项目下的 `<项目>/video` 与 `video/projects/<id>` 原地登记为视频项目。
  for (const key of Object.keys(readLegacyDevBindings())) {
    const multi = key.match(/^(.*[\\/]video)[\\/]projects[\\/]([^\\/]+)$/)
    if (multi) {
      pushProject({
        root: key,
        name: multi[2].replace(/-/g, ' '),
        workspaceRoot: multi[1],
        updatedAt: 0,
      })
      continue
    }
    if (/(^|\\)video$/.test(key)) {
      pushProject({
        root: key,
        name: baseName(projectRootOfDesign(key)) || baseName(key),
        workspaceRoot: key,
        updatedAt: 0,
      })
    }
  }
  const activeProject = typeof stored.activeProject === 'string' && stored.activeProject
    ? pathKey(stored.activeProject)
    : null
  const activeWorkspace = typeof stored.activeWorkspace === 'string' && stored.activeWorkspace
    ? pathKey(stored.activeWorkspace)
    : workspaces[0] ?? null
  return {
    activeProject: activeProject && projects.some(item => pathKey(item.root) === activeProject) ? activeProject : null,
    activeWorkspace: activeWorkspace && workspaces.includes(activeWorkspace) ? activeWorkspace : workspaces[0] ?? null,
    workspaces,
    projects,
  }
}

export function writeVideoState(state: VideoState): void {
  writeJson(VIDEO_KEY, state)
}

export function ensureVideoWorkspace(state: VideoState, workspaceRoot: string): VideoState {
  const key = pathKey(workspaceRoot)
  if (!key) return state
  const workspaces = state.workspaces.some(item => pathKey(item) === key)
    ? state.workspaces
    : [...state.workspaces, key]
  return {
    ...state,
    workspaces,
    activeWorkspace: state.activeWorkspace ?? key,
  }
}

export function selectVideoProject(
  state: VideoState,
  input: { root: string; name: string; workspaceRoot: string },
): VideoState {
  const key = pathKey(input.root)
  if (!key) return state
  const existing = state.projects.find(item => pathKey(item.root) === key)
  const name = input.name.trim() || baseName(key)
  const workspaceRoot = pathKey(input.workspaceRoot)
  if (
    existing
    && existing.name === name
    && existing.workspaceRoot === workspaceRoot
    && state.activeProject === key
    && state.workspaces.some(item => pathKey(item) === workspaceRoot)
  ) {
    // 同一选择重复回报时不改动引用，避免触发无意义的持久化与登记同步。
    return state.activeWorkspace === workspaceRoot ? state : { ...state, activeWorkspace: workspaceRoot }
  }
  const project: VideoProject = {
    root: key,
    name,
    workspaceRoot,
    updatedAt: Date.now(),
  }
  const projects = existing
    ? state.projects.map(item => pathKey(item.root) === key ? project : item)
    : [...state.projects, project]
  return {
    ...state,
    workspaces: state.workspaces.some(item => pathKey(item) === project.workspaceRoot)
      ? state.workspaces
      : [...state.workspaces, project.workspaceRoot],
    activeProject: key,
    activeWorkspace: project.workspaceRoot,
    projects,
  }
}

export function forgetVideoProject(state: VideoState, root: string): VideoState {
  const key = pathKey(root)
  const projects = state.projects.filter(item => pathKey(item.root) !== key)
  return {
    ...state,
    projects,
    activeProject: state.activeProject && pathKey(state.activeProject) !== key
      ? state.activeProject
      : projects[0]?.root ?? null,
  }
}

// ---- 作用域会话绑定 ----

interface ScopedSessionsFile {
  version?: number
  sessions?: Record<string, unknown>
}

function readScopedSessions(): Record<string, string> {
  const stored = readJson<ScopedSessionsFile>(SCOPED_SESSIONS_KEY, {})
  const result: Record<string, string> = {}
  if (stored.sessions && typeof stored.sessions === 'object') {
    for (const [key, value] of Object.entries(stored.sessions)) {
      if (typeof value === 'string' && value) result[key] = value
    }
  }
  return result
}

function writeScopedSessions(sessions: Record<string, string>): void {
  writeJson(SCOPED_SESSIONS_KEY, { version: 1, sessions })
}

function scopedKey(workbench: ScopedWorkbench, root: string): string {
  return `${workbench}\u0000${pathKey(root)}`
}

export function scopedSessionFor(workbench: ScopedWorkbench, root: string): string | null {
  const key = scopedKey(workbench, root)
  const direct = readScopedSessions()[key]
  if (direct) return direct
  // 兼容旧版：设计仍使用 workbench-sessions.design，视频仍用开发映射里的片子目录。
  if (workbench === 'design') {
    const legacy = readJson<{ design?: unknown }>(LEGACY_WORKBENCH_SESSIONS_KEY, {})
    if (typeof legacy.design === 'string' && legacy.design && /(^|\\)design$/.test(pathKey(root))) {
      return legacy.design
    }
  }
  const legacyDev = readLegacyDevBindings()[pathKey(root)]
  return legacyDev || null
}

export function setScopedSession(workbench: ScopedWorkbench, root: string, sessionId: string): void {
  const sessions = readScopedSessions()
  sessions[scopedKey(workbench, root)] = sessionId
  writeScopedSessions(sessions)
}

export function clearScopedSession(workbench: ScopedWorkbench, root: string): void {
  const sessions = readScopedSessions()
  const key = scopedKey(workbench, root)
  if (!(key in sessions)) return
  delete sessions[key]
  writeScopedSessions(sessions)
}

export function clearScopedSessionsUnder(
  workbench: ScopedWorkbench,
  prefix: string,
  validRoots: Iterable<string>,
): number {
  const normalized = pathKey(prefix)
  const valid = new Set([...validRoots].map(root => pathKey(root)))
  const sessions = readScopedSessions()
  let removed = 0
  for (const key of Object.keys(sessions)) {
    const separator = key.indexOf('\u0000')
    if (separator < 0 || key.slice(0, separator) !== workbench) continue
    const root = key.slice(separator + 1)
    // 目录边界：projects 不能误匹配 projects-old。
    if (root !== normalized && !root.startsWith(`${normalized}\\`)) continue
    if (valid.has(root)) continue
    delete sessions[key]
    removed += 1
  }
  if (removed) writeScopedSessions(sessions)
  return removed
}

export function scopedSessionsFor(workbench: ScopedWorkbench): Array<[string, string]> {
  const sessions = readScopedSessions()
  const result: Array<[string, string]> = []
  for (const [key, value] of Object.entries(sessions)) {
    const separator = key.indexOf('\u0000')
    if (separator < 0 || key.slice(0, separator) !== workbench) continue
    result.push([key.slice(separator + 1), value])
  }
  return result
}

export function readMemorySession(): string | null {
  const stored = readJson<{ memory?: unknown }>(LEGACY_WORKBENCH_SESSIONS_KEY, {})
  return typeof stored.memory === 'string' && stored.memory ? stored.memory : null
}

export function writeMemorySession(sessionId: string): void {
  const stored = readJson<Record<string, unknown>>(LEGACY_WORKBENCH_SESSIONS_KEY, {})
  writeJson(LEGACY_WORKBENCH_SESSIONS_KEY, { ...stored, memory: sessionId })
}

/** 根据会话 ID 反查它属于哪个工作台，用于后台完成提醒的归属。 */
export function workbenchOwnerOfSession(sessionId: string): ScopedWorkbench | 'memory' | 'dev' | null {
  if (!sessionId) return null
  if (readMemorySession() === sessionId) return 'memory'
  const scoped = readScopedSessions()
  for (const [key, value] of Object.entries(scoped)) {
    if (value !== sessionId) continue
    const separator = key.indexOf('\u0000')
    const workbench = separator > 0 ? key.slice(0, separator) : ''
    if (workbench === 'design' || workbench === 'video') return workbench
  }
  for (const value of Object.values(readLegacyDevBindings())) {
    if (value === sessionId) return 'dev'
  }
  const legacyDesign = readJson<{ design?: unknown }>(LEGACY_WORKBENCH_SESSIONS_KEY, {})
  if (legacyDesign.design === sessionId) return 'design'
  return null
}
