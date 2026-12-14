// 环境模型：工具链、环境、项目绑定。
//
// 这一层刻意不依赖 Electron / Node：纯函数既能被主进程复用，也能被测试直接跑。
// P1 只做“检测 + 选择 + 注入”，安装/下载放到 P2，所以这里没有下载逻辑。

export type ToolchainKind = 'jdk' | 'maven' | 'node' | 'git'

/** Windows 的环境变量名不区分大小写。仅为引擎进程构造副本，避免旧的 Temp/Tmp 抢先生效。 */
export function dshTempEnvironment(
  inherited: Readonly<Record<string, string | undefined>>,
  directory: string,
): Record<string, string | undefined> {
  const env = { ...inherited }
  for (const name of Object.keys(env)) {
    if (/^(temp|tmp|tmpdir)$/i.test(name)) delete env[name]
  }
  return { ...env, TEMP: directory, TMP: directory, TMPDIR: directory }
}

/**
 * 丢掉启动器注入却不完整的 GIT_CONFIG_* 配置。
 *
 * IDE/代理工具会用 GIT_CONFIG_COUNT + GIT_CONFIG_KEY_n/VALUE_n 给子进程塞临时配置；
 * 只要某一对 key/value 缺失，git 在读配置阶段就会直接退出
 * （error: missing config key GIT_CONFIG_KEY_0），工作台的 Git、终端、agent 全部不可用。
 * 这种整组不完整的注入直接丢掉，回退到用户自己的 git 配置；完整的注入原样保留。
 */
export function sanitizeGitEnvironment(
  inherited: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const count = Number.parseInt(inherited.GIT_CONFIG_COUNT ?? '', 10)
  if (!Number.isFinite(count) || count <= 0) return { ...inherited }
  for (let index = 0; index < count; index += 1) {
    if (inherited[`GIT_CONFIG_KEY_${index}`] === undefined || inherited[`GIT_CONFIG_VALUE_${index}`] === undefined) {
      const env = { ...inherited }
      for (const name of Object.keys(env)) {
        if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(name)) delete env[name]
      }
      return env
    }
  }
  return { ...inherited }
}

export interface Toolchain {
  id: string
  kind: ToolchainKind
  version: string
  /** JDK/Maven 的安装根目录；Node/Git 的安装根目录。 */
  path: string
  source: 'system' | 'custom'
}

export interface EnvironmentProfile {
  id: string
  name: string
  jdkId?: string | null
  mavenId?: string | null
  nodeId?: string | null
  gitId?: string | null
  repoPath?: string | null
}

export interface ProjectEnvironmentSetting {
  environmentId?: string | null
  overrides?: {
    jdkId?: string | null
    mavenId?: string | null
    nodeId?: string | null
    gitId?: string | null
    repoPath?: string | null
  }
}

export interface EnvironmentSettings {
  version: 1
  environments: EnvironmentProfile[]
  defaultEnvironmentId: string | null
  projects: Record<string, ProjectEnvironmentSetting>
  customToolchains: Toolchain[]
}

export interface ProjectInspection {
  kind: 'maven' | 'gradle' | 'node' | 'unknown'
  manifest: string | null
  javaVersion: string | null
  springBoot: boolean
  springBootVersion: string | null
  wrapper: 'maven' | 'gradle' | null
}

export interface ResolvedEnvironment {
  source: 'project' | 'environment' | 'default' | 'none'
  environmentId: string | null
  environmentName: string | null
  jdk: Toolchain | null
  maven: Toolchain | null
  node: Toolchain | null
  git: Toolchain | null
  repoPath: string | null
  /** 只放需要覆盖的变量；Host 会把它合并到现有进程环境上。 */
  vars: Record<string, string>
  warnings: string[]
  /** 非空表示“先别启动”，例如 Maven 项目还没选仓库。 */
  blocking: string | null
}

export interface EnvironmentState {
  settings: EnvironmentSettings
  toolchains: Toolchain[]
  defaultEnvironment: EnvironmentProfile | null
  project: ProjectEnvironmentSetting | null
  inspection: ProjectInspection | null
  resolved: ResolvedEnvironment | null
}

export interface DefaultEnvironmentPatch {
  jdkId?: string | null
  mavenId?: string | null
  repoPath?: string | null
}

export interface ProjectEnvironmentPatch {
  environmentId?: string | null
  overrides?: ProjectEnvironmentSetting['overrides']
}

export interface EnvironmentApi {
  getState: (projectPath?: string | null, force?: boolean) => Promise<EnvironmentState>
  resolve: (projectPath: string) => Promise<ResolvedEnvironment>
  inspect: (projectPath: string) => Promise<ProjectInspection>
  setDefault: (
    patch: DefaultEnvironmentPatch,
    projectPath?: string | null,
  ) => Promise<EnvironmentState>
  setProject: (
    projectPath: string,
    patch: ProjectEnvironmentPatch,
  ) => Promise<EnvironmentState>
  pickToolchain: (kind: ToolchainKind) => Promise<Toolchain | null>
  pickFolder: (title?: string) => Promise<string | null>
}

export const DEFAULT_ENVIRONMENT_ID = 'env-default'

export function emptySettings(): EnvironmentSettings {
  return {
    version: 1,
    environments: [],
    defaultEnvironmentId: null,
    projects: {},
    customToolchains: [],
  }
}

/** Windows 路径大小写不敏感、尾斜杠可有可无；绑定表的 key 统一用它。 */
export function normalizeProjectKey(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  // POSIX 路径区分大小写：在 macOS/Linux 上把 /Work 和 /work 折成同一个 key
  // 会让两个不同项目共享工具链与覆盖配置。
  const windowsStyle = /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.includes('\\')
  return windowsStyle ? trimmed.toLowerCase() : trimmed
}

export function toolchainId(kind: ToolchainKind, path: string): string {
  return `${kind}:${normalizeProjectKey(path)}`
}

export function majorVersion(value?: string | null): number | null {
  const match = String(value || '').match(/(\d+)(?:\.(\d+))?/)
  if (!match) return null
  if (match[1] === '1' && match[2]) return Number(match[2])
  return Number(match[1])
}

function joinPath(base: string, ...parts: string[]): string {
  const separator = base.includes('\\') ? '\\' : '/'
  const head = base.replace(/[\\/]+$/, '')
  const tail = parts.map((part) => part.replace(/^[\\/]+|[\\/]+$/g, '')).filter(Boolean)
  return [head, ...tail].join(separator)
}

function firstTag(xml: string, names: string[]): string | null {
  for (const name of names) {
    const match = xml.match(new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`, 'i'))
    if (match && match[1].trim()) return match[1].trim()
  }
  return null
}

export function parsePomXml(xml: string, hasWrapper = false): ProjectInspection {
  const source = String(xml || '')
  const springBoot =
    /spring-boot-starter-parent/i.test(source) || /spring-boot-starter/i.test(source)
  const parentVersion = source.match(
    /<parent>[\s\S]*?<artifactId>\s*spring-boot-starter-parent\s*<\/artifactId>[\s\S]*?<version>\s*([^<]+?)\s*<\/version>/i,
  )?.[1]
  return {
    kind: 'maven',
    manifest: 'pom.xml',
    javaVersion: firstTag(source, [
      'java.version',
      'maven.compiler.release',
      'maven.compiler.source',
      'maven.compiler.target',
    ]),
    springBoot,
    springBootVersion: parentVersion?.trim() ?? null,
    wrapper: hasWrapper ? 'maven' : null,
  }
}

export interface ProjectFileProbe {
  pomXml?: string | null
  packageJson?: string | null
  mvnw?: boolean
  mvnwCmd?: boolean
  gradlew?: boolean
  gradlewBat?: boolean
}

export function inspectProjectFiles(files: ProjectFileProbe): ProjectInspection {
  if (typeof files.pomXml === 'string') {
    return parsePomXml(files.pomXml, Boolean(files.mvnw || files.mvnwCmd))
  }
  if (files.gradlew || files.gradlewBat) {
    return {
      kind: 'gradle',
      manifest: files.gradlewBat ? 'gradlew.bat' : 'gradlew',
      javaVersion: null,
      springBoot: false,
      springBootVersion: null,
      wrapper: 'gradle',
    }
  }
  if (typeof files.packageJson === 'string') {
    return {
      kind: 'node',
      manifest: 'package.json',
      javaVersion: null,
      springBoot: false,
      springBootVersion: null,
      wrapper: null,
    }
  }
  return {
    kind: 'unknown',
    manifest: null,
    javaVersion: null,
    springBoot: false,
    springBootVersion: null,
    wrapper: null,
  }
}

export interface ResolveOptions {
  basePath?: string
  /** 'win32' 用分号拼 PATH；其他平台用冒号。 */
  platform?: string
}

/**
 * 项目覆盖 → 项目绑定环境 → 默认环境。
 * 缺值不报错，交给 UI 提示；只有“Maven 项目没配仓库”会阻塞启动，
 * 因为那会把依赖写进用户不想用的 C 盘默认仓库。
 */
export function resolveEnvironment(
  settings: EnvironmentSettings,
  toolchains: Toolchain[],
  inspection: ProjectInspection | null,
  projectPath: string,
  options: ResolveOptions = {},
): ResolvedEnvironment {
  const project = settings.projects[normalizeProjectKey(projectPath)]
  const byId = new Map(toolchains.map((item) => [item.id, item]))
  const warnings: string[] = []

  // 项目绑定的环境被删除后要回退到默认环境；否则用户会看到“环境为空”，
  // 但默认环境其实是好的，重新选一遍纯属返工。
  const defaultEnvironment =
    settings.environments.find((item) => item.id === settings.defaultEnvironmentId) ??
    settings.environments[0] ??
    null
  const boundEnvironment = project?.environmentId
    ? settings.environments.find((item) => item.id === project.environmentId) ?? null
    : null
  if (project?.environmentId && !boundEnvironment) {
    warnings.push('项目绑定的环境不存在，已回退到默认环境')
  }
  const environment = boundEnvironment ?? defaultEnvironment

  const overrides = project?.overrides ?? {}
  const overrideKeys = Object.entries(overrides).filter(([, value]) => Boolean(value))
  const source: ResolvedEnvironment['source'] = overrideKeys.length
    ? 'project'
    : boundEnvironment
      ? 'environment'
      : environment
        ? 'default'
        : 'none'

  const pick = (key: 'jdkId' | 'mavenId' | 'nodeId' | 'gitId'): Toolchain | null => {
    const id = overrides[key] || environment?.[key]
    if (!id) return null
    const found = byId.get(id) ?? null
    if (!found) warnings.push(`找不到已选择的 ${key.replace('Id', '').toUpperCase()}，请重新选择`)
    return found
  }

  const jdk = pick('jdkId')
  const maven = pick('mavenId')
  const node = pick('nodeId')
  const git = pick('gitId')
  const repoPath = overrides.repoPath || environment?.repoPath || null

  const vars: Record<string, string> = {}
  const pathParts: string[] = []
  if (jdk) {
    vars.JAVA_HOME = jdk.path
    pathParts.push(joinPath(jdk.path, 'bin'))
  }
  if (maven) {
    vars.MAVEN_HOME = maven.path
    pathParts.push(joinPath(maven.path, 'bin'))
  }
  if (node) {
    vars.NODE_HOME = node.path
    pathParts.push(joinPath(node.path, 'bin'))
  }
  if (repoPath) {
    // 用 JVM 系统属性覆盖 Maven 的本地仓库；不生成全局 settings.xml，
    // 也不碰用户已有的 ~/.m2/settings.xml。
    const normalized = repoPath.replace(/\\/g, '/')
    const argument = `-Dmaven.repo.local=${normalized}`
    vars.MAVEN_OPTS = /\s/.test(normalized) ? `"${argument}"` : argument
  }
  if (pathParts.length) {
    vars.PATH = [...pathParts, options.basePath || ''].filter(Boolean).join(
      (options.platform || 'win32') === 'win32' ? ';' : ':',
    )
  }

  const requiredJava = majorVersion(inspection?.javaVersion)
  const actualJava = majorVersion(jdk?.version)
  if (requiredJava && actualJava && requiredJava !== actualJava) {
    warnings.push(`项目声明 Java ${inspection?.javaVersion}，当前 JDK 是 ${jdk?.version}`)
  }
  if (inspection?.kind === 'maven' && !maven) {
    warnings.push('没有选择 Maven，将尝试使用系统 PATH 里的 Maven')
  }
  if (inspection?.kind === 'maven' && !jdk) {
    warnings.push('没有选择 JDK，将尝试使用系统 Java')
  }

  let blocking: string | null = null
  if (inspection?.kind === 'maven' && !repoPath) {
    blocking = '先设置 Maven 本地仓库，避免依赖写进 C 盘默认仓库'
  }

  return {
    source,
    environmentId: environment?.id ?? null,
    environmentName: environment?.name ?? null,
    jdk,
    maven,
    node,
    git,
    repoPath,
    vars,
    warnings,
    blocking,
  }
}

export function environmentLabel(resolved: ResolvedEnvironment | null): string {
  if (!resolved) return '环境'
  const parts: string[] = []
  if (resolved.jdk) parts.push(`JDK ${resolved.jdk.version}`)
  if (resolved.maven) parts.push(`Maven ${resolved.maven.version}`)
  if (resolved.repoPath) parts.push('独立仓库')
  if (!parts.length) return '环境未配置'
  return parts.join(' · ')
}
