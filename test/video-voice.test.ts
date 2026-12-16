import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseVoiceList } from '../src/main/video/voice'

test('解析 SAPI 语音列表', () => {
  const options = parseVoiceList(
    'Microsoft Huihui Desktop|zh-CN|Female\nMicrosoft Kangkang Desktop|zh-CN|Male\n'
    + 'Microsoft Zira Desktop|en-US|Female\n',
  )
  assert.equal(options.length, 3)
  assert.deepEqual(options[0], { name: 'Microsoft Huihui Desktop', culture: 'zh-CN', gender: 'Female' })
  assert.equal(options[2].culture, 'en-US')
})

test('忽略空行和没有分隔符的行；两段式行也接受（gender 留空）', () => {
  const options = parseVoiceList('\n\r\n  \n没有分隔符的一行\nTwo|fields\n')
  assert.deepEqual(options, [{ name: 'Two', culture: 'fields', gender: '' }])
})

test('空输出不报错', () => {
  assert.deepEqual(parseVoiceList(''), [])
})
