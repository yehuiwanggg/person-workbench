// 启动命令的准入校验。
//
// 命令最终由工作台 spawn，所以这里不是「格式检查」，是权限边界：
// 允许 `|`、`&&`、`;`、`$(...)`、重定向就等于把任意命令执行权交给模型。
// 只接受「单个可执行文件 + 普通参数」，可执行文件还必须落在允许的运行时白名单里。
const RUNNER_NAMES = new Set([
  'node',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python',
  'python3',
  'py',
  'java',
  'javaw',
  'mvn',
  'mvnw',
  'gradle',
  'gradlew',
  'go',
  'dotnet',
  'flutter',
  'cargo',
  'php',
  'ruby',
  'uvicorn',
  'gunicorn',
  'flask',
  'vite',
  'next',
  'nuxt',
])

// `(` `)` 也算：`$(...)`/`(cmd)` 是子 shell 语法；`%` 在 cmd 里会展开环境变量。
const SHELL_META = /[|&;<>`$()%\r\n]/
const MAX_COMMAND_LENGTH = 400

/** 端口参数：非法值直接报错，避免把 0/负值当“没填”静默忽略。 */
export function normalizeRunPort(value) {
  if (value === undefined || value === null || value === '') return 0
  const port = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`端口不合法：${String(value)}（需要 1-65535 的整数）`)
  }
  return port
}

/**
 * 校验调用方给的启动命令，返回可直接交给 argvOf 的命令串。
 *
 * 空值表示“没给”，由探测结果兜底；给了但不合规就抛错，不静默降级。
 */
export function sanitizeRunCommand(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  if (raw.length > MAX_COMMAND_LENGTH) {
    throw new Error(`启动命令过长（上限 ${MAX_COMMAND_LENGTH} 字符）`)
  }
  if (SHELL_META.test(raw)) {
    throw new Error('启动命令不能包含 shell 语法（| & ; < > ` $ ( ) %），只支持“程序 + 参数”')
  }
  const tokens = raw.split(/\s+/)
  if (tokens.length < 2) {
    throw new Error('启动命令缺少参数，例如 npm run dev / python -m uvicorn app:app')
  }
  const first = tokens[0].replace(/^["']|["']$/g, '')
  // 允许绝对路径（venv\Scripts\python.exe），只按文件名比对白名单。
  const base = first
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, '')
  if (!RUNNER_NAMES.has(base)) {
    throw new Error(`不允许的启动命令：${first}（只支持 node/npm/pnpm/yarn/python/java/mvn/go/dotnet 等运行时）`)
  }
  return raw
}
