import assert from 'node:assert/strict'
import { test } from 'node:test'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { effectiveLimits, validateLimits } from '../src/token-limits.mjs'

test('legacy OpenAI listings still cap Astra Responses when switching billing groups', () => {
  const data = ['gpt-6.3-astra', 'gpt-6.3-astra@sale', 'gpt-6.3-astra-sale@enterprise'].map((id, i) => ({
    id, supported_endpoint_types: ['openai'], context_window: (i + 1) * 64_000,
    max_input_tokens: (i + 1) * 60_000, max_output_tokens: (i + 1) * 4_000,
  }))
  const { models } = siteCatalog({ data })
  for (const index of [2, 0, 1, 2]) {
    const { protocol, adapter, publicId } = models[index]
    const row = data[index]
    assert.equal(protocol, 'responses')
    assert.equal(publicId, row.id)
    assert.equal(adapter.contextWindow, row.context_window)
    assert.equal(adapter.maxInputTokens, row.max_input_tokens)
    assert.equal(adapter.maxOutputTokens, row.max_output_tokens)
    assert.deepEqual(adapter.limitSources, { contextWindow: 'catalog', maxInputTokens: 'catalog', maxOutputTokens: 'catalog' })
    const caps = { ...adapter, defaultContextWindow: 128_000 }
    assert.equal(effectiveLimits(caps).contextWindow, Math.min(row.context_window, 128_000))
    assert.throws(() => validateLimits(caps, { contextWindow: row.context_window + 1 }))
  }
})

test('an explicit Responses listing isolates its limits from Chat in either catalog order', () => {
  const id = 'gpt-6.3-astra@sale'
  const legacy = { id, supported_endpoint_types: ['openai'], context_window: 8_000, max_output_tokens: 512 }
  const native = { id, supported_endpoint_types: ['openai-responses'], context_window: 128_000, max_output_tokens: 16_000 }
  for (const data of [[legacy, native], [native, legacy]]) {
    const [{ adapter }] = siteCatalog({ data }).models
    assert.equal(adapter.contextWindow, 128_000)
    assert.equal(adapter.maxOutputTokens, 16_000)
  }
})
