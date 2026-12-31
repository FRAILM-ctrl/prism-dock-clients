import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { imageReadQueue, previewReads } from '../src/image-history.mjs'
import { recoverImageRecords, recoverImageBatch } from '../src/image-workflow.mjs'
import { responseFailure } from '../src/network-errors.mjs'
import { createBroker } from '../src/broker.mjs'

function sample() {
  const roots = new Map(), records = new Map()
  const calls = []
  for (let i = 0; i < 328; i++) {
    const batchId = 'batch-' + Math.floor(i / 4), operationId = 'op-' + i
    const identity = { sessionId: 's', accountId: 'a' }
    if (!roots.has(batchId)) roots.set(batchId, { record: { ...identity, operationId: batchId, humanId: batchId, childIds: [], phase: 'complete' } })
    roots.get(batchId).record.childIds.push(operationId)
    records.set(operationId, { record: { ...identity, operationId, batchId, userMessageId: batchId, childIndex: i % 4,
      phase: 'task-settled', state: i < 281 ? 'succeeded' : 'failed', assetIds: i < 281 ? ['img-' + i] : [] } })
  }
  const run = (_id, fn) => fn()
  const deps = {
    accountId: 'a', batches: { records: roots, run, key: (_id, key) => key, validate() {} },
    receipts: { records, run }, assertCurrent() {}, publish() {},
    historyPreview: assetId => ({ assetId, url: 'local-' + assetId }),
    request: async (path, options) => {
      calls.push([path, options.method ?? 'GET'])
      return Response.json({ task: { state: 'succeeded' } })
    },
    observe: async (wire, record) => ({ ...record, state: wire.task.state, images: [] }),
  }
  return { roots, records, calls, deps }
}

test('328 historical operations and 281 images start offline, card reads stay local, one unknown triggers one GET', async () => {
  const { roots, records, calls, deps } = sample()
  const all = [...records.values()].map(v => v.record)
  assert.deepEqual(await recoverImageRecords(all, deps), [])
  let count = 0
  for (const { record } of roots.values()) {
    const batch = await recoverImageBatch(record, deps)
    count += batch.images.length
    assert.ok(batch.images.every(image => image.url === 'local-' + image.assetId))
  }
  assert.equal(count, 281)
  assert.deepEqual(calls, [])
  Object.assign(all[2], { phase: 'task-pending', state: 'unknown', assetIds: [] })
  const [item] = await recoverImageRecords(all, deps)
  assert.equal(item.value.succeededCount, 4)
  assert.deepEqual(calls, [['/api/desktop/tasks/by-operation/op-2', 'GET']])
})

test('background history uses 60 slots per minute, at most two simultaneous reads', async () => {
  let time = 0
  const signal = new AbortController().signal
  const queue = imageReadQueue(signal, { now: () => time, sleep: async ms => { await Promise.resolve(); time += ms } })
  const start = [], block = Promise.withResolvers()
  const jobs = Array.from({ length: 123 }, () => queue.read(async () => { start.push(time); await block.promise }))
  await setImmediate()
  assert.equal(start.length, 2)
  block.resolve()
  await Promise.all(jobs)
  for (let i = 60; i < start.length; i++) assert.ok(start[i] - start[i - 60] >= 60000)
})

test('Retry-After accepts seconds and dates, pauses all queued reads and bounds retries', async () => {
  const date = new Date(Date.now() + 90000).toUTCString()
  const failure = async header => responseFailure(Response.json({}, { status: 429, headers: { 'retry-after': header } }))
  assert.ok((await failure(date)).retryAfterMs > 80000)
  const error = await failure('9')
  assert.equal(error.retryAfterMs, 9000)
  const owner = new AbortController()
  let time = 0
  const queue = imageReadQueue(owner.signal, { now: () => time, sleep: async ms => { await Promise.resolve(); time += ms }, jitter: () => 0 })
  queue.pause(error)
  const starts = []
  await assert.rejects(queue.read(() => { starts.push(time); throw error }), { status: 429 })
  assert.deepEqual(starts, [9000, 18000, 27000])
  let tries = 0
  await assert.rejects(queue.read(() => { tries++; throw Object.assign(new Error(), { status: 404 }) }))
  assert.equal(tries, 1)
  owner.abort()
  await assert.rejects(queue.read(() => assert.fail('stale account')))
})

test('preview URLs are lazy, share authenticated reads, expire on eviction and cannot survive logout', async () => {
  const owner = new AbortController()
  const calls = []
  const readPreview = previewReads(async id => {
    calls.push(id)
    return { bytes: Buffer.from('abc'), mimeType: 'image/png' }
  }, owner.signal, 4)
  const broker = await createBroker('https://myarthub.test', {}, undefined, { readPreview })
  try {
    const url = broker.previewUrl('first')
    assert.equal(url, broker.previewUrl('first'))
    assert.deepEqual(calls, [])
    const get = async url => (await fetch(url, { signal: AbortSignal.timeout(3000) })).text()
    assert.deepEqual(await Promise.all([get(url), get(url)]), ['abc', 'abc'])
    assert.deepEqual(calls, ['first'])
    await get(broker.previewUrl('other'))
    await get(url)
    assert.deepEqual(calls, ['first', 'other', 'first'])
    owner.abort()
    assert.equal(await get(url), '')
    assert.equal(calls.length, 3)
  } finally { owner.abort(); await broker.close() }
})
