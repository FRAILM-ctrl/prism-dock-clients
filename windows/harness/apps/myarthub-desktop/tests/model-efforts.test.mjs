import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modelEfforts, usesAdaptiveClaudeEffort } from '../src/model-efforts.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { supportsPersistent } from '../src/persistent.mjs'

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
  assert.deepEqual(choices('gpt-6-astra', 'openai-response'), full)
  for (const id of ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna']) {
    assert.deepEqual(choices(id, 'openai-response'), ['disabled', ...full], id)
  }
  assert.deepEqual(choices('gpt-6.3-astra', 'openai-response'), full)
  assert.deepEqual(choices('gpt-5.5', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.5-2026-04-23', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.4-mini', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.3-codex', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.2', 'openai-response'), extended)
  assert.deepEqual(choices('gpt-5.1', 'openai-response'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gpt-5-mini', 'openai-response'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gpt-5.6-sol@welfare', 'openai-response'), ['disabled', ...full])
  assert.deepEqual(choices('gpt-5.4-pro', 'openai-response'), ['medium', 'high', 'xhigh'])
  assert.deepEqual(choices('gpt-4o', 'openai'), [])
})

test('Gemini exposes native levels per exact model and hides unverified or incompatible IDs', () => {
  assert.deepEqual(choices('gemini-3.1-pro-preview-vertex-express@count', 'gemini'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3.8-flash-deepsearch@count', 'gemini'), ['low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3.6-flash-preview', 'gemini'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-3-pro-preview', 'gemini'), ['low', 'high'])
  assert.deepEqual(choices('gemini-3.1-flash-lite-image', 'gemini'), ['minimal', 'high'])
  assert.deepEqual(choices('gemini-2.5-pro', 'gemini'), ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-2.5-flash', 'gemini'), ['disabled', 'minimal', 'low', 'medium', 'high'])
  assert.deepEqual(choices('gemini-2.5-flash-image', 'gemini'), [])
  assert.deepEqual(choices('gemini-3.1-flash-lite-preview', 'gemini'), ['minimal', 'low', 'medium', 'high'])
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
  assert.deepEqual(choices('claude-sonnet-4-5', 'anthropic'), ['disabled', 'low', 'medium', 'high'])
  assert.deepEqual(choices('claude-haiku-4-5', 'anthropic', { max_output_tokens: 1024 }), [])
  assert.deepEqual(choices('claude-opus-4-6', 'anthropic'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices('claude-sonnet-4-6', 'anthropic'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices('claude-opus-4-7', 'anthropic'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(choices('claude-mythos-preview', 'anthropic'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices('claude-mythos-5-2', 'anthropic'), ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(Object.keys(modelEfforts(directModel('claude-opus-4-6', 'responses'))), ['low', 'medium', 'high', 'max'])

  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-5', protocol: 'messages' }), false)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-6', protocol: 'messages' }), true)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-7-20261216', protocol: 'messages' }), true)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-6', protocol: 'responses' }), false)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-opus-4-6', protocol: 'messages', capabilities: { adaptiveThinking: false } }), false)
  assert.equal(usesAdaptiveClaudeEffort({ publicId: 'claude-custom', protocol: 'messages', capabilities: { adaptiveThinking: true } }), true)
})

test('site declarations narrow verified choices and can describe an otherwise unknown model', () => {
  assert.deepEqual(choices('some-model', 'openai-response', { reasoning_efforts: ['medium', 'high', 'default'] }), ['medium', 'high'])
  assert.deepEqual(choices('deepseek-v4-pro', 'openai-response', { reasoning_efforts: ['medium', 'high'] }), ['high'])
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

test('legacy Astra rows keep effort restrictions and denials on the selected Responses route', () => {
  const id = 'gpt-6.3-astra@sale'
  const legacy = { id, supported_endpoint_types: ['openai'], reasoning_efforts: ['medium'], capabilities: { persistent: false } }
  const [selected] = siteCatalog({ data: [legacy] }).models
  assert.deepEqual(modelEfforts(selected), { medium: 'medium' })
  assert.equal(supportsPersistent(selected), false)
  const denied = { ...legacy, capabilities: { reasoning: false } }
  const [blocked] = siteCatalog({ data: [legacy, denied] }).models
  assert.equal(modelEfforts(blocked), false)
  assert.equal(supportsPersistent(blocked), false)
  const native = { id, supported_endpoint_types: ['openai-response'], reasoning_efforts: ['high'] }
  for (const data of [[native, denied], [denied, native]]) {
    const [model] = siteCatalog({ data }).models
    assert.deepEqual(modelEfforts(model), { high: 'high' })
    assert.equal(supportsPersistent(model), true)
  }
})

test('only a Responses route with explicit persistent support can opt in, and denials win', () => {
  const id = 'other-model@fast'
  const allow = { id, supported_endpoint_types: ['openai-response'], capabilities: { persistent: true } }
  const deny = { ...allow, capabilities: { persistent: false } }
  const chat = { ...allow, supported_endpoint_types: ['openai'] }
  const supports = data => supportsPersistent(siteCatalog({ data }).models[0])
  assert.equal(supports([allow]), true)
  assert.equal(supports([chat]), false)
  assert.equal(supports([chat, { ...allow, capabilities: {} }]), false)
  assert.equal(supports([allow, deny]), false)
  assert.equal(supports([deny, allow]), false)
  assert.equal(supports([allow, { ...allow, capabilities: { reasoning: false } }]), false)
  assert.equal(supports([{ ...allow, id: 'codex-auto-review' }]), false)
})

test('public IDs retain their groups and expose model-specific choices across the mixed site catalog', () => {
  const normal = ['low', 'medium', 'high']
  const extended = [...normal, 'xhigh']
  const full = [...extended, 'max']
  const cases = [
    [full, 'minimax-m3.1-flash@cn-low', 'MiniMax-M3.1-Flash@minimax-official', 'minimax-m4@cn-low', 'MiniMax-M4'],
    [['disabled', 'enabled'], 'MiniMax-M3@minimax-official', 'mimo-v2.6-pro@cn-low'],
    [['disabled', 'low', 'high', 'max'], 'deepseek-v4-pro@deepseek-self', 'deepseek-v4-1-flash-261017@cn-low',
      'deepseek-v4.1-flash-1214@cn-low', 'deepseek-v4-1-flash-260910', 'deepseek-v4-1-flash-1214'],
    [['low', 'high', 'max'], 'glm-5.3-flash', 'glm-5.4', 'glm-5.3', 'kimi-k3', 'kimi-k3.1-pro@cn-low'],
    [normal, 'step-5-preview', 'grok-4.5', 'claude-opus-4-5-20251101@kiro-enterprise'],
    [extended, 'grok-4.6', 'grok-4.7'],
    [[...normal, 'max'], 'claude-opus-4-6-thinking@max', 'claude-sonnet-4.6@quick-enterprise'],
    [full, 'claude-opus-4-8-thinking@max-0', 'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-opus-5',
      'claude-sonnet-5', 'claude-opus-5-5-thinking', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6'],
    [['disabled', ...normal], 'claude-haiku-4-5-20251001', 'claude-sonnet-4-5-20250929@max'],
    [normal, '[官逆]gemini-3.1-pro-extended-tools@gemini-count', 'gemini-3.8-flash-抗截断-s1@gemini-count',
      '[Vertex AI Express]gemini-3.1-pro-preview@gemini-count', 'gemini-3.8-flash-black@gemini-count'],
    [extended, '[aistudio]gemini-4-neon-抗截断@gemini-count', '[enterprise]gemini-4-hydrogen@gemini-count'],
    [['minimal', ...extended], 'gemini-helium-black@gemini-count', 'gemini-4-helium', '[官逆]gemini-helium@gemini-count'],
  ]
  for (const [expected, ...ids] of cases) for (const id of ids) {
    const supported_endpoint_types = ['openai', 'openai-response', id.includes('gemini') ? 'gemini' : 'anthropic']
    const [model] = siteCatalog({ data: [{ id, supported_endpoint_types }] }).models
    assert.equal(model.publicId, id)
    assert.deepEqual(Object.keys(modelEfforts(model)), expected, id)
  }
})

test('fixed-group Gemini black-count aliases preserve their family levels', () => {
  for (const id of ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash']) {
    assert.deepEqual(choices(id + '-black-count', 'gemini'), choices(id, 'gemini'))
  }
})

test('new models use route declarations, including structured and mixed-case SDK hints', () => {
  const id = 'new-model@max'
  assert.deepEqual(choices(id, 'openai-responses', { supported_reasoning_efforts: [
    { reasoning: 'default' }, { effort: 'LOW' }, { level: 'Medium' }, { id: 'high' }, { value: 'max' },
  ] }), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(choices(id, 'openai-chat', { capabilities: { reasoning: { levels: ['none', 'high'] } } }), ['disabled', 'high'])
  assert.deepEqual(choices(id, 'anthropic-messages', { capabilities: { thinking: { levels: ['on', 'off'] } } }), ['disabled', 'enabled'])
  assert.deepEqual(choices(id, 'google-generative-ai', { thinkingLevels: ['LOW', 'xhigh', 'max'] }), ['low', 'xhigh'])
  assert.deepEqual(choices(id, 'openai', { effort: { supported_levels: ['none', 'low', 'high'], default_level: 'high' } }), ['disabled', 'low', 'high'])
  assert.deepEqual(choices(id, 'openai-response', { reasoning_effort: 'max' }), [])
  assert.deepEqual(choices('codex-auto-review@welfare', 'openai-response'), [])
  assert.deepEqual(choices('codex-auto-review@welfare', 'openai-response', { reasoningLevels: ['low', 'high'] }), [])
  assert.deepEqual(choices('openai/codex-auto-review@auto', 'openai', { supported_thinking_levels: ['medium'] }), [])
  assert.deepEqual(choices(id, 'openai', { supported_thinking_levels: ['medium'] }), ['medium'])
  assert.deepEqual(choices('minimax-m3.1-flash-unknown@cn-low', 'openai-response'), [])
})

test('conflicting endpoint hints cannot add unsupported levels or override denials', () => {
  const id = 'minimax-m3.1-flash@cn-low'
  const first = { id, supported_endpoint_types: ['openai-responses'], reasoningEfforts: ['none', 'low', 'high'] }
  const narrowed = { id, supported_endpoint_types: ['openai-response'], capabilities: { reasoning_levels: ['high', 'max'] } }
  const denied = { id, supported_endpoint_types: ['openai-response'], supports_reasoning: false }
  for (const data of [[first, narrowed, denied], [denied, narrowed, first]]) {
    assert.equal(modelEfforts(siteCatalog({ data }).models[0]), false)
  }
  const [model] = siteCatalog({ data: [first, narrowed, { ...denied, supported_endpoint_types: ['anthropic'] }] }).models
  assert.equal(model.protocol, 'responses')
  assert.deepEqual(modelEfforts(model), { high: 'high' })
  assert.deepEqual(choices(id, 'openai-response', { reasoning_efforts: [] }), [])
})
