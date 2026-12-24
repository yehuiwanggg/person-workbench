import { parse as parseYaml } from 'yaml'

export type StructuredKind = 'json' | 'yaml'

export type StructuredParseResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string }

/** 解析小文本的结构化视图内容；失败时给出首行错误，不抛出异常。 */
export function parseStructured(text: string, kind: StructuredKind): StructuredParseResult {
  try {
    // YAML 别名展开限制在 50 个，避免少量源码通过锚点指数级复制出巨大对象。
    const value = kind === 'json' ? JSON.parse(text) : parseYaml(text, { maxAliasCount: 50 })
    return { ok: true, value }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const firstLine = raw.split('\n')[0]?.trim() ?? ''
    return { ok: false, error: firstLine.slice(0, 200) || '解析失败' }
  }
}
