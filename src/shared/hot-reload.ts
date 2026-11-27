// 热更新（Level 1）：DevTools 热重启的契约与纯函数。
//
// 这里只做“保存后增量编译”，真正的 Spring 上下文重启由项目里的
// spring-boot-devtools 完成。工具链解析/进程管理放在主进程，避免把
// Node API 带进渲染层。

export type HotReloadPhase =
  | 'off'
  | 'unsupported'
  | 'needs-devtools'
  | 'watching'
  | 'compiling'
  | 'compiled'
  | 'error'

export interface HotReloadStatus {
  path: string
  phase: HotReloadPhase
  message: string
  at: number
  /** 本次监听期间成功编译的次数，用来在 UI 上区分“已更新”。 */
  compiles: number
}

export interface HotReloadInspection {
  supported: boolean
  /** supported 为 false 时的原因。 */
  reason: string | null
  devtools: boolean
  wrapper: boolean
}

export interface HotReloadAddResult {
  ok: boolean
  /** 依赖是这次新加的，运行中的 JVM 还没加载，需要重启应用。 */
  needsRestart: boolean
  inspection: HotReloadInspection
  message: string
}

export interface HotReloadApi {
  inspect: (path: string) => Promise<HotReloadInspection>
  start: (path: string) => Promise<HotReloadStatus>
  stop: (path: string) => Promise<void>
  addDevtools: (path: string) => Promise<HotReloadAddResult>
  onStatus: (callback: (status: HotReloadStatus) => void) => () => void
}

const DEVTOOLS_ARTIFACT = /<artifactId>\s*spring-boot-devtools\s*<\/artifactId>/i
const RELOADABLE_EXTENSIONS = new Set([
  '.java',
  '.kt',
  '.xml',
  '.properties',
  '.yml',
  '.yaml',
  '.html',
  '.css',
  '.js',
  '.json',
])

/** 只认 Spring Boot 项目；不认识的构建工具明确说“不支持”，不要静默失败。 */
export function hasDevtoolsDependency(pom: string): boolean {
  return DEVTOOLS_ARTIFACT.test(pom)
}

/**
 * 在 pom.xml 里补 spring-boot-devtools。
 *
 * 只做最小、可预期的字符串插入：不改已有依赖，也不重排 XML。返回原串
 * 表示已经存在，调用方据此判断 needsRestart=false。
 */
export function addDevtoolsDependency(pom: string): string {
  if (hasDevtoolsDependency(pom)) return pom
  const block = [
    '    <dependency>',
    '      <groupId>org.springframework.boot</groupId>',
    '      <artifactId>spring-boot-devtools</artifactId>',
    '      <scope>runtime</scope>',
    '      <optional>true</optional>',
    '    </dependency>',
    '',
  ].join('\n')
  if (/<\/dependencies>/i.test(pom)) {
    return pom.replace(/(\s*)<\/dependencies>/i, `\n${block}$1</dependencies>`)
  }
  if (/<\/project>/i.test(pom)) {
    const dependencies = `  <dependencies>\n${block}  </dependencies>\n`
    return pom.replace(/(\s*)<\/project>/i, `\n${dependencies}$1</project>`)
  }
  throw new Error('pom.xml 里找不到 </dependencies> 或 </project>')
}

/**
 * 只把源码/资源文件当成热更新触发源；避开构建产物和依赖目录，否则
 * compile 自己写 target 会再触发一轮，形成死循环。
 */
export function isReloadableFile(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/')
  if (!normalized) return false
  if (/(^|\/)(target|node_modules|\.git|\.idea)(\/|$)/i.test(normalized)) return false
  const dot = normalized.lastIndexOf('.')
  if (dot <= normalized.lastIndexOf('/')) return false
  return RELOADABLE_EXTENSIONS.has(normalized.slice(dot).toLowerCase())
}