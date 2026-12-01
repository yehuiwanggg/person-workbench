/**
 * 文件预览的共享契约。
 *
 * 能否预览不再由扩展名或大小决定：主进程按内容嗅探出 text/image/binary，
 * 渲染面板再决定用文本、十六进制还是图片展示。扩展名只用于语法高亮和
 * 图片 MIME 兜底。
 */
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024
export const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024
export const MAX_TEXT_WINDOW_LINES = 500
export const MAX_HEX_WINDOW_BYTES = 8192

export type FilePreviewKind = 'text' | 'image' | 'binary'
export type TextLineEnding = 'lf' | 'crlf'
export type PreviewEncoding = 'utf8' | 'utf8-bom' | 'gbk' | 'utf16le' | 'utf16be' | 'binary'

export interface FilePreviewResult {
  path: string
  name: string
  size: number
  kind: FilePreviewKind
  mime?: string
  /** 小图片的内联数据；大图片不内联。 */
  dataUrl?: string
  /** 小文本全文；大文本只给窗口，由面板按需拉取。 */
  text?: string
  /** 二进制首窗，面板决定是否继续加载。 */
  hexWindow?: HexWindowResult
  encoding?: PreviewEncoding
  /** 原始字节的 sha256；大文件用 size:mtime，仅用于判断文件是否变化。 */
  version?: string
  lineEnding?: TextLineEnding
  bom?: boolean
  /** 只有小文本（≤512KB 且有效 UTF-8）允许编辑。 */
  editable?: boolean
  /** 大文本的元信息；有值时 text 不返回全文。 */
  large?: { lineCount: number; byteLength: number }
  reason?: string
}

export interface TextWindowResult {
  lines: string[]
  /** 请求的起始行号（0 基）。 */
  start: number
  total: number
  encoding: PreviewEncoding
  lineEnding: TextLineEnding
  bom: boolean
}

export interface HexWindowResult {
  offset: number
  total: number
  /** 窗口原始字节的 base64；渲染层格式化成 16 字节一行。 */
  dataBase64: string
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

export function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  return index <= 0 ? '' : name.slice(index).toLowerCase()
}

export function imageMimeFor(name: string): string | null {
  return IMAGE_MIME[extensionOf(name)] ?? null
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