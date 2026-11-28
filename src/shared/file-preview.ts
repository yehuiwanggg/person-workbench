/**
 * 文件预览的共享契约与轻量判定。真正的字节读取在主进程完成，
 * 这里只决定“按文件名和大小，应该走哪种预览”，避免渲染层碰文件系统。
 */
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024
export const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024

export type FilePreviewKind = 'text' | 'image' | 'binary' | 'too-large' | 'unsupported'

export interface FilePreviewResult {
  path: string
  name: string
  size: number
  kind: FilePreviewKind
  text?: string
  dataUrl?: string
  mime?: string
  reason?: string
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
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.js', '.jsx', '.mjs', '.cjs',
  '.ts', '.tsx', '.css', '.scss', '.sass', '.less', '.html', '.htm', '.xml',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.env',
  '.sh', '.bash', '.zsh', '.ps1', '.psm1', '.bat', '.cmd', '.java', '.kt',
  '.kts', '.groovy', '.gradle', '.py', '.rb', '.go', '.rs', '.c', '.h', '.cc',
  '.cpp', '.hpp', '.cs', '.php', '.sql', '.vue', '.svelte', '.astro', '.log',
  '.csv', '.tsv',
])

const TEXT_NAMES = new Set([
  'dockerfile', 'makefile', 'license', 'readme', 'changelog', '.gitignore',
  '.gitattributes', '.npmrc', '.editorconfig', '.prettierrc', '.eslintrc',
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
  return TEXT_NAMES.has(lower) || TEXT_EXTENSIONS.has(extensionOf(lower))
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
  return 'unsupported'
}