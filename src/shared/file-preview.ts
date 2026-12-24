/**
 * 文件预览的共享契约。
 *
 * 能否预览不再由扩展名或大小决定：主进程按内容嗅探出 text/image/binary，
 * 再结合少量格式标记（PDF、音视频、SVG）和 CSV/TSV 扩展名给出预览类型。
 * 渲染面板再决定用文本、表格、PDF、媒体、图片还是十六进制展示。
 */
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024
export const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024
/** 走本地媒体端点流式预览的上限（图片 >10MB、SVG、PDF、音视频）；超过后降级十六进制。 */
export const MAX_STREAM_PREVIEW_BYTES = 1024 * 1024 * 1024
/** Office 文档解析上限：渲染层要把整份文件读进内存，超过后建议用默认程序打开。 */
export const MAX_OFFICE_PREVIEW_BYTES = 50 * 1024 * 1024
/** Office 压缩包解压后的总体积上限，防止 ZIP 炸弹拖垮渲染进程。 */
export const MAX_OFFICE_UNCOMPRESSED_BYTES = 128 * 1024 * 1024
export const MAX_TEXT_WINDOW_LINES = 500
/** 虚拟滚动按 20px/行估算；超过 100 万行浏览器布局高度会接近/超出上限，直接降级。 */
export const MAX_LARGE_TEXT_LINES = 1_000_000
export const MAX_HEX_WINDOW_BYTES = 8192

export type FilePreviewKind = 'text' | 'image' | 'binary' | 'pdf' | 'video' | 'audio' | 'csv' | 'docx' | 'xlsx'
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
  /**
   * 带随机令牌的本地媒体地址，供 <img>/<video>/<audio>/pdf.js 流式加载。
   * 大图片、SVG、PDF、音视频返回这个字段，不把整份文件 base64 塞进 IPC。
   */
  url?: string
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
  /** 小文本的结构化视图：JSON/JSONC 或 YAML。文本仍按原样返回，可切回文本视图或编辑。 */
  structured?: 'json' | 'yaml'
  /** HTML 文件的沙箱渲染地址；sandbox iframe 用它加载静态页面，源码仍在 text 里。 */
  htmlUrl?: string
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
