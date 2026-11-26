import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import {
  DEFAULT_ENVIRONMENT_ID,
  emptySettings,
  inspectProjectFiles,
  normalizeProjectKey,
  resolveEnvironment,
  toolchainId,
} from '../shared/environment'
import type {
  DefaultEnvironmentPatch,
  EnvironmentProfile,
  EnvironmentSettings,
  EnvironmentState,
  ProjectEnvironmentPatch,
  ProjectEnvironmentSetting,
  ProjectInspection,
  ResolvedEnvironment,
  Toolchain,
  ToolchainKind,
} from '../shared/environment'

interface ExecText {
  stdout: string
  stderr: string
}

interface DetectionCache {
  at: number
  toolchains: Toolchain[]
}

const SETTINGS_FILE = 'environment.json'
const DETECT_TTL = 30_000

function run(file: string, args: string[], timeout = 10_000): Promise<ExecText> {
  return new Promise((resolvePromise, reject) => {
    const windowsScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)
    const command = windowsScript ? process.env.ComSpec || 'cmd.exe' : file
    // 不要自己拼 `""path" args"`：execFile 会再包一层引号，cmd 反而把引号
    // 当成路径的一部分（Maven 的 mvn.cmd 必现）。分开传参让 Node 负责转义。
    const commandArgs = windowsScript ? ['/d', '/c', file, ...args] : args
    execFile(
      command,
      commandArgs,
      {
        windowsHide: true,
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        if (error && !stdout && !stderr) {
          reject(error)
          return
        }
        resolvePromise({ stdout: String(stdout || ''), stderr: String(stderr || '') })
      },
    )
  })
}

async function which(name: string): Promise<string | null> {
  try {
    const result = await run(process.platform === 'win32' ? 'where' : 'which', [name], 5000)
    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (!lines.length) return null
    // Windows 上 where 常把无扩展名的 shell 脚本排在 .cmd 前面（Maven 就是
    // mvn + mvn.cmd 并存）；execFile 只会认 .cmd，所以优先挑可执行包装。
    if (process.platform === 'win32') {
      return lines.find((line) => /\.(cmd|bat|exe)$/i.test(line)) ?? lines[0]
    }
    return lines[0]
  } catch {
    return null
  }
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await stat(path).catch(() => null))
}

function emptyInspection(): ProjectInspection {
  return {
    kind: 'unknown',
    manifest: null,
    javaVersion: null,
    springBoot: false,
    springBootVersion: null,
    wrapper: null,
  }
}

function versionOf(text: string, pattern: RegExp): string {
  return text.match(pattern)?.[1]?.trim() ?? 'unknown'
}

async function detectJdk(javaExe: string, source: Toolchain['source']): Promise<Toolchain | null> {
  const result = await run(javaExe, ['-XshowSettings:properties', '-version']).catch(() => null)
  if (!result) return null
  const text = `${result.stdout}\n${result.stderr}`
  const home = text.match(/java\.home\s*=\s*(.+)/)?.[1]?.trim()
  const root = home || dirname(dirname(javaExe))
  const version =
    text.match(/java\.version\s*=\s*([^\s]+)/)?.[1]?.trim() ??
    versionOf(text, /version\s+"([^"]+)"/)
  if (!root) return null
  return {
    id: toolchainId('jdk', root),
    kind: 'jdk',
    version,
    path: root,
    source,
  }
}

async function detectMaven(mvnExe: string, source: Toolchain['source']): Promise<Toolchain | null> {
  const result = await run(mvnExe, ['-v']).catch(() => null)
  if (!result) return null
  const text = `${result.stdout}\n${result.stderr}`
  const root =
    text.match(/Maven home:\s*(.+)/i)?.[1]?.trim() || dirname(dirname(mvnExe))
  const version = versionOf(text, /Apache Maven\s+([^\s]+)/i)
  if (!root) return null
  return {
    id: toolchainId('maven', root),
    kind: 'maven',
    version,
    path: root,
    source,
  }
}

async function detectSimple(
  kind: 'node' | 'git',
  exe: string,
  source: Toolchain['source'],
): Promise<Toolchain | null> {
  const result = await run(exe, ['--version']).catch(() => null)
  if (!result) return null
  const text = `${result.stdout}\n${result.stderr}`.trim()
  const version = text.match(/(\d+\.\d+\.\d+[^\s]*)/)?.[1] ?? 'unknown'
  return {
    id: toolchainId(kind, dirname(exe)),
    kind,
    version,
    path: dirname(exe),
    source,
  }
}

async function scanJdks(): Promise<Toolchain[]> {
  if (process.platform !== 'win32') return []
  const roots = [
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Eclipse Adoptium'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Java'),
    process.env.LOCALAPPDATA &&
      join(process.env.LOCALAPPDATA, 'Programs', 'Eclipse Adoptium'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft'),
  ].filter((item): item is string => Boolean(item))
  const found: Toolchain[] = []
  for (const root of roots) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || found.length >= 12) continue
      const java = join(root, entry.name, 'bin', 'java.exe')
      if (await exists(java)) {
        const toolchain = await detectJdk(java, 'system')
        if (toolchain && !found.some((item) => item.path.toLowerCase() === toolchain.path.toLowerCase())) {
          found.push(toolchain)
        }
      }
    }
  }
  return found
}

/** 把用户选的 JDK/Maven 目录归一化，并校验它真的包含对应可执行文件。 */
export async function inspectToolchain(
  kind: ToolchainKind,
  rawPath: string,
): Promise<Toolchain> {
  const target = resolve(rawPath)
  const info = await stat(target).catch(() => null)
  if (!info) throw new Error('目录不存在')
  let root = target
  let exe = target
  if (info.isFile()) {
    // 允许用户直接点到 java.exe / mvn.cmd；向上退两级到安装根目录。
    root = dirname(dirname(target))
    exe = target
  } else if (kind === 'jdk') {
    exe = join(root, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  } else if (kind === 'maven') {
    exe = join(root, 'bin', process.platform === 'win32' ? 'mvn.cmd' : 'mvn')
  } else if (kind === 'node') {
    exe = join(root, process.platform === 'win32' ? 'node.exe' : 'bin/node')
  } else {
    exe = join(root, 'bin', process.platform === 'win32' ? 'git.exe' : 'git')
  }
  if (!(await exists(exe))) {
    throw new Error(kind === 'jdk' ? '这个目录下没有 bin/java.exe' : '这个目录下没有 bin/mvn.cmd')
  }
  let toolchain: Toolchain | null = null
  if (kind === 'jdk') toolchain = await detectJdk(exe, 'custom')
  else if (kind === 'maven') toolchain = await detectMaven(exe, 'custom')
  else toolchain = await detectSimple(kind, exe, 'custom')
  if (!toolchain) throw new Error('读不到版本信息')
  return { ...toolchain, path: root }
}

export class EnvironmentService {
  private settings: EnvironmentSettings = emptySettings()
  private loaded = false
  private detection: DetectionCache | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(private readonly userDataDir: string) {}

  private get file(): string {
    return join(this.userDataDir, SETTINGS_FILE)
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = await readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw) as Partial<EnvironmentSettings>
      const base = emptySettings()
      this.settings = {
        ...base,
        ...parsed,
        version: 1,
        environments: Array.isArray(parsed.environments) ? parsed.environments : [],
        projects:
          parsed.projects && typeof parsed.projects === 'object' && !Array.isArray(parsed.projects)
            ? parsed.projects
            : {},
        customToolchains: Array.isArray(parsed.customToolchains) ? parsed.customToolchains : [],
      }
    } catch (error) {
      // 配置坏了不能让应用起不来；另存一份现场，下一次保存会写新文件。
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        await rename(this.file, `${this.file}.broken-${Date.now()}`).catch(() => null)
      }
    }
  }

  private save(): Promise<void> {
    const write = async (): Promise<void> => {
      await mkdir(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      await writeFile(tmp, JSON.stringify(this.settings, null, 2), 'utf8')
      await rename(tmp, this.file)
    }
    this.writeChain = this.writeChain.then(write, write)
    return this.writeChain
  }

  private async systemToolchains(force = false): Promise<Toolchain[]> {
    if (!force && this.detection && Date.now() - this.detection.at < DETECT_TTL) {
      return this.detection.toolchains
    }
    const found: Toolchain[] = []
    const add = (item: Toolchain | null): void => {
      if (!item) return
      if (found.some((entry) => entry.id === item.id)) return
      found.push(item)
    }
    const java = await which('java')
    if (java) add(await detectJdk(java, 'system'))
    const mvn = await which('mvn')
    if (mvn) add(await detectMaven(mvn, 'system'))
    const node = await which('node')
    if (node) add(await detectSimple('node', node, 'system'))
    const git = await which('git')
    if (git) add(await detectSimple('git', git, 'system'))
    for (const item of await scanJdks()) add(item)
    this.detection = { at: Date.now(), toolchains: found }
    return found
  }

  private mergeToolchains(system: Toolchain[]): Toolchain[] {
    const byId = new Map(system.map((item) => [item.id, item]))
    for (const item of this.settings.customToolchains) byId.set(item.id, item)
    return [...byId.values()].sort((left, right) => {
      if (left.kind !== right.kind) return left.kind.localeCompare(right.kind)
      return left.path.localeCompare(right.path)
    })
  }

  private ensureDefault(toolchains: Toolchain[]): void {
    if (!this.settings.environments.length) {
      const jdk = toolchains.find((item) => item.kind === 'jdk') ?? null
      const maven = toolchains.find((item) => item.kind === 'maven') ?? null
      this.settings.environments.push({
        id: DEFAULT_ENVIRONMENT_ID,
        name: '默认环境',
        jdkId: jdk?.id ?? null,
        mavenId: maven?.id ?? null,
        nodeId: toolchains.find((item) => item.kind === 'node')?.id ?? null,
        gitId: toolchains.find((item) => item.kind === 'git')?.id ?? null,
        repoPath: null,
      })
      this.settings.defaultEnvironmentId = DEFAULT_ENVIRONMENT_ID
    }
    if (
      !this.settings.defaultEnvironmentId ||
      !this.settings.environments.some((item) => item.id === this.settings.defaultEnvironmentId)
    ) {
      this.settings.defaultEnvironmentId = this.settings.environments[0]?.id ?? null
    }
    // 首次检测可能先于 Maven 等工具就绪；默认环境里空着的槽位补上当前
    // 可用工具链，避免用户已经装好却还要手动再选一次。只补空值，不覆盖用户选择。
    const active = this.settings.environments.find(
      (item) => item.id === this.settings.defaultEnvironmentId,
    )
    if (active) {
      if (!active.jdkId) active.jdkId = toolchains.find((item) => item.kind === 'jdk')?.id ?? null
      if (!active.mavenId) {
        active.mavenId = toolchains.find((item) => item.kind === 'maven')?.id ?? null
      }
      if (!active.nodeId) {
        active.nodeId = toolchains.find((item) => item.kind === 'node')?.id ?? null
      }
      if (!active.gitId) active.gitId = toolchains.find((item) => item.kind === 'git')?.id ?? null
    }
  }

  async inspectProject(projectPath: string): Promise<ProjectInspection> {
    const target = resolve(projectPath)
    const info = await stat(target).catch(() => null)
    if (!info?.isDirectory()) return emptyInspection()
    const [pom, pkg, mvnw, mvnwCmd, gradlew, gradlewBat] = await Promise.all([
      readFile(join(target, 'pom.xml'), 'utf8').catch(() => null),
      readFile(join(target, 'package.json'), 'utf8').catch(() => null),
      exists(join(target, 'mvnw')),
      exists(join(target, 'mvnw.cmd')),
      exists(join(target, 'gradlew')),
      exists(join(target, 'gradlew.bat')),
    ])
    return inspectProjectFiles({ pomXml: pom, packageJson: pkg, mvnw, mvnwCmd, gradlew, gradlewBat })
  }

  async state(projectPath?: string | null, forceDetect = false): Promise<EnvironmentState> {
    await this.load()
    const system = await this.systemToolchains(forceDetect)
    const toolchains = this.mergeToolchains(system)
    this.ensureDefault(toolchains)
    await this.save()
    const defaultEnvironment =
      this.settings.environments.find((item) => item.id === this.settings.defaultEnvironmentId) ?? null
    const project = projectPath
      ? this.settings.projects[normalizeProjectKey(projectPath)] ?? null
      : null
    const inspection = projectPath ? await this.inspectProject(projectPath) : null
    const resolved =
      projectPath && inspection
        ? resolveEnvironment(this.settings, toolchains, inspection, projectPath, {
            basePath: process.env.PATH || '',
            platform: process.platform,
          })
        : null
    return {
      settings: this.settings,
      toolchains,
      defaultEnvironment,
      project,
      inspection,
      resolved,
    }
  }

  async resolveFor(projectPath: string): Promise<ResolvedEnvironment> {
    const state = await this.state(projectPath, false)
    return (
      state.resolved ??
      resolveEnvironment(state.settings, state.toolchains, state.inspection, projectPath, {
        basePath: process.env.PATH || '',
        platform: process.platform,
      })
    )
  }

  async setDataRoot(rawPath: string): Promise<EnvironmentState> {
    await this.load()
    const target = resolve(rawPath)
    const info = await stat(target).catch(() => null)
    if (!info?.isDirectory()) throw new Error('数据目录不存在')
    // 只创建工作台自己的子目录，不碰用户已有的 Maven 配置。
    await mkdir(join(target, 'cache', 'm2', 'repository'), { recursive: true })
    await mkdir(join(target, 'toolchains'), { recursive: true })
    this.settings.dataRoot = target
    await this.save()
    return this.state()
  }

  async setDefault(patch: DefaultEnvironmentPatch, projectPath?: string | null): Promise<EnvironmentState> {
    await this.load()
    const state = await this.state(projectPath)
    const ids = new Set(state.toolchains.map((item) => item.id))
    let environment =
      this.settings.environments.find((item) => item.id === this.settings.defaultEnvironmentId) ??
      this.settings.environments[0] ??
      null
    if (!environment) {
      environment = { id: DEFAULT_ENVIRONMENT_ID, name: '默认环境' }
      this.settings.environments.push(environment)
      this.settings.defaultEnvironmentId = environment.id
    }
    if (patch.jdkId !== undefined) {
      if (patch.jdkId && !ids.has(patch.jdkId)) throw new Error('JDK 不存在')
      environment.jdkId = patch.jdkId || null
    }
    if (patch.mavenId !== undefined) {
      if (patch.mavenId && !ids.has(patch.mavenId)) throw new Error('Maven 不存在')
      environment.mavenId = patch.mavenId || null
    }
    if (patch.repoPath !== undefined) {
      const repo = String(patch.repoPath || '').trim()
      if (repo && !isAbsolute(repo)) throw new Error('仓库必须是绝对路径')
      environment.repoPath = repo || null
    }
    await this.save()
    return this.state(projectPath, false)
  }

  async setProject(
    projectPath: string,
    patch: ProjectEnvironmentPatch,
  ): Promise<EnvironmentState> {
    await this.load()
    const target = resolve(projectPath)
    const info = await stat(target).catch(() => null)
    if (!info?.isDirectory()) throw new Error('项目目录不存在')
    const key = normalizeProjectKey(target)
    const current = this.settings.projects[key] ?? {}
    const next: ProjectEnvironmentSetting = {
      ...current,
      overrides: { ...(current.overrides ?? {}), ...(patch.overrides ?? {}) },
    }
    if (patch.environmentId !== undefined) next.environmentId = patch.environmentId || null
    const overrides = Object.fromEntries(
      Object.entries(next.overrides ?? {}).filter(([, value]) => Boolean(value)),
    )
    next.overrides = overrides
    if (!next.environmentId && !Object.keys(overrides).length) {
      delete this.settings.projects[key]
    } else {
      this.settings.projects[key] = next
    }
    await this.save()
    return this.state(target, false)
  }

  async addToolchain(kind: ToolchainKind, path: string): Promise<Toolchain> {
    await this.load()
    const toolchain = await inspectToolchain(kind, path)
    this.settings.customToolchains = [
      ...this.settings.customToolchains.filter((item) => item.id !== toolchain.id),
      toolchain,
    ]
    this.detection = null
    await this.save()
    return toolchain
  }

  async chooseDataRoot(window: BrowserWindow | null): Promise<EnvironmentState | null> {
    const options: Electron.OpenDialogOptions = {
      title: '选择工作台数据目录',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    return this.setDataRoot(result.filePaths[0])
  }

  async chooseToolchain(
    kind: ToolchainKind,
    window: BrowserWindow | null,
  ): Promise<Toolchain | null> {
    const options: Electron.OpenDialogOptions = {
      title: kind === 'jdk' ? '选择 JDK 目录' : kind === 'maven' ? '选择 Maven 目录' : '选择工具目录',
      properties: ['openDirectory'],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    return this.addToolchain(kind, result.filePaths[0])
  }

  async chooseFolder(window: BrowserWindow | null, title: string): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      title,
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }
}

export function registerEnvironmentIpc(
  service: EnvironmentService,
  getWindow: () => BrowserWindow | null,
): void {
  ipcMain.handle('env:get-state', (_event, projectPath: unknown, force: unknown) =>
    service.state(typeof projectPath === 'string' ? projectPath : null, force === true),
  )
  ipcMain.handle('env:resolve', (_event, projectPath: unknown) => {
    if (typeof projectPath !== 'string' || !projectPath.trim()) {
      throw new Error('缺少项目路径')
    }
    return service.resolveFor(projectPath)
  })
  ipcMain.handle('env:inspect', (_event, projectPath: unknown) => {
    if (typeof projectPath !== 'string' || !projectPath.trim()) {
      throw new Error('缺少项目路径')
    }
    return service.inspectProject(projectPath)
  })
  ipcMain.handle('env:choose-data-root', () => service.chooseDataRoot(getWindow()))
  ipcMain.handle('env:set-data-root', (_event, value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('数据目录不能为空')
    return service.setDataRoot(value.trim())
  })
  ipcMain.handle('env:set-default', (_event, patch: unknown, projectPath: unknown) =>
    service.setDefault(
      (patch ?? {}) as DefaultEnvironmentPatch,
      typeof projectPath === 'string' ? projectPath : null,
    ),
  )
  ipcMain.handle('env:set-project', (_event, projectPath: unknown, patch: unknown) => {
    if (typeof projectPath !== 'string' || !projectPath.trim()) throw new Error('缺少项目路径')
    return service.setProject(projectPath, (patch ?? {}) as ProjectEnvironmentPatch)
  })
  ipcMain.handle('env:pick-toolchain', (_event, kind: unknown) => {
    if (kind !== 'jdk' && kind !== 'maven' && kind !== 'node' && kind !== 'git') {
      throw new Error('不支持的工具链类型')
    }
    return service.chooseToolchain(kind, getWindow())
  })
  ipcMain.handle('env:pick-folder', (_event, title: unknown) =>
    service.chooseFolder(getWindow(), typeof title === 'string' ? title : '选择目录'),
  )
  ipcMain.handle('env:open-path', async (_event, value: unknown) => {
    const target = typeof value === 'string' ? value.trim() : ''
    if (!target || !isAbsolute(target)) throw new Error('路径无效')
    const error = await shell.openPath(target)
    if (error) throw new Error(error)
    return null
  })
}

export type { EnvironmentProfile, ResolvedEnvironment }
