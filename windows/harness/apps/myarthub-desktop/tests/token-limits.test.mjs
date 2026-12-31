import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TokenPreferences } from '../src/token-preferences.mjs'
import { effectiveLimits, validateLimits } from '../src/token-limits.mjs'
import { tokenBudget, enforceTokenBudget, InputLimitError } from '../src/request-tokens.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { checksum } from '../src/config.mjs'

const model = 'minimax-m3.1-flash@cn-low'
const target = { provider: 'myarthub-responses', model }
const primary = { id: model, supported_endpoint_types: ['openai-response'] }
const route = (row = {}) => siteCatalog({ data: [{ ...primary, ...row }] })
const budget = (contextWindow, maxInputTokens, maxOutputTokens) => ({ contextWindow, maxInputTokens, maxOutputTokens })

test('merge duplicate declarations only within the selected endpoint and full public ID', () => {
  const limits = { context_window: 500_000, max_input_tokens: 300_000, output_limit: 64_000 }
  const rows = [
    { ...primary, ...limits, endpoint_limits: { responses: { max_output_tokens: 24_000 }, chat: { max_output_tokens: 512 } } },
    { ...primary, supported_endpoint_types: ['openai-responses'], capabilities: { limits: { inputTokenLimit: 110_000 } } },
    { ...primary, contextLength: 400_000, maxOutputTokens: 32_000 },
    { ...primary, supported_endpoint_types: ['anthropic'], context_length: 128, outputTokenLimit: 64 },
    { ...primary, id: model.split('@')[0], context_length: 123 },
  ]
  for (const data of [rows, rows.toReversed()]) {
    const { adapter } = siteCatalog({ data }).models.find(m => m.publicId === model)
    assert.deepEqual(adapter, { ...budget(400_000, 110_000, 24_000),
      limitSources: { contextWindow: 'catalog', maxInputTokens: 'catalog', maxOutputTokens: 'catalog' } })
  }
})

test('top-level and capability aliases, native fields, malformed values and unknown models', () => {
  const gemini = route({ id: 'gemini-helium@count', supported_endpoint_types: ['gemini'],
    inputTokenLimit: 200_000, outputTokenLimit: 16_000 }).models[0].adapter
  assert.equal(gemini.contextWindow, 1_048_576)
  assert.equal(gemini.maxInputTokens, 200_000)
  assert.equal(gemini.maxOutputTokens, 16_000)
  const unknown = route({ id: 'unknown@low', context_length: -12, max_input_tokens: '64000', max_output_tokens: 0,
    capabilities: { maxOutputTokens: 5.2, contextWindow: 1 } }).models[0].adapter
  assert.deepEqual(unknown, { ...budget(272_000, 272_000, 8192),
    limitSources: { contextWindow: 'fallback', maxInputTokens: 'context', maxOutputTokens: 'fallback' } })
  const small = route({ contextLength: 4096, maxOutputTokens: 64000, maxInputTokens: 128000 }).models[0].adapter
  assert.deepEqual(effectiveLimits(small), budget(4096, 4096, 4096))
  const deepseek = route({ id: 'deepseek-v4.1-flash-1214@cn-low', context_window: 1_048_576, max_output_tokens: 393_216 }).models[0].adapter
  assert.equal(deepseek.maxOutputTokens, 393_216)
})

test('blank limits follow route increases and decreases without freezing values at first use', () => {
  for (const value of [32_000, 272_000, 1_048_576, 2_000_000, 64_000]) {
    const data = { limits: { context: value, input: value - 3400, output: value / 4 } }
    const caps = route({ ...data, max_tokens: 1024 }).models[0].adapter
    assert.deepEqual(effectiveLimits(caps), budget(value, value - 3400, value / 4))
    assert.deepEqual(caps.limitSources, { contextWindow: 'catalog', maxInputTokens: 'catalog', maxOutputTokens: 'catalog' })
  }
  const unknown = route({ id: 'new@fast', maxTokens: 524_288 }).models[0].adapter
  assert.equal(unknown.maxOutputTokens, 524_288)
  assert.equal(unknown.limitSources.contextWindow, 'fallback')
  assert.equal(unknown.limitSources.maxOutputTokens, 'catalog')
  const specific = route({ top_provider: { context_length: 512_000, max_completion_tokens: 24_000 },
    endpoint_limits: { responses: { limit: { output: 12_000 } }, chat: { max_tokens: 1024 } } }).models[0].adapter
  assert.deepEqual(effectiveLimits(specific), budget(512_000, 512_000, 12_000))
})

test('model references do not masquerade as advertised route ceilings or user preferences', () => {
  const m = route().models[0].adapter
  assert.equal(m.contextWindow, 1_000_000)
  assert.equal(m.maxOutputTokens, 524_288)
  assert.equal(m.limitSources.maxInputTokens, 'context')
  assert.deepEqual(effectiveLimits(m), budget(1_000_000, 1_000_000, 524_288))
  const astra = route({ id: 'gpt-6.3-astra@sale' }).models[0].adapter
  assert.equal(astra.maxInputTokens, 922_000)
  assert.deepEqual(effectiveLimits(astra, { contextWindow: 1_050_000 }), budget(1_050_000, 922_000, 128_000))
  assert.deepEqual(effectiveLimits(m, { contextWindow: 10_000, maxInputTokens: 9_000 }), budget(10_000, 9000, 1000))
  assert.deepEqual(effectiveLimits(m, { contextWindow: 8000, maxOutputTokens: 4500 }), budget(8000, 3500, 4500))
  assert.deepEqual(effectiveLimits(m, { maxInputTokens: 1234 }), budget(1_000_000, 1234, 524_288))
  assert.deepEqual(effectiveLimits(m, { contextWindow: 50_000 }), budget(50_000, 50_000, 50_000))
  const large = route({ id: 'kimi-k3' }).models[0].adapter
  assert.equal(large.maxOutputTokens, 1_048_576)
  assert.deepEqual(effectiveLimits(large), budget(1_048_576, 1_048_576, 1_048_576))
})

test('a reduced new-chat default does not reserve the whole window for an old manual limit', () => {
  const caps = { ...budget(1_000_000, 1_000_000, 524_288), defaultContextWindow: 32_000 }
  for (const saved of [{ maxInputTokens: 512000 }, { maxOutputTokens: 32000 }, { maxInputTokens: 512000, maxOutputTokens: 80000 }]) {
    assert.deepEqual(effectiveLimits(caps, saved), budget(32000, 32000, 32000))
  }
  assert.deepEqual(effectiveLimits(caps, { maxInputTokens: 90000, maxOutputTokens: 8000 }), budget(32000, 32000, 8000))
  assert.deepEqual(effectiveLimits(caps, { contextWindow: 81000 }), budget(81000, 81000, 81000))
  assert.throws(() => validateLimits(caps, { maxInputTokens: 32000 }))
})

test('automatic output reads the current route, including decreases, not a global preset', () => {
  for (const id of ['gemini-helium-black@count', 'gemini-4-helium', '[aistudio]gemini-helium-抗截断@gemini-count']) {
    const raw = { id, supported_endpoint_types: ['gemini', 'openai-response'] }
    for (const max_output_tokens of [undefined, 1_500, 24_590, 41_008, 6_144]) {
      const profile = route({ ...raw, max_output_tokens }).models[0].adapter
      assert.equal(effectiveLimits(profile).maxOutputTokens, max_output_tokens ?? 65_536)
      assert.equal(profile.limitSources.maxOutputTokens, max_output_tokens ? 'catalog' : 'profile')
    }
  }
})

test('numeric controls require a positive integer and one shared budget', () => {
  const caps = budget(128_000, 100_000, 64_000)
  for (const preferred of [null, [], 3, { model: 'x' }, { contextWindow: 1 }, { maxInputTokens: 0 }, { maxInputTokens: NaN },
    { maxOutputTokens: '5' }, { maxInputTokens: 3.2 }, { maxOutputTokens: 64001 }, { maxInputTokens: 100001 },
    { contextWindow: 128001 }, { contextWindow: 4000, maxOutputTokens: 4000 }, { maxInputTokens: 90_000, maxOutputTokens: 40_000 },
    { contextWindow: 4000, maxInputTokens: 4000 }]) {
    assert.throws(() => validateLimits(caps, preferred))
  }
  assert.deepEqual(validateLimits(caps, budget(128000, 64000, 64000)), budget(128000, 64000, 64000))
  assert.deepEqual(validateLimits(caps, {}), {})
})

test('account settings survive reload, do not cross aliases, and recover after smaller catalog limits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'prism-token-test-'))
  const file = join(dir, 'preferences.json')
  const store = new TokenPreferences(file)
  await store.load()
  const catalog = siteCatalog({ data: [primary, { ...primary, id: 'minimax-m3.1-flash@other' }] })
  const before = checksum(catalog)
  const read = store.read(catalog, catalog, target)
  const preferred = budget(400_000, 300_000, 32_000)
  await store.save(catalog, catalog, { ...target, preferred }, read.version)
  await assert.rejects(store.save(catalog, catalog, { ...target, preferred: {} }, read.version), /更新/)
  const fresh = new TokenPreferences(file)
  await fresh.load()
  assert.deepEqual(fresh.read(catalog, catalog, target).preferred, preferred)
  assert.deepEqual(fresh.project(catalog, catalog).models[0].adapter, preferred)
  assert.deepEqual(fresh.project(catalog, catalog).models[1].adapter, budget(1_000_000, 1_000_000, 524_288))
  const shrunk = route({ context_window: 64000, max_input_tokens: 40000, max_output_tokens: 4096 })
  assert.deepEqual(fresh.project(shrunk, shrunk).models[0].adapter, budget(64_000, 40_000, 4096))
  assert.deepEqual(fresh.project(catalog, catalog).models[0].adapter, preferred)
  const hidden = { ...catalog, models: [] }
  assert.throws(() => fresh.read(hidden, catalog, target), /线路/)
  const reRouted = route({ supported_endpoint_types: ['openai'] })
  assert.deepEqual(fresh.read(reRouted, reRouted, { ...target, provider: 'myarthub-chat' }).preferred, {})
  const second = new TokenPreferences(join(dir, 'second-account.json'))
  await second.load()
  assert.deepEqual(second.read(catalog, catalog, target).preferred, {})
  await fresh.save(catalog, catalog, { ...target, preferred: {} }, fresh.read(catalog, catalog, target).version)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {})
  assert.equal(checksum(catalog), before)
})

test('corrupt local preferences are not overwritten and legacy catalogs still get token limits', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'prism-token-test-')), 'preferences.json')
  await writeFile(file, '{')
  const store = new TokenPreferences(file)
  await assert.rejects(store.load())
  const catalog = route()
  catalog.models[0].adapter = { contextWindow: 32768, maxOutputTokens: 4096 }
  const view = store.read(catalog, catalog, target)
  assert.deepEqual(store.project(catalog, catalog).models[0].adapter, budget(32768, 32768, 4096))
  await assert.rejects(store.save(catalog, catalog, { ...target, preferred: {} }, view.version), /损坏/)
  assert.equal(await readFile(file, 'utf8'), '{')
})

test('the final local bridge caps every wire spelling without inflating a smaller call', () => {
  const limits = tokenBudget('8192:2048:16384')
  assert.equal(tokenBudget(undefined), undefined)
  for (const invalid of ['0:2048:8192', '1:0:2', '1:1:10000001', '1:3:2', '3:1:2', 'Infinity:65536','1:1:1','1:1x']) assert.throws(() => tokenBudget(invalid))
  assert.deepEqual(tokenBudget('2:2:2'), { input: 2, output: 2, contextWindow: 2 })
  for (const [path, field] of [['/v1/chat/completions', 'max_tokens'], ['/v1/chat/completions', 'max_completion_tokens'],
    ['/v1/responses', 'max_output_tokens'], ['/v1/messages', 'max_tokens'], ['/v1beta/models/gemini:streamGenerateContent', 'maxOutputTokens']]) {
    const native = field === 'maxOutputTokens'
    for (const n of [2048, 9999, 512]) {
      const item = { [field]: n }
      const payload = native ? { generationConfig: item } : item
      const result = JSON.parse(enforceTokenBudget(Buffer.from(JSON.stringify(payload)), path, limits))
      assert.equal((native ? result.generationConfig : result)[field], Math.min(n, 2048))
    }
  }
})

test('a completely full window never sends zero output tokens, even with both limits at maximum', () => {
  const body = Buffer.from(JSON.stringify({ input: 'text' }))
  const guard = window => JSON.parse(enforceTokenBudget(body, '/v1/responses', tokenBudget([window, window, window].join(':'))))
  const used = 500 - guard(500).max_output_tokens
  assert.equal(guard(used + 1).max_output_tokens, 1)
  assert.throws(() => guard(used), InputLimitError)
})

test('shared automatic limits leave space for the actual prompt without permanently reducing capacity', () => {
  const limits = tokenBudget('12000:10000:12000')
  const request = n => JSON.parse(enforceTokenBudget(Buffer.from(JSON.stringify({
    input: '测'.repeat(n), max_output_tokens: 10000,
  })), '/v1/responses', limits)).max_output_tokens
  assert.equal(request(100), 10000)
  assert.ok(request(9000) < 3000 && request(9000) > 2900)
  assert.throws(() => request(12000), InputLimitError)
  assert.equal(request(100), 10000)
})

test('context guard counts system text, CJK, history and tools but never charges base64 as prompt text', () => {
  const guard = (data, input = 200) =>
    enforceTokenBudget(Buffer.from(JSON.stringify(data)), '/v1/responses', { input, output: 100, contextWindow: 8192 })
  for (const data of [{ input: '上下文'.repeat(100) }, { messages: [{ role: 'user', content: 'abc'.repeat(500) }] },
    { contents: [{ parts: [{ text: 'z'.repeat(1200) }] }] }, { instructions: 'x'.repeat(1200) },
    { systemInstruction: 'x'.repeat(1200) }, { tools: [{ description: 'x'.repeat(1200) }] }]) {
    assert.throws(() => guard(data), InputLimitError)
  }
  const image = { input: [{ type: 'input_image', image_url: 'data:image/png;base64,' + 'a'.repeat(100000) }] }
  assert.throws(() => guard(image), InputLimitError)
  assert.equal(JSON.parse(guard(image, 2048)).max_output_tokens, 100)
})
