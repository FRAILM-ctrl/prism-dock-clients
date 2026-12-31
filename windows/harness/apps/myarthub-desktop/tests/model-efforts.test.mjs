import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modelEfforts, usesAdaptiveClaudeEffort } from '../src/model-efforts.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'

function catalog(id, endpoint, extra = {}) {
  return siteCatalog({ data: [{ id, supported_endpoint_types: [endpoint], ...extra }] }).models[0]
}

function choices(id, endpoint, extra = {}) {
  const model = catalog(id, endpoint, extra)
  return Object.keys(modelEfforts(model) || {})
}

function directModel(publicId, protocol, { reasoningEfforts, capabilities = {} } = {}) {
  return { publicId, protocol, adapter: { contextWindow: 128000, maxOutputTokens: 8192, ...(reasoningEfforts ? { reasoningEfforts } : {}) }, capabilities }
}

test('OpenAI reasoning choices follow the exact model family, not a shared default ladder', () => {
  const full = ['low', 'medium', 'high', 'xhigh', 'max']
  const extended = ['low', 'medium', 'high', 'xhigh']
  assert.deepEqual(choices('gpt-6.3-astra@sale', 'openai-response'), full)
  assert.deepEqual(choices('gpt-6.2-sol', 'openai-response'), full)
  assert.deepEqual(choices('gpt-6.1-terra', 'openai'), full)
  assert.deepEqual(choices('gpt-6.1-sol', 'openai-response'), full)
  assert.deepEqual(choices('gpt-6.3-astra', 'openai-response'), full)
  assert.deepEqual(choices('gpt-5.5', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.5-2026-04-23', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.4-mini', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.3-codex', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.2', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.1', 'openai-response'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gpt-5-mini', 'openai-response'), [])
  assert.deepEqual(choices('gpt-4o', 'openai'), [])
})

test('Gemini exposes native levels per exact model and hides unverified or incompatible IDs', () => {
  assert.deepEqual(choices('gemini-3.1-pro-preview-vertex-express@count', 'gemini'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3.8-flash-deepsearch@count', 'gemini'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3.6-flash-preview', 'gemini'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3-pro-preview', 'gemini'), ['low', 'high'])
  assert.deepEqual(choices('gemini-3.1-flash-lite-image', 'gemini'), ['minimal', 'high'])
  assert.deepEqual(choices('gemini-2.5-pro', 'gemini'), [])
  assert.deepEqual(choices('gemini-4-carbon', 'gemini'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-4-neon-aistudio', 'gemini'), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(choices('gemini-4-hydrogen-enterprise', 'gemini'), ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(choices('gemini-4-argon-cursor', 'gemini'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3.1-flash-lite', 'gemini'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-nano-banana-3', 'gemini'), ['minimal', 'medium', 'high'])
  assert.deepEqual(choices('gemini-robotics-er-2-preview', 'gemini'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-4-carbon', 'gemini', { reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }), ['low', 'medium', 'high'])
})

test('Claude Messages effort choices differ by model and adaptive-thinking support', () => {
  assert.deepEqual(choices('claude-opus-4-5', 'anthropic'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('claude-sonnet-4-5', 'anthropic'), [])
  assert.deepEqual(choices('claude-opus-4-6', 'anthropic'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices('claude-sonnet-4-6', 'anthropic'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices('claude-opus-4-7', 'anthropic'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(choices('claude-mythos-preview', 'anthropic'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices('claude-mythos-5-2', 'anthropic'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(choices('claude-opus-4-6', 'openai-response'), [])

  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-5', protocol: 'messages' }), false)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-6', protocol: 'messages' }), true)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-7-20261216', protocol: 'messages' }), true)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-6', protocol: 'responses' }), false)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-6', protocol: 'messages', capabilities: { adaptiveThinking: false } }), false)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-custom', protocol: 'messages', capabilities: { adaptiveThinking: true } }), true)
})

test('site declarations narrow verified choices and can describe an otherwise unknown model', () => {
  assert.deepEqual(choices('some-model', 'openai-response', { reasoning_efforts: ['medium', 'high', 'default'] }), ['medium', 'high'])
  assert.deepEqual(choices('deepseek-v4-pro', 'openai-response', { reasoning_efforts: ['medium', 'high'] }), ['medium', 'high'])
  assert.deepEqual(choices('gpt-5.4-mini', 'openai-response', { reasoning_efforts: ['minimal', 'medium', 'max'] }), ['medium'])
  assert.deepEqual(choices('gemini-3.1-pro-preview', 'gemini', { reasoning_efforts: ['minimal', 'medium', 'max'] }), ['medium'])
  assert.deepEqual(choices('some-model', 'gemini', { reasoning_efforts: ['xhigh', 'max'] }), ['xhigh'])
  assert.deepEqual(choices('some-model', 'gemini', { reasoning_efforts: ['max'] }), [])
  assert.deepEqual(choices('gpt-6.3-astra', 'openai-response', { capabilities: { reasoning: false }, reasoning_efforts: ['low', 'high'] }), [])
})

test('manual mappings cannot add levels outside the model capability matrix', () => {
  const gpt = directModel('gpt-5.4-mini', 'responses', { reasoningEfforts: {
    minimal: 'minimal', low: 'low', high: 'high', max: 'max',
  } })
  assert.deepEqual(Object.keys(modelEfforts(gpt)), ['low', 'high'])

  const gemini = directModel('gemini-3-pro-preview', 'gemini', { reasoningEfforts: {
    low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
  } })
  assert.deepEqual(Object.keys(modelEfforts(gemini)), ['low', 'high'])
})

test('effort hints apply only to the selected protocol row for a duplicated model ID', () => {
  const model = siteCatalog({ data: [
    { id: 'gpt-6.3-astra', supported_endpoint_types: ['openai-response'], reasoning_efforts: ['low', 'medium', 'xhigh'] },
    { id: 'gpt-6.3-astra', supported_endpoint_types: ['openai'], reasoning_efforts: ['high'] },
  ] }).models[0]
  assert.equal(model.protocol, 'responses')
  assert.deepEqual(Object.keys(modelEfforts(model)), ['low', 'medium', 'xhigh'])
})












