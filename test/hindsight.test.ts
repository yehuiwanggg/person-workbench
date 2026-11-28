import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_HINDSIGHT_API_URL,
  DEFAULT_HINDSIGHT_BANK,
  flattenHindsightPages,
  hindsightStatusLabel,
  normalizeHindsightApiUrl,
  normalizeHindsightBankId,
  normalizeHindsightServerMode,
  normalizeHindsightToken,
  parseHindsightConfig,
} from '../src/shared/hindsight'

test('Hindsight 配置缺省时回退到共享 bank 和 Cloud 地址', () => {
  const config = parseHindsightConfig(null)
  assert.equal(config.apiUrl, DEFAULT_HINDSIGHT_API_URL)
  assert.equal(config.bankId, DEFAULT_HINDSIGHT_BANK)
  assert.equal(config.serverMode, 'cloud')
  assert.equal(config.apiToken, null)
})

test('Hindsight 配置会清理空白和末尾斜杠，保留未知字段由主进程负责', () => {
  const config = parseHindsightConfig({
    apiUrl: ' https://hindsight.example.com/// ',
    bankId: ' team::memory ',
    serverMode: 'self-hosted',
    apiToken: ' secret-token ',
  })
  assert.equal(config.apiUrl, 'https://hindsight.example.com')
  assert.equal(config.bankId, 'team::memory')
  assert.equal(config.serverMode, 'self-hosted')
  assert.equal(config.apiToken, 'secret-token')
})

test('Hindsight 地址、bank、token 拒绝非法输入', () => {
  assert.equal(normalizeHindsightApiUrl('ftp://example.com'), null)
  assert.equal(normalizeHindsightApiUrl('not a url'), null)
  assert.equal(normalizeHindsightApiUrl('https://example.com/api/'), 'https://example.com/api')
  assert.equal(normalizeHindsightBankId('bad\nbank'), null)
  assert.equal(normalizeHindsightServerMode('local'), null)
  assert.equal(normalizeHindsightToken('line\nbreak'), null)
  assert.equal(normalizeHindsightToken(''), null)
})

test('Hindsight daemon 模式按 apiPort 解析本机地址，不沿用 Cloud URL', () => {
  const defaultPort = parseHindsightConfig({
    apiUrl: 'https://api.hindsight.vectorize.io',
    serverMode: 'daemon',
  })
  assert.equal(defaultPort.apiUrl, 'http://127.0.0.1:9077')
  const customPort = parseHindsightConfig({ serverMode: 'daemon', apiPort: 9977 })
  assert.equal(customPort.apiUrl, 'http://127.0.0.1:9977')
})

test('Hindsight 页面树按文件夹展开且保持顺序', () => {
  const pages = flattenHindsightPages([
    {
      kind: 'folder',
      name: '项目',
      children: [
        { kind: 'page', id: 'p1', name: '架构', description: '总览', source_query: '架构' },
        { kind: 'page', id: 'p2', name: '部署' },
      ],
    },
    { kind: 'page', id: 'p3', name: '根页面' },
    { kind: 'folder', name: '空目录', children: [] },
  ])
  assert.deepEqual(pages, [
    { id: 'p1', name: '架构', description: '总览', folder: '项目', sourceQuery: '架构' },
    { id: 'p2', name: '部署', folder: '项目' },
    { id: 'p3', name: '根页面' },
  ])
})

test('Hindsight 状态文案覆盖三种状态', () => {
  assert.equal(hindsightStatusLabel('ready'), '已连接')
  assert.equal(hindsightStatusLabel('unconfigured'), '未配置')
  assert.equal(hindsightStatusLabel('error'), '连接失败')
})