import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeImageBatch, requestedImageCount } from '../src/image-batch-input.mjs'

test('excluded counts never expand the requested batch, in either order', () => {
  for (const text of [
    '不要生成3张图片，只生成1张图片',
    '请生成一张图，不要再生成两张图',
    '只生成一张图，别再帮我生成3张图片',
    '别生成图片5张，给我一张',
    'Do not generate three images. Create one image.',
    "Draw one picture, don't make two images.",
    'Generate one image instead of creating three images.',
  ]) {
    assert.equal(normalizeImageBatch({ prompt: 'blue' }, text).requestedCount, 1, text)
  }
})

test('a clear replacement supersedes an earlier count without losing independent additions', () => {
  const items = Array.from({ length: 5 }, (_, index) => ({ prompt: String(index) }))
  for (const text of [
    '生成五张图，改为生成两张图',
    '生成5张图片，改成2张',
    '生成五张图，不对，生成两张图',
    '不要生成五张图片，只要两张',
    'Generate 5 pictures. Actually, make two pictures.',
    'Generate five images, make two images instead.',
    'Generate five images. Make it two instead.',
    'Do not generate five images; generate only two images.',
    '生成一张图和生成一张图，不要生成三张图',
  ]) {
    assert.deepEqual(normalizeImageBatch({ items, requestedCount: 5 }, text).items, items.slice(0, 2), text)
  }
  assert.equal(requestedImageCount('生成两张图片，改为生成一张图，再生成两张图'), 3)
  assert.equal(requestedImageCount('生成一张图，背景改为蓝色，再生成两张图'), 3)
  assert.equal(requestedImageCount('生成3张图片，人物背景改成一张照片'), 3)
})

test('a negated count alone does not fall back to model-supplied output counts', () => {
  for (const text of ['请不要生成三张图', 'Do not generate two images']) {
    assert.throws(() => normalizeImageBatch({ items: [{ prompt: 'a' }, { prompt: 'b' }] }, text))
  }
})
