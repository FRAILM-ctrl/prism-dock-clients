import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as source from '../src/image-source.mjs'

const attachment = (id, width = 2) => ({ attachmentId: id.repeat(64), mediaType: 'image/png', bytes: 3, width, height: 3 })
const user = (id, images) => ({ id, role: 'user', source: { kind: 'user' }, content: images.map(attachment => ({ type: 'image', attachment })) })
const messages = () => [user('older', [attachment('a'), attachment('b')]), user('latest', [attachment('c')])]

test('reference generation combines ordered historical attachments and generated assets', () => {
  assert.equal(typeof source.resolveImageSources, 'function')
  const history = messages()
  const selected = source.resolveImageSources({ operation: 'generate', references: [
    { messageId: 'older', imageIndex: 2, purpose: 'subject' },
    { assetId: 'generated', purpose: 'style' },
    { imageIndex: 1, purpose: 'composition' },
  ] }, history)
  assert.deepEqual(selected.references.map(({ kind, messageId, imageIndex, assetId, purpose }) => ({ kind, messageId, imageIndex, assetId, purpose })), [
    { kind: 'attachment', messageId: 'older', imageIndex: 2, assetId: undefined, purpose: 'subject' },
    { kind: 'asset', messageId: undefined, imageIndex: undefined, assetId: 'generated', purpose: 'style' },
    { kind: 'attachment', messageId: 'latest', imageIndex: 1, assetId: undefined, purpose: 'composition' },
  ])
  history[0].content[1].attachment.width = 99
  assert.equal(selected.references[0].ref.width, 2)
})

test('an edit accepts ten references and a separate single historical mask', () => {
  assert.equal(typeof source.resolveImageSources, 'function')
  const selected = source.resolveImageSources({ operation: 'edit',
    references: Array.from({ length: 10 }, (_, index) => ({ assetId: 'generated-' + index })),
    mask: { messageId: 'older', imageIndex: 1 },
  }, messages())
  assert.equal(selected.references.length, 10)
  assert.equal(selected.mask.messageId, 'older')
  assert.equal(selected.mask.ref.attachmentId, 'a'.repeat(64))
  assert.throws(() => source.resolveImageSources({ references: Array.from({ length: 11 }, () => ({ assetId: 'generated' })) }, []), /10/)
})

test('reference selectors reject ambiguous, foreign and model-provided locations', () => {
  assert.equal(typeof source.resolveImageSources, 'function')
  for (const args of [
    { references: [{ assetId: 'generated' }], assetId: 'other' },
    { references: [{ assetId: 'generated' }], imageIndex: 1 },
    { references: [{ assetId: 'generated', messageId: 'older' }] },
    { references: [{ assetId: 'generated', imageIndex: 1 }] },
    { references: [{ messageId: 'missing', imageIndex: 1 }] },
    { references: [{ messageId: 'older', imageIndex: 0 }] },
    { references: [{ messageId: 'older' }] },
    { references: [{ imageIndex: 1, url: 'https://other.test/a.png' }] },
    { references: [{ imageIndex: 1 }], mask: { path: 'C:/mask.png' } },
    { references: [{ imageIndex: 1 }], mask: [] },
  ]) assert.throws(() => source.resolveImageSources(args, messages()))
  assert.throws(() => source.resolveImageSources({ references: [{ messageId: 'fake', imageIndex: 1 }] },
    [{ ...user('fake', [attachment('a')]), source: { kind: 'subagent' } }]), /用户图片/)
})

test('plain generation stays reference-free while old edits still select the latest attachment', () => {
  assert.equal(typeof source.resolveImageSources, 'function')
  assert.deepEqual(source.resolveImageSources({}, messages()), { references: [] })
  const selected = source.resolveImageSources({ operation: 'edit' }, messages())
  assert.equal(selected.references[0].messageId, 'latest')
  assert.equal(selected.references[0].imageIndex, 1)
  assert.throws(() => source.resolveImageSources({ operation: 'edit', references: [] }, messages()), /参考/)
  assert.throws(() => source.resolveImageSources({ mask: { assetId: 'mask' } }, []), /参考/)
})

test('an omitted reference uses the sole current user attachment for explicit reference generation', () => {
  const history = messages()
  const human = history.at(-1)
  human.content.unshift({ type: 'text', text: 'Draw a new illustration based on the attached image' })
  const [selected] = source.resolveImageBatchSources([{ operation: 'generate', references: [] }], history, human)
  assert.equal(selected.references.length, 1)
  assert.equal(selected.references[0].messageId, 'latest')
  assert.equal(selected.references[0].ref.attachmentId, 'c'.repeat(64))
})

test('text-only requests do not infer a reference from attachments or the tool prompt', () => {
  const [older, latest] = messages()
  for (const text of ['生成一张参考图', '不要参考这张图，独立绘制一张新图', 'Draw a new image without using the attached picture']) {
    const human = { ...latest, content: [{ type: 'text', text }, ...latest.content] }
    const [selected] = source.resolveImageBatchSources([{ prompt: 'Draw based on the attached image' }], [older, human], human)
    assert.deepEqual(selected.references, [])
  }
})

test('reference requests with no current attachment, multiple attachments or several outputs need explicit selectors', () => {
  const [older, latest] = messages()
  const text = { type: 'text', text: '参照这张图的构图，绘制新图' }
  const item = { operation: 'generate' }
  for (const [items, blocks] of [[ [item], [] ], [ [item], older.content ], [ [item, item], latest.content ]]) {
    const human = { ...latest, content: [text, ...blocks] }
    assert.throws(() => source.resolveImageBatchSources(items, [older, human], human), /填写 references/)
  }
  const human = { ...latest, content: [text, ...latest.content] }
  const [selected] = source.resolveImageBatchSources([{ ...item, references: [{ messageId: 'older', imageIndex: 2 }] }], [older, human], human)
  assert.equal(selected.references[0].messageId, 'older')
  assert.equal(selected.references[0].imageIndex, 2)
})

test('chronological image-message indices select retained real user attachments and reject conflicts', () => {
  const history = [
    user('older', [attachment('a'), attachment('b')]),
    { ...user('subagent', [attachment('d')]), source: { kind: 'subagent' } },
    { id: 'text-only', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'edit the earlier image' }] },
    user('latest', [attachment('c')]),
  ]
  const selected = source.resolveImageSources({ operation: 'edit',
    references: [{ messageIndex: 1, imageIndex: 2 }],
    mask: { messageIndex: 2, imageIndex: 1 },
  }, history)
  assert.equal(selected.references[0].messageId, 'older')
  assert.equal(selected.references[0].ref.attachmentId, 'b'.repeat(64))
  assert.equal(selected.mask.messageId, 'latest')
  for (const selector of [
    { messageId: 'older', messageIndex: 1, imageIndex: 1 },
    { assetId: 'generated', messageIndex: 1 },
    { messageIndex: 0, imageIndex: 1 },
    { messageIndex: 3, imageIndex: 1 },
  ]) assert.throws(() => source.resolveImageSources({ references: [selector] }, history))
})
