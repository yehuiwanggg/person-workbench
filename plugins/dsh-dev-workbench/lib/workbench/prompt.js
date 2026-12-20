/**
 * 工作台能力注入：让 DSH 引擎知道这个壳里有哪些面板、该用哪个工具，
 * 以及「按原型做」这类说法的确切含义。
 *
 * 分两层（和 DSH desktop 的三层结构一致）：
 *  - 系统提示段：短清单，每步都在，带当前项目的设计稿列表（动态、有缓存）；
 *  - 技能：完整说明书，模型需要细节时自己加载，不占常驻上下文。
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveWorkbenchContext } from './registry.js'

export const WORKBENCH_SECTION_NAME = 'workbench:capabilities'
/** 放在工具说明之后、persona 之前的位置；外部贡献可以用任意有限值。 */
export const WORKBENCH_SECTION_ORDER = 1700

const SKILL_DIR = fileURLToPath(new URL('../../skills/workbench/', import.meta.url))
const SKILL_FILE = path.join(SKILL_DIR, 'SKILL.md')

/** 每步组装都会问到设计稿清单，扫目录要缓存，否则每步都打一次文件系统。 */
const DESIGN_CACHE_TTL = 5000
const designCache = new Map()

/** 只认设计稿本身：tokens.css、素材、导出的 PNG 都不算一屏。 */
export function designScreensFor(cwd, now = Date.now(), registry = null) {
  if (!cwd || typeof cwd !== 'string') return []
  const context = registry ? resolveWorkbenchContext(cwd, registry) : null
  // 独立设计项目的会话 cwd 就是设计根；开发项目仍取项目根下的 design/。
  const root = context && context.workbench === 'design'
    ? context.projectRoot
    : path.join(cwd, 'design')
  const cached = designCache.get(root)
  if (cached && now - cached.at < DESIGN_CACHE_TTL) return cached.files
  let files = []
  try {
    files = readdirSync(root)
      .filter((name) => /\.html?$/i.test(name))
      .sort()
  } catch {
    // 没有 design/ 目录就是普通开发项目，不是错误。
    files = []
  }
  designCache.set(root, { at: now, files })
  while (designCache.size > 50) {
    designCache.delete(designCache.keys().next().value)
  }
  return files
}

export function clearDesignCache() {
  designCache.clear()
}

function designLine(files) {
  if (!files.length) return ''
  const shown = files.slice(0, 10)
  const more = files.length > shown.length ? ` 等 ${files.length} 屏` : ''
  return `本项目设计稿：design/ 下共 ${files.length} 屏（${shown.join('、')}${more}）。`
    + '用户说「按原型做」「按设计稿实现」「照这个来」时，先读 design/ 里对应的 HTML 和 design/tokens.css，'
    + '按同样的结构、间距和状态在项目里实现，不要重新设计；实现完用 workbench_run 启动，再用 workbench_preview 验收。'
}

/** 常驻清单：控制在十几行内，细节放技能里，避免每步都背一整本说明书。 */
export function capabilitySectionText(files = [], contextLines = []) {
  const lines = [
    '【Person Workbench 工作台】这个会话跑在 person-workbench 桌面壳里：左侧是原生工作台，右侧是当前对话。',
    '每个工作台独立管理自己的项目与会话。只有开发与设计之间提供可选的关联与交接，其他工作台互不隶属。',
    '- 开发工作台：启动/停止项目（端口探活、日志、预览由工作台管理）、构建（npm / mvn clean|install）、Git（提交/推送/拉取在「源代码管理」弹窗）、服务器（SSH/SFTP）、文件树与编辑器、环境（JDK/Maven 等工具链）。',
    '- 设计工作台：独立管理设计项目（可完全脱离开发项目使用，也可关联一个开发项目作为默认交接对象）。设计稿是设计目录下的静态 HTML 屏，画布可点选、预览、编辑、导出；用 design_open 打开。旧布局 `<开发项目>/design/` 仍兼容。',
    '- 视频工作台：独立管理自己的视频项目（默认在壳内视频工作区，也兼容旧的 `<项目>/video/`），每条片子有自己的目录、分镜、素材、导出与会话；`project.json`、`storyboard.json`、`assets/`、`exports/` 在项目根下。支持脚本分镜、逐镜生成、本地/云模型（Mock/ComfyUI/Ollama/可灵/即梦/通义万相 Token Plan）、本地配音与字幕、FFmpeg 导出。导出目录可在「成片」页选择。Provider 密钥在 userData/video/ 经 safeStorage 加密，不要读取或写入明文。',
    '- 记忆：工作台「记忆」页管理全局记忆与各项目记忆（开发、设计、视频项目各自独立），相关条目每轮自动注入。写入范围由模型按内容判断：跨项目通用偏好写全局记忆，项目特有规则写当前项目记忆；不要把所有长期信息都写进最近开发项目。',
    '- 资源：全局数据库/Redis 连接管理，不隶属于任何项目或工作台。',
    '- 会话中心：同一台机器上按工作台和项目组织历史会话。',
    '工具：design_open（打开设计画布）、video_open（打开视频工作台）、video_status（读视频项目进度：分镜数、生成状态、任务、导出）、workbench_run（启动/停止/查询本地服务）、workbench_preview（在后台验证本地页面并快照/点击/输入/截图，做页面功能测试）。workbench_preview 默认在隐藏窗口里跑，open 时给出本地 url 即可，不会打断用户；只有用户明确要一起看时才传 visible=true。需要常驻的服务用 workbench_run，不要自己在 shell 里后台起 npm run dev / java -jar 这类命令。',
    '视频工作台的生成/导出只在工作台里执行：模型可以读 `storyboard.json`、改镜头提示词（用户确认后），但不要自己调云模型或 FFmpeg 绕过工作台。',
    '- 启动 Java / 多模块项目时构建可能要几分钟：工作台已经在后台起了，不要另起一份，用 workbench_run action=status 看进度和日志。',
  ]
  if (contextLines.length) lines.push(...contextLines)
  const extra = designLine(files)
  if (extra) lines.push(extra)
  return lines.join('\n')
}

export const workbenchSkill = {
  name: 'person-workbench',
  description:
    '在 Person Workbench 桌面壳里工作前先加载：开发工作台（运行/构建/Git/服务器/文件/环境）、'
    + '设计工作台（design/ 静态屏、画布、导出）、项目记忆、会话中心的完整用法，以及「设计完按原型实现」的约定。',
  whenToUse: '需要启动或预览项目、做界面设计或按设计稿实现、读写项目记忆、查历史会话时',
  invocation: { modelInvocable: true, userInvocable: true },
  provider: 'dsh-dev-workbench',
  source: 'bundled',
  resourceBase: { kind: 'directory', path: SKILL_DIR },
  rank: 100,
  locator: SKILL_FILE,
}

export const skillProvider = {
  name: 'dsh-dev-workbench',
  list: () => Promise.resolve([workbenchSkill]),
  async get() {
    const { name, description, whenToUse, invocation, provider, source, resourceBase } = workbenchSkill
    let content = ''
    try {
      content = readFileSync(SKILL_FILE, 'utf8')
    } catch {
      return undefined
    }
    return { name, description, whenToUse, invocation, provider, source, resourceBase, content }
  },
}
