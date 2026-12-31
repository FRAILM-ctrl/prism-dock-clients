import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImageReceipts } from '../src/image-receipts.mjs'
import { imageStores } from './fixtures/image-stores.mjs'
import { runImageOperation, recoverImageRecord } from '../src/image-workflow.mjs'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const model = { publicId: 'gpt-image-2', name: 'Image 2', kind: 'image',
  adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['auto', 'high'] } }
const source = index => ({ kind: 'attachment', messageId: 'user-' + index, imageIndex: 1,
  attachmentId: String(index).padStart(64, '0'), mediaType: 'image/png', bytes: png.length, width: 2, height: 3, data: png })
const value = { sessionId: 's', callId: 'call', prompt: 'Use the references in order' }
const human = { id: 'user', seq: 1, content: '生成图片' }
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-image-multi-'))
  const stores = await imageStores(directory)
  const { receipts } = stores
  const calls = [], uploads = [], views = []
  const deps = { ...stores, accountId: 'account', content: { defaults: { image: model.publicId }, models: [model] },
    preferences: {}, assertCurrent() {},
    confirm: async () => ({ response: 0, checkboxChecked: false }),
    upload: async (record, data, receiptOnly) => {
      uploads.push({ record: structuredClone(record), data, receiptOnly })
      return { assetId: 'uploaded-' + uploads.length }
    },
    request: async (path, options) => {
      calls.push({ path, body: JSON.parse(options.body) })
      if (path.endsWith('/quotes')) return Response.json({ quote: { id: 'quote', maximumCny: '0.20', parameters: JSON.parse(options.body).parameters } })
      return Response.json({ task: { id: 'task', state: 'succeeded', assets: [] } })
    },
    observe: async result => result, publish: projection => views.push(projection),
  }
  return { deps, receipts, calls, uploads, views }
}

test('ten references and a separate mask reach quote and submission in stable order with one output', async () => {
  const { deps, receipts, calls, uploads } = await fixture()
  await runImageOperation({ ...value, operation: 'edit', references: Array.from({ length: 10 }, (_, i) => source(i + 1)), mask: source(11) }, { ...human, content: '编辑这张图片' }, deps)
  assert.equal(uploads.length, 11)
  const parameters = calls[0].body.parameters
  assert.deepEqual(parameters.assetIds, Array.from({ length: 10 }, (_, i) => 'uploaded-' + (i + 1)))
  assert.equal(parameters.maskAssetId, 'uploaded-11')
  assert.equal(parameters.n, 1)
  assert.deepEqual(calls[1].body.parameters, parameters)
  const record = [...receipts.records.values()][0].record
  assert.equal(record.references.length, 10)
  assert.equal(record.mask.messageId, 'user-11')
  const durable = await readFile(join(receipts.directory, [...receipts.records.values()][0].file), 'utf8')
  assert.equal(durable.includes('"data":'), false)
  assert.equal(new Set(uploads.map(upload => upload.record.uploadKey)).size, 11)
})

test('reference generation can mix conversation-owned assets and attachments with explicit purposes', async () => {
  const { deps, receipts, calls } = await fixture()
  receipts.remember(join(receipts.directory, 'b'.repeat(64) + '.json'), {
    operationId: 'prior', accountId: 'account', sessionId: 's', assetIds: ['generated'],
  })
  await runImageOperation({ ...value, references: [{ kind: 'asset', assetId: 'generated', purpose: '主体' },
    { ...source(2), purpose: '服装' }] }, human, deps)
  assert.deepEqual(calls[0].body.parameters.assetIds, ['generated', 'uploaded-1'])
  assert.match(calls[0].body.parameters.prompt, /1.*主体/)
  assert.match(calls[0].body.parameters.prompt, /2.*服装/)
})

test('invalid reference counts, unowned assets and mask dimensions reject before uploading or quoting', async () => {
  for (const input of [
    { references: Array.from({ length: 11 }, (_, i) => source(i + 1)) },
    { operation: 'edit', references: [] },
    { references: [{ kind: 'asset', assetId: 'foreign' }, source(1)] },
    { mask: source(2) },
    { references: [source(1)], mask: { ...source(2), width: 9 } },
    { references: [source(1)], assetId: 'ambiguous' },
  ]) {
    const { deps, calls, uploads } = await fixture()
    await assert.rejects(runImageOperation({ ...value, ...input }, human, deps))
    assert.equal(calls.length, 0)
    assert.equal(uploads.length, 0)
  }
})

test('per-call model, aspect ratio and resolution are quoted unchanged while output count stays one', async () => {
  const { deps, calls } = await fixture()
  deps.content.models.push({ ...model, publicId: 'gpt-image-2.5-flare', name: 'Flare' })
  await runImageOperation({ ...value, model: 'gpt-image-2.5-flare', size: '3:4', resolution: '2k', quality: 'high' }, human, deps)
  assert.equal(calls[0].body.variantId, 'gpt-image-2.5-flare')
  assert.deepEqual(calls[0].body.parameters, { prompt: value.prompt, size: '3:4', resolution: '2k', quality: 'high', n: 1 })
  for (const parameters of [{ model: 'not-official' }, { resolution: '8k' }, { size: 'not-a-size' }, { n: 2 }]) {
    const other = await fixture()
    await assert.rejects(runImageOperation({ ...value, ...parameters }, human, other.deps))
    assert.equal(other.calls.length, 0)
  }
})

test('an uncertain second upload recovers only that receipt and never uploads remaining references or submits', async () => {
  const { deps, receipts, calls, views } = await fixture()
  const keys = []
  deps.upload = async (record, data, receiptOnly) => {
    keys.push(record.uploadKey)
    const persisted = [...receipts.records.values()][0].record
    assert.equal(persisted.uploads.length, 3)
    if (keys.length === 1) return { assetId: 'first' }
    assert.equal(receiptOnly, false)
    throw new Error('second upload response lost')
  }
  await assert.rejects(runImageOperation({ ...value, references: [source(1), source(2), source(3)] }, human, deps), /second upload response lost/)
  assert.equal(calls.length, 0)
  const restored = new ImageReceipts(receipts.directory, 'account'); await restored.load()
  const recovered = []
  await recoverImageRecord([...restored.records.values()][0].record, { ...deps, receipts: restored,
    upload: async (record, data, receiptOnly) => {
      recovered.push(record.uploadKey)
      assert.equal(receiptOnly, true)
      assert.equal(data, undefined)
      return { assetId: 'second' }
    },
  })
  assert.deepEqual(recovered, [keys[1]])
  assert.equal(calls.length, 0)
  assert.equal(views.at(-1).submission, 'not-submitted')
  assert.equal(views.at(-1).references.length, 3)
})
