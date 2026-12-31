import assert from 'node:assert/strict'
import test from 'node:test'
import { catalogModelId, geminiModelId, inferenceRoute } from '../src/inference-route.mjs'

// Public Gemini-count names. Fixed groups return these without the route suffix.
const names = [
  '[官逆]gemini-3.1-flash-lite',
  '[官逆]gemini-3.1-pro',
  '[官逆]gemini-3.1-pro-canvas',
  '[官逆]gemini-3.1-pro-deepsearch',
  '[官逆]gemini-3.1-pro-extended',
  '[官逆]gemini-3.1-pro-extended-tools',
  '[官逆]gemini-3.1-pro-preview',
  '[官逆]gemini-3.1-pro-preview-canvas',
  '[官逆]gemini-3.1-pro-preview-deepsearch',
  '[官逆]gemini-3.1-pro-preview-extended',
  '[官逆]gemini-3.1-pro-preview-tools',
  '[官逆]gemini-3.1-pro-tools',
  '[官逆]gemini-3.1-pro-video',
  '[官逆]gemini-3.8-flash',
  '[官逆]gemini-3.8-flash-canvas',
  '[官逆]gemini-3.8-flash-deepsearch',
  '[官逆]gemini-3.8-flash-extended',
  '[官逆]gemini-3.8-flash-tools',
  '[官逆]gemini-4-carbon',
  '[官逆]gemini-4-carbon-tools',
  '[官逆]gemini-4-hydrogen',
  '[官逆]gemini-4-hydrogen-tools',
  '[官逆]gemini-4-neon',
  '[官逆]gemini-4-neon-tools',
  '[官逆]gemini-helium',
  '[aistudio]gemini-3.8-flash',
  '[aistudio]gemini-4-hydrogen',
  '[aistudio]gemini-4-neon',
  '[aistudio]gemini-4-neon-抗截断',
  '[aistudio]gemini-helium',
  '[aistudio]gemini-helium-抗截断',
  '[enterprise]gemini-3.1-pro-preview',
  '[enterprise]gemini-4-argon',
  '[enterprise]gemini-4-carbon',
  '[enterprise]gemini-4-hydrogen',
  '[enterprise]gemini-4-neon',
  '[Vertex AI Express]gemini-3.1-pro-preview',
  '[Vertex AI Express]gemini-4-argon',
  'gemini-3.8-flash-抗截断',
  'gemini-3.8-flash-抗截断-s1',
]

test('the 40 special Gemini-count IDs are valid JSON model names for fixed and auto groups', () => {
  for (const name of names) {
    assert.match(name, catalogModelId)
    assert.match(name + '@gemini-count', catalogModelId)
  }
  assert.deepEqual(inferenceRoute('/v1/responses'), { path: '/v1/responses', query: '' })
})

test('special names never enter native Gemini paths, including SDK URL encodings', () => {
  for (const name of names) {
    for (const id of [name, name + '@gemini-count']) {
      assert.doesNotMatch(id, geminiModelId)
      for (const segment of [id, encodeURIComponent(id), encodeURIComponent(encodeURIComponent(id))]) {
        assert.equal(inferenceRoute('/v1beta/models/' + segment + ':generateContent'), null)
        assert.equal(inferenceRoute('/v1beta/models/' + segment + ':streamGenerateContent?alt=sse'), null)
      }
    }
  }
})

test('the catalog rejects unlisted names, suffixes, URL syntax and escapes on special names', () => {
  for (const name of names) {
    for (const extra of ['@count', '@gemini-count@other', '@gemini-official', '%40gemini-count', '/x', '\\x', ':x', '?x', '#x', '%20', ' ', '\n']) {
      assert.doesNotMatch(name + extra, catalogModelId)
    }
    assert.doesNotMatch(encodeURIComponent(name), catalogModelId)
  }
  for (const name of [
    '[未知]gemini-3.1-pro', '[官逆]gpt-5', '[官逆]gemini-3.1-pro-preview-video',
    '[aistudio]gemini-4-carbon', '[enterprise]gemini-3.8-flash', '[Vertex  AI Express]gemini-4-argon',
    'gemini-3.8-flash-抗截断-s2', 'gemini-3.8-flash-抗截斷', 'gemini-3.8-flash-抗截断\u200b',
  ]) {
    assert.doesNotMatch(name, catalogModelId)
    assert.doesNotMatch(name + '@gemini-count', catalogModelId)
  }
})

test('ordinary route suffixes and native Gemini paths keep their existing behavior', () => {
  assert.match('minimax-m3.1-flash@cn-low', catalogModelId)
  const id = 'gemini-3.1-pro@count'
  assert.match(id, catalogModelId)
  assert.match(id, geminiModelId)
  assert.deepEqual(inferenceRoute('/v1beta/models/gemini-3.1-pro%40count:streamGenerateContent?alt=sse'),
    { path: '/v1beta/models/' + id + ':streamGenerateContent', query: '?alt=sse' })
})
