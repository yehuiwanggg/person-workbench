/**
 * 文件预览的共享契约与轻量判定。真正的字节读取在主进程完成，
 * 这里只决定“按文件名和大小，应该走哪种预览”，避免渲染层碰文件系统。
 */
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024
export const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024

export type FilePreviewKind = 'text' | 'image' | 'binary' | 'too-large' | 'unsupported'
export type TextLineEnding = 'lf' | 'crlf'

export interface FilePreviewResult {
  path: string
  name: string
  size: number
  kind: FilePreviewKind
  text?: string
  dataUrl?: string
  mime?: string
  reason?: string
  /** 原始字节的 sha256；保存时用它做冲突检测。 */
  version?: string
  lineEnding?: TextLineEnding
  bom?: boolean
  /** 无效 UTF-8 的文本只能看，不能写回。 */
  editable?: boolean
}

export interface FileWriteResult {
  ok: boolean
  path?: string
  size?: number
  version?: string
  lineEnding?: TextLineEnding
  bom?: boolean
  /** 磁盘版本与 expectedVersion 不一致；不会写入。 */
  conflict?: boolean
  currentVersion?: string
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
}

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.mdx', '.markdown', '.json', '.jsonc', '.js', '.jsx', '.mjs', '.cjs',
  '.ts', '.tsx', '.css', '.scss', '.sass', '.less', '.html', '.htm', '.xml',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.env',
  '.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd', '.java', '.kt',
  '.kts', '.groovy', '.gradle', '.py', '.rb', '.go', '.rs', '.c', '.h', '.cc',
  '.cpp', '.hpp', '.cs', '.php', '.sql', '.vue', '.svelte', '.astro', '.log',
  '.csv', '.tsv', '.lock', '.sum', '.mod', '.http', '.rest', '.graphql', '.gql',
  '.proto', '.prisma', '.tf', '.tfvars', '.hcl', '.csproj', '.sln', '.props',
  '.targets', '.plist', '.tex', '.bib', '.ipynb', '.vtt', '.srt', '.gitconfig',
  '.gitmodules', '.htaccess', '.npmignore', '.eslintignore', '.prettierignore',
  '.dockerignore', '.browserslistrc', '.nvmrc', '.yarnrc', '.babelrc',
])

const TEXT_NAMES = new Set([
  'dockerfile', 'makefile', 'license', 'readme', 'changelog', '.gitignore',
  '.gitattributes', '.npmrc', '.editorconfig', '.prettierrc', '.eslintrc',
  'dockerignore', 'editorconfig', 'env', 'jenkinsfile', 'procfile', 'vagrantfile',
  'gemfile', 'rakefile', 'podfile', 'brewfile', 'cmakelists.txt',
])

/**
 * .env 家族没有统一扩展名：.env、.env.local、.env.development 都要按文本打开。
 * 有些项目会导出成不带点的 env / env.example，也一并兼容。
 */
function isEnvFile(lower: string): boolean {
  return lower === '.env' || lower.startsWith('.env.') || lower === 'env' || lower.startsWith('env.')
}

/** 这些扩展名即使不大也不该按文本读：读进来只会是乱码或白白占内存。 */
const BINARY_EXTENSIONS = new Set([
  '.zip', '.gz', '.tar', '.7z', '.rar', '.jar', '.war', '.class', '.pyc', '.pyd',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.dat', '.db', '.sqlite', '.pdf',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.woff', '.woff2', '.ttf',
  '.otf', '.eot', '.mp3', '.mp4', '.mov', '.avi', '.mkv', '.webm', '.wav',
  '.ogg', '.flac', '.wasm', '.node', '.o', '.obj', '.lib', '.a', '.pak', '.asar',
])

export function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index).toLowerCase()
}

export function imageMimeFor(name: string): string | null {
  return IMAGE_MIME[extensionOf(name)] ?? null
}

export function isTextPreviewName(name: string): boolean {
  const lower = name.toLowerCase()
  return isEnvFile(lower) || TEXT_NAMES.has(lower) || TEXT_EXTENSIONS.has(extensionOf(lower))
}

// 文件预览的语法标记只做展示用；未登记的文件回退纯文本，不影响能否预览。
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.json': 'json',
  '.jsonc': 'json',
  '.html': 'xml',
  '.htm': 'xml',
  '.xml': 'xml',
  '.vue': 'xml',
  '.svelte': 'xml',
  '.astro': 'xml',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'scss',
  '.less': 'less',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.groovy': 'groovy',
  '.gradle': 'groovy',
  '.py': 'python',
  '.rb': 'ruby',
  '.go': 'go',
  '.rs': 'rust',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.php': 'php',
  '.swift': 'swift',
  '.lua': 'lua',
  '.r': 'r',
  '.sql': 'sql',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.psm1': 'powershell',
  '.bat': 'dos',
  '.cmd': 'dos',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'ini',
  '.ini': 'ini',
  '.cfg': 'ini',
  '.conf': 'ini',
  '.properties': 'ini',
}

const LANGUAGE_BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
}

export function syntaxLanguageFor(name: string): string | null {
  const lower = name.toLowerCase()
  return LANGUAGE_BY_NAME[lower] ?? LANGUAGE_BY_EXTENSION[extensionOf(lower)] ?? null
}

export function previewKindFor(
  name: string,
  size: number,
): 'text' | 'image' | 'too-large' | 'unsupported' {
  if (imageMimeFor(name)) {
    return size > MAX_IMAGE_PREVIEW_BYTES ? 'too-large' : 'image'
  }
  if (isTextPreviewName(name)) {
    return size > MAX_TEXT_PREVIEW_BYTES ? 'too-large' : 'text'
  }
  // 未知扩展名如果不在二进制名单里，按文本试读：真正是否二进制由主进程的
  // NUL 检查决定。这样 .env.development、.dockerignore、protoc 配置这类
  // 没有统一扩展名的项目文件不用逐个加白名单。
  if (BINARY_EXTENSIONS.has(extensionOf(name.toLowerCase()))) return 'unsupported'
  return size > MAX_TEXT_PREVIEW_BYTES ? 'too-large' : 'text'
}