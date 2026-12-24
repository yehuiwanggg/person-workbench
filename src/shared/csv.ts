/**
 * CSV/TSV 的只读解析：支持引号、转义引号、引号内换行和 CRLF。
 * 解析器在共享层纯函数实现，主进程和渲染层都能直接单测；表格只保留前若干行/列，
 * 完整内容仍由“文本”视图查看。
 */
export type CsvDelimiter = ',' | '\t' | ';'

export const CSV_DELIMITERS: readonly CsvDelimiter[] = [',', '\t', ';']
export const MAX_CSV_ROWS = 500
export const MAX_CSV_COLUMNS = 60

export interface CsvParseOptions {
  delimiter?: CsvDelimiter
  maxRows?: number
  maxColumns?: number
}

export interface CsvParseResult {
  delimiter: CsvDelimiter
  /** 解析出的行；每行按列顺序存字符串，不足的列不补齐。 */
  rows: string[][]
  /** 文件总行数（不受 maxRows 截断影响）。 */
  totalRows: number
  /** 所有行里出现过的最大列数（不受 maxColumns 截断影响）。 */
  totalColumns: number
  truncatedRows: boolean
  truncatedColumns: boolean
}

function detectDelimiter(text: string): CsvDelimiter {
  let best: CsvDelimiter = ','
  let bestCount = 0
  for (const delimiter of CSV_DELIMITERS) {
    let count = 0
    let inQuotes = false
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index]
      if (char === '"') {
        if (inQuotes && text[index + 1] === '"') {
          index += 1
        } else {
          inQuotes = !inQuotes
        }
        continue
      }
      if (!inQuotes && (char === '\n' || char === '\r')) break
      if (!inQuotes && char === delimiter) count += 1
    }
    if (count > bestCount) {
      best = delimiter
      bestCount = count
    }
  }
  return best
}

export function parseCsv(input: string, options: CsvParseOptions = {}): CsvParseResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const delimiter = options.delimiter ?? detectDelimiter(text)
  const maxRows = Math.max(1, Math.floor(options.maxRows ?? MAX_CSV_ROWS))
  const maxColumns = Math.max(1, Math.floor(options.maxColumns ?? MAX_CSV_COLUMNS))

  const rows: string[][] = []
  let totalRows = 0
  let totalColumns = 0
  let truncatedRows = false
  let truncatedColumns = false

  let row: string[] = []
  let rowLength = 0
  let field = ''
  let inQuotes = false
  let rowStarted = false

  const pushField = (): void => {
    if (rowLength < maxColumns) row.push(field)
    else truncatedColumns = true
    rowLength += 1
    field = ''
    rowStarted = true
  }

  const finishRow = (): void => {
    totalRows += 1
    if (rowLength > totalColumns) totalColumns = rowLength
    if (rows.length < maxRows) rows.push(row)
    else truncatedRows = true
    row = []
    rowLength = 0
    field = ''
    rowStarted = false
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && field.length === 0) {
      inQuotes = true
      rowStarted = true
      continue
    }
    if (char === delimiter) {
      pushField()
      continue
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      if (rowStarted || field.length > 0 || row.length > 0) {
        pushField()
        finishRow()
      }
      continue
    }
    field += char
    rowStarted = true
  }

  // 最后一行没有换行结尾时也要落行；空文件/只有结尾换行不会多出空行。
  if (rowStarted || field.length > 0 || row.length > 0) {
    pushField()
    finishRow()
  }

  return { delimiter, rows, totalRows, totalColumns, truncatedRows, truncatedColumns }
}
