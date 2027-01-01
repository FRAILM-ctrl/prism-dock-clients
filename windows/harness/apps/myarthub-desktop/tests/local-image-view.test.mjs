import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ImageReceipts } from '../src/image-receipts.mjs'
import { ImageBatches, localImageView } from '../src/image-batches.mjs'

function setup() {
  const accountId = 'fixture', receipts = new ImageReceipts('', accountId), batches = new ImageBatches('', accountId)
  const identity = { accountId, sessionId: 'chat', createdAt: new Date(0).toISOString() }
  const root = { ...identity, version: 1, kind: 'image-batch', humanId: 'original', operationId: 'batch',
    phase: 'complete', requestedCount: 3, childIds: ['one', 'two', 'three'] }
  batches.remember(batches.filename(root.sessionId, root.humanId), root)
  for (const [childIndex, operationId] of root.childIds.entries()) {
    receipts.remember(operationId, { ...identity, operationId, childIndex, userMessageId: 'original',
      batchId: root.operationId, state: 'succeeded', taskId: 'task-' + operationId, assetIds: [operationId],
      parameters: { prompt: 'not-for-ui' }, error: 'not-for-ui' })
  }
  const calls = []
  const deps = { accountId, receipts, batches, historyPreview(assetId) {
    calls.push(assetId)
    if (assetId === 'two') throw new Error('not-for-ui')
    return { assetId, url: 'local-' + assetId }
  } }
  const read = (operationId = 'batch') => localImageView({ operationId, sessionId: root.sessionId }, deps)
  return { deps, calls, read, root }
}

test('a historical batch can be read from either original identity without starting work or mutating records', () => {
  const { deps, calls, read } = setup()
  const snapshot = structuredClone(deps.receipts.records)
  const result = read()
  assert.deepEqual(calls, ['one', 'two', 'three'])
  assert.equal(result.state, 'succeeded')
  assert.deepEqual(result.images[1], { assetId: 'two' })
  assert.deepEqual(read('three'), result)
  assert.deepEqual(localImageView({ taskId: 'task-two', sessionId: 'chat' }, deps), result)
  assert.doesNotMatch(JSON.stringify(result), /not-for-ui/)
  assert.deepEqual(deps.receipts.records, snapshot)
  assert.equal(deps.receipts.running.size + deps.batches.running.size, 0)
})

test('missing, replaced and mismatched child receipts never authorize an asset or discard valid siblings', () => {
  for (const patch of [null, { operationId: 'old' }, { batchId: 'unrelated' }, { userMessageId: 'different' },
    { sessionId: 'elsewhere' }, { accountId: 'another' }, { childIndex: 0 }]) {
    const { deps, calls, read } = setup()
    if (patch) Object.assign(deps.receipts.records.get('two').record, patch)
    else deps.receipts.records.delete('two')
    const result = read()
    assert.equal(result.state, 'partial')
    assert.equal(result.recoverable, true)
    assert.equal(result.succeededCount, 2)
    assert.deepEqual(calls, ['one', 'three'])
    assert.deepEqual(result.images.map(image => image.assetId), calls)
  }
})

test('a batch must belong to the current account and conversation and have a valid manifest', () => {
  const { deps, calls, read, root } = setup()
  assert.throws(() => localImageView({ sessionId: 'elsewhere', operationId: 'batch' }, deps))
  assert.throws(() => localImageView({ sessionId: 'chat', operationId: 'batch' }, { ...deps, accountId: 'different' }))
  root.childIds.push('one')
  assert.throws(() => read())
  assert.deepEqual(calls, [])
})
