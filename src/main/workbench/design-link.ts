import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/**
 * 设计与开发的可选软关联，保存在设计项目目录的 AGENTS.md 托管区块里。
 * 模型与工作台都能读取同一份声明；只有用户明确建立/解除关联时才改写区块，
 * 区块外的用户内容原样保留。
 */
const START = '<!-- person-workbench:design-link:start -->'
const END = '<!-- person-workbench:design-link:end -->'
const DEV_START = '<!-- person-workbench:dev-designs:start -->'
const DEV_END = '<!-- person-workbench:dev-designs:end -->'

export interface DesignLinkInfo {
  devRoot: string
  devName?: string | null
  designName?: string | null
}

function stripBlock(text: string, start: string, end: string): { rest: string; block: string } {
  const from = text.indexOf(start)
  const to = text.indexOf(end)
  if (from < 0 || to < from) return { rest: text, block: '' }
  const block = text.slice(from + start.length, to).trim()
  const rest = `${text.slice(0, from)}${text.slice(to + end.length)}`.replace(/\n{3,}/g, '\n\n').trimEnd()
  return { rest, block }
}

export function parseDesignLink(text: string): DesignLinkInfo | null {
  if (!text) return null
  const { block } = stripBlock(text, START, END)
  if (!block) return null
  const lines = block.split(/\r?\n/)
  let devRoot = ''
  let devName = ''
  let designName = ''
  for (const line of lines) {
    const dev = line.match(/^default-dev:\s*(.+)$/i)
    if (dev) devRoot = dev[1].trim()
    const name = line.match(/^dev-name:\s*(.+)$/i)
    if (name) devName = name[1].trim()
    const design = line.match(/^design-name:\s*(.+)$/i)
    if (design) designName = design[1].trim()
  }
  if (!devRoot) return null
  return { devRoot, devName: devName || null, designName: designName || null }
}

export function renderDesignLinkBlock(info: DesignLinkInfo): string {
  const lines = [START, '## Person Workbench 设计关联', `default-dev: ${info.devRoot}`]
  if (info.devName) lines.push(`dev-name: ${info.devName}`)
  if (info.designName) lines.push(`design-name: ${info.designName}`)
  lines.push(END)
  return lines.join('\n')
}

/** 写入（或移除）设计项目 AGENTS.md 里的默认开发项目区块，保留其余内容。 */
export function writeDesignLink(designRoot: string, info: DesignLinkInfo | null): void {
  const root = resolve(designRoot)
  const file = join(root, 'AGENTS.md')
  let content = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const { rest } = stripBlock(content, START, END)
  content = info ? `${rest ? `${rest}\n\n` : ''}${renderDesignLinkBlock(info)}\n` : `${rest}\n`
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content.replace(/\n{3,}/g, '\n\n').trimStart(), 'utf8')
}

/** 在开发项目的 AGENTS.md 里登记/移除可参考的设计项目列表。 */
export function writeDevDesignLink(devRoot: string, designRoot: string, linked: boolean, designName?: string | null): void {
  const root = resolve(devRoot)
  const file = join(root, 'AGENTS.md')
  const content = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const { rest, block } = stripBlock(content, DEV_START, DEV_END)
  const entries = new Map<string, { design: string; name: string }>()
  for (const line of block.split(/\r?\n/)) {
    const match = line.match(/^design:\s*(.+?)(?:\s+--\s+(.+))?$/)
    if (match) {
      const design = match[1].trim()
      entries.set(design.toLowerCase(), { design, name: match[2]?.trim() || '' })
    }
  }
  const resolvedDesign = resolve(designRoot)
  const key = resolvedDesign.toLowerCase()
  if (linked) entries.set(key, { design: resolvedDesign, name: designName?.trim() || '' })
  else entries.delete(key)
  let next = rest
  if (entries.size) {
    const lines = [DEV_START, '## Person Workbench 关联设计项目']
    for (const entry of entries.values()) {
      lines.push(entry.name ? `design: ${entry.design} -- ${entry.name}` : `design: ${entry.design}`)
    }
    lines.push(DEV_END)
    next = `${rest ? `${rest}\n\n` : ''}${lines.join('\n')}`
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${next}\n`.replace(/\n{3,}/g, '\n\n').trimStart(), 'utf8')
}

/** 生成壳内独立设计项目的目录，同名时追加 -2、-3，不覆盖已有项目。 */
export function createDesignProjectDir(baseDir: string, name: string): string {
  const cleaned = Array.from(String(name || ''))
    .map((char) => (char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char))
    .join('')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 48) || 'design'
  mkdirSync(baseDir, { recursive: true })
  let slug = cleaned
  let attempt = 1
  while (existsSync(join(baseDir, slug))) {
    attempt += 1
    slug = `${cleaned}-${attempt}`
  }
  const dir = join(baseDir, slug)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 用户打开的目录若是项目根（下面有 design/），则设计根取其 design 子目录。 */
export function resolveDesignRootFromPicked(picked: string): string {
  const root = resolve(picked)
  if (root.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase() === 'design') return root
  const nested = join(root, 'design')
  if (existsSync(nested)) return nested
  return root
}
