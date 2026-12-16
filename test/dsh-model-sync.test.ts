import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse, stringify } from 'yaml'
import { syncDshModels } from '../src/main/dsh/dsh-model-sync'

test('desktop model sync keeps unrelated patches and credentials, rotates keys and removes managed routes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pw-model-sync-'))
  try {
    const source = join(root, 'source')
    const target = join(root, 'target')
    const sourceProfile = join(source, 'profiles', 'desktop')
    const targetProfile = join(target, 'profiles', 'web')
    await mkdir(sourceProfile, { recursive: true })
    await mkdir(targetProfile, { recursive: true })
    const sourcePatch = join(sourceProfile, 'cordis.patch.yml')
    const targetPatch = join(targetProfile, 'cordis.patch.yml')
    const sourceKeys = join(source, '.credentials.yaml')
    const targetKeys = join(target, '.credentials.yaml')
    const row = (providers: object) => ({ id: 'llm-pi-ai', config: { providers } })
    const local = { apiKeyEnv: 'SHARED', models: [{ id: 'local' }] }
    await writeFile(targetPatch, '# Keep this comment\n' + stringify([{ id: 'unrelated', config: { enabled: true } }, row({ local })]))
    const records = { localGrant: { kind: 'grant', payload: {} } }
    await writeFile(targetKeys, stringify({ version: 1, refs: { SHARED: 'local-test-key' }, records }))
    await writeFile(sourcePatch, stringify([row({ magpie: { api: 'openai-responses', apiKeyEnv: 'SHARED', models: [{ id: 'remote' }] } })]))
    await writeFile(sourceKeys, stringify({ version: 1, refs: { SHARED: 'desktop-test-key', OTHER: 'unrelated-test-key' } }))
    await syncDshModels(source, target)
    const patch = await readFile(targetPatch, 'utf8')
    const parsed = parse(patch)
    const providers = parsed[1].config.providers
    assert.match(patch, /# Keep this comment/)
    assert.equal(parsed[0].config.enabled, true)
    assert.deepEqual(providers.local, local)
    assert.equal(providers.magpie.api, 'openai-responses')
    const importedRef = providers.magpie.apiKeyEnv
    assert.notEqual(importedRef, 'SHARED')
    assert.deepEqual(parse(await readFile(targetKeys, 'utf8')), { version: 1, records, refs: { SHARED: 'local-test-key', [importedRef]: 'desktop-test-key' } })
    await writeFile(sourceKeys, stringify({ version: 1, refs: { SHARED: 'rotated-test-key' } }))
    await syncDshModels(source, target)
    assert.equal(parse(await readFile(targetKeys, 'utf8')).refs[importedRef], 'rotated-test-key')
    await writeFile(sourcePatch, '[invalid')
    await assert.rejects(syncDshModels(source, target))
    assert.equal(await readFile(targetPatch, 'utf8'), patch)
    await writeFile(sourcePatch, '[]')
    await syncDshModels(source, target)
    assert.deepEqual(parse(await readFile(targetPatch, 'utf8'))[1].config.providers, { local })
    assert.deepEqual(parse(await readFile(targetKeys, 'utf8')).refs, { SHARED: 'local-test-key' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('desktop model sync repairs a default model that left the synchronized catalog', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pw-model-default-'))
  try {
    const source = join(root, 'source')
    const target = join(root, 'target')
    const sourceProfile = join(source, 'profiles', 'desktop')
    const targetProfile = join(target, 'profiles', 'web')
    await mkdir(sourceProfile, { recursive: true })
    await mkdir(targetProfile, { recursive: true })
    const sourcePatch = join(sourceProfile, 'cordis.patch.yml')
    const targetPatch = join(targetProfile, 'cordis.patch.yml')
    const providerRow = (models: string[]) => ({
      id: 'llm-pi-ai',
      config: { providers: { qwen: { apiKeyEnv: 'QWEN_KEY', models: models.map((id) => ({ id })) } } },
    })
    const defaultRow = (provider: string, model: string, reasoningEffort?: string) => ({
      id: 'agent-default-model',
      config: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
    })
    const readDefault = async () => parse(await readFile(targetPatch, 'utf8'))
      .find((entry: { id?: string }) => entry.id === 'agent-default-model').config

    await writeFile(targetPatch, stringify([providerRow(['old-model']), defaultRow('qwen', 'old-model', 'max')]))
    await writeFile(sourcePatch, stringify([providerRow(['new-model']), defaultRow('qwen', 'new-model')]))

    // 默认模型换成桌面端的新模型，旧默认上的 reasoningEffort 不跟着搬到新模型。
    await syncDshModels(source, target)
    assert.deepEqual(await readDefault(), { provider: 'qwen', model: 'new-model' })

    // 默认模型仍在目录里时不动它，保留工作台自己选过的模型。
    await writeFile(sourcePatch, stringify([providerRow(['new-model', 'extra-model']), defaultRow('qwen', 'extra-model')]))
    await syncDshModels(source, target)
    assert.deepEqual(await readDefault(), { provider: 'qwen', model: 'new-model' })

    // 桌面端默认也失效时，退回同供应商目录里的第一个模型。
    await writeFile(targetPatch, stringify([providerRow(['new-model']), defaultRow('qwen', 'new-model')]))
    await writeFile(sourcePatch, stringify([providerRow(['fresh-model']), defaultRow('qwen', 'gone-model')]))
    await syncDshModels(source, target)
    assert.deepEqual(await readDefault(), { provider: 'qwen', model: 'fresh-model' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
