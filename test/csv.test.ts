import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCsv } from '../src/shared/csv'

test('CSV 解析：引号、转义引号与引号内换行', () => {
  const text = 'name,note\r\n"Zhang, San","line1\nline2"\r\n"Li ""Si""",ok\r\n'
  const result = parseCsv(text)
  assert.equal(result.delimiter, ',')
  assert.equal(result.totalRows, 3)
  assert.deepEqual(result.rows, [
    ['name', 'note'],
    ['Zhang, San', 'line1\nline2'],
    ['Li "Si"', 'ok'],
  ])
  assert.equal(result.truncatedRows, false)
  assert.equal(result.truncatedColumns, false)
})

test('CSV 解析：自动识别制表符与分号分隔，空文本返回空表', () => {
  assert.deepEqual(parseCsv('a\tb\n1\t2\n').rows, [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv('a;b\n1;2\n').rows, [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv('').rows, [])
  assert.deepEqual(parseCsv('\n\n').rows, [])
  // 末尾换行不会多出空行，BOM 会被去掉。
  assert.deepEqual(parseCsv('\uFEFFx,y\n').rows, [['x', 'y']])
})

test('CSV 解析：按行列上限截断，但总行列数仍准确', () => {
  const result = parseCsv('a,b,c\n1,2,3\n4,5,6\n7,8,9\n', { maxRows: 2, maxColumns: 2 })
  assert.equal(result.rows.length, 2)
  assert.deepEqual(result.rows, [['a', 'b'], ['1', '2']])
  assert.equal(result.totalRows, 4)
  assert.equal(result.totalColumns, 3)
  assert.equal(result.truncatedRows, true)
  assert.equal(result.truncatedColumns, true)
})

test('CSV 解析：空字段与只有分隔符的行保留列位置', () => {
  const result = parseCsv('a,b,c\n,,\n1,2,\n')
  assert.deepEqual(result.rows, [
    ['a', 'b', 'c'],
    ['', '', ''],
    ['1', '2', ''],
  ])
})
