import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogRelease, needsCatalogUpgrade, siteCatalog } from '../src/prism-catalog.mjs'
import { ModelOverrides, parsedConfig } from '../src/model-overrides.mjs'

const id = 'claude-sonnet-4-6@max-0'
const mixed = ['openai', 'openai-response', 'anthropic']

test('Claude uses Messages even with missing endpoints, mixed protocols or Chat media hints', () => {
  for (const name of [id, 'claude-haiku-4-5-20251001', 'anthropic/Claude-Opus-4.6-thinking@quick-enterprise']) {
    for (const types of [undefined, [], mixed, ['claude', 'openai'], ['openai-responses', 'anthropic-messages']]) {
      const [model] = siteCatalog({ data: [{ id: name, supported_endpoint_types: types,
        endpoint_capabilities: { openai: { audio: true, video: true } } }] }).models
      assert.equal(model.protocol, 'messages', name + ' ' + types)
      assert.equal(model.publicId, name)
      assert.equal(model.capabilities.audio, undefined)
    }
  }
})

test('Claude takes limits, tools and effort only from the selected endpoint and full route', () => {
  const rows = [
    { id, supported_endpoint_types: ['openai-response'], max_output_tokens: 123, capabilities: { tools: false, reasoning: false } },
    { id, supported_endpoint_types: ['anthropic'], max_output_tokens: 4096, capabilities: { tools: true }, reasoning_levels: ['high'] },
    { id: 'claude-sonnet-4-6@other', supported_endpoint_types: ['openai'] },
  ]
  for (const data of [rows, rows.toReversed()]) {
    const { models } = siteCatalog({ data })
    assert.deepEqual(models.map(m => [m.publicId, m.protocol]), [[id, 'messages']])
    assert.equal(models[0].adapter.maxOutputTokens, 4096)
    assert.equal(models[0].capabilities.tools, true)
    assert.deepEqual(models[0].capabilities.reasoningLevels, ['high'])
  }
})

test('an explicit non-Messages listing cannot fall back to Chat, Responses or another Claude group', () => {
  for (const types of [['openai'], ['openai-response'], ['openai', 'openai-responses'], ['gemini'], ['image-generation']]) {
    const row = { id, supported_endpoint_types: types }
    assert.throws(() => siteCatalog({ data: [row] }), /Claude.*Messages/)
    const catalog = siteCatalog({ data: [row, { id: 'other-claude' }, { id: 'gpt-5', supported_endpoint_types: mixed },
      { id: 'gemini-2.5-flash', supported_endpoint_types: [...mixed, 'gemini'] }] })
    assert.deepEqual(catalog.models.map(m => m.protocol), ['chat', 'responses', 'gemini'])
    assert.equal(catalog.defaults.text, 'other-claude')
  }
})

test('old site routes are corrected before refresh without rewriting local-only routes or the saved cache', () => {
  const cached = siteCatalog({ data: [{ id, supported_endpoint_types: ['anthropic'] }] })
  cached.models[0].protocol = 'responses'
  const old = { ...catalogRelease(cached), note: 'Prism Dock /v1/models v7' }
  assert.equal(needsCatalogUpgrade(old), true)
  const store = new ModelOverrides(undefined, () => {})
  assert.equal(store.resolve(cached).active.models[0].protocol, 'messages')
  const local = structuredClone(cached)
  Object.assign(local.models[0], { name: 'Custom label', protocol: 'chat' })
  local.models.push({ ...local.models[0], publicId: 'claude-sonnet-4-6@local' })
  store.saved = { base: cached, local }
  const updated = catalogRelease(siteCatalog({ data: [{ id, supported_endpoint_types: mixed }] }), old)
  assert.equal(needsCatalogUpgrade(updated), false)
  assert.equal(catalogRelease(updated.content, updated), updated)
  for (const base of [cached, updated.content]) {
    const { active } = store.resolve(base)
    assert.deepEqual(active.models.map(m => m.protocol), ['messages', 'chat'])
    assert.equal(active.models[0].name, 'Custom label')
  }
  assert.equal(cached.models[0].protocol, 'responses')
  assert.equal(parsedConfig(local).active.models[0].protocol, 'chat')
})

test('a local rename cannot revive a withdrawn Claude route and survives its return', () => {
  const other = { id: 'other' }
  const base = siteCatalog({ data: [other, { id }] })
  const local = structuredClone(base)
  local.defaults.text = id
  Object.assign(local.models[1], { name: 'My label', protocol: 'chat' })
  const store = new ModelOverrides(undefined, () => {})
  store.saved = { base, local }
  const blocked = siteCatalog({ data: [other, { id, supported_endpoint_types: ['openai'] }] })
  assert.deepEqual(store.resolve(blocked).active, blocked)
  const restored = store.resolve(base).active
  assert.equal(restored.defaults.text, id)
  assert.equal(restored.models[1].name, 'My label')
  assert.equal(restored.models[1].protocol, 'messages')
  assert.equal(local.models[1].protocol, 'chat')
  const replacement = siteCatalog({ data: [{ id: 'replacement' }] })
  store.saved = { base, local: { ...base, defaults: { text: id } } }
  assert.deepEqual(store.resolve(replacement).active, replacement)
})
