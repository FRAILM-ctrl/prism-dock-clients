import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay, setImmediate as turn } from 'node:timers/promises'
import { imageStores } from './fixtures/image-stores.mjs'
import { requestedImageCount, normalizeImageBatch } from '../src/image-batch-input.mjs'
import { runImageOperation, recoverImageBatch, recoverImageRecords } from '../src/image-workflow.mjs'
import { imageBatchView } from '../src/image-batches.mjs'
import { observeImageTask } from '../src/image-observation.mjs'
import { IMAGE_EXECUTION_TIMEOUT_MS } from '../src/image-execution.mjs'

const model = { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['auto'] } }
const human = { id: 'human', seq: 1, content: '生成图片' }
const value = { sessionId: 'session', callId: 'call' }
const items = count => Array.from({ length: count }, (_, index) => ({ prompt: 'complete distinct image ' + index }))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function fixture(overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-batch-'))
  const stores = await imageStores(directory)
  const calls = [], published = []
  let quote = 0
  const deps = { ...stores, accountId: 'account', content: { defaults: { image: model.publicId }, models: [model] },
    preferences: {}, assertCurrent() {}, confirm: async () => { throw new Error('unexpected confirmation') },
    publish: view => published.push(view),
    request: async (path, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : undefined
      calls.push({ path, method: options.method ?? 'GET', body, headers: options.headers, signal: options.signal })
      if (path === '/api/desktop/quotes') return Response.json({ quote: { id: 'quote-' + (++quote), maximumCny: '0.20', parameters: body.parameters } })
      if (path === '/api/desktop/tasks') return Response.json({ task: { id: 'task-' + options.headers['idempotency-key'], state: 'succeeded', assets: [{ id: 'asset-' + options.headers['idempotency-key'] }] } })
      if (path.includes('/content')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      throw Object.assign(new Error('original operation not found yet'), { status: 404 })
    },
    upload: async () => { throw new Error('unexpected upload') },
    observe: (wire, record, signal, publish) => observeImageTask(wire, record, { ...deps, signal, publish,
      assertCurrent() { deps.assertCurrent(); signal.throwIfAborted() },
      request: (path, options = {}) => deps.request(path, { ...options, signal }),
      preview: () => 'http://127.0.0.1/assets/' + 'a'.repeat(48),
    }), ...overrides,
  }
  return { directory, deps, calls, published, ...stores }
}
async function seedUsage(deps, count) {
  for (let index = 0; index < count; index++) deps.receipts.remember(join(deps.receipts.directory, index.toString(16).padStart(64, '0') + '.json'), {
    operationId: 'seed-' + index, accountId: 'account', sessionId: 'other-session', createdAt: new Date().toISOString(), state: 'succeeded', assetIds: ['seed-asset-' + index],
  })
  await deps.ledger.load()
}

test('explicit human output counts take precedence and subject/reference counts remain separate', () => {
  for (const [text, count] of [
    ['生成5张图片', 5], ['请画十二张图', 12], ['生成图片5张', 5], ['给我两张', 2],
    ['Generate five different images', 5], ['Create twenty separate illustrations', 20], ['Generate images', 2],
    ['请生成多张图片', 2], ['生成一张图和生成两张图', 3],
    ['用三张参考图生成五张图片', 5], ['给我三张参考图，生成一张图', 1],
    ['画三张脸，放在一张图片里', undefined], ['Draw two faces in one image', undefined],
    ['Use three reference images to generate one image', 1], ['生成一张包含五只猫的图片', 1],
  ]) assert.equal(requestedImageCount(text), count, text)
  assert.equal(requestedImageCount([{ type: 'text', text: 'Generate 3 images' }, { type: 'image' }]), 3)
  assert.equal(normalizeImageBatch({ items: items(5), requestedCount: 2 }, '生成5张图片').items.length, 5)
  assert.equal(normalizeImageBatch({ prompt: 'three faces' }, '画三张脸，放在一张图片里').items.length, 1)
  assert.throws(() => normalizeImageBatch({ prompt: 'five images' }, '生成5张图片'), /items/)
  assert.throws(() => normalizeImageBatch({ items: items(2), requestedCount: 5 }), /不能少生成/)
  assert.throws(() => normalizeImageBatch({ items: items(2), prompt: 'inherited' }), /混用/)
  assert.throws(() => normalizeImageBatch({ items: [{ prompt: 'valid' }, {}] }), /完整提示词/)
  assert.throws(() => normalizeImageBatch({ prompt: 'valid', n: 2 }), /仅支持/)
})

test('ten images post concurrently with distinct quotes, operations and idempotency keys and one aggregate result', async () => {
  const prepared = await fixture(), base = prepared.deps.request, gate = deferred()
  let active = 0, maximum = 0
  prepared.deps.request = async (path, options) => {
    if (path !== '/api/desktop/tasks') return base(path, options)
    active++; maximum = Math.max(maximum, active)
    const pending = base(path, options)
    if (active === 10) gate.resolve()
    await gate.promise; active--
    return pending
  }
  const result = await runImageOperation({ ...value, items: items(10) }, { ...human, content: '生成10张图片' }, prepared.deps)
  const posts = prepared.calls.filter(call => call.path === '/api/desktop/tasks')
  assert.equal(maximum, 10); assert.equal(posts.length, 10)
  assert.equal(new Set(posts.map(call => call.headers['idempotency-key'])).size, 10)
  assert.equal(new Set(posts.map(call => call.body.quoteId)).size, 10)
  assert.deepEqual(posts.map(call => call.headers['idempotency-key']).sort(), result.children.map(child => child.operationId).sort())
  assert.ok(posts.every(call => call.body.parameters.n === 1))
  assert.equal(result.state, 'succeeded'); assert.equal(result.images.length, 10); assert.equal(result.children.length, 10)
  assert.equal(result.succeededCount, 10)
  assert.ok(prepared.published.every(view => view.operationId === result.batchId && Array.isArray(view.children)))
  assert.equal((await prepared.ledger.snapshot()).used, 10)
})

test('retained child assets are deduplicated while only succeeded children count as succeeded', () => {
  const result = imageBatchView(
    { operationId: 'batch', sessionId: 'session', callId: 'call', createdAt: new Date().toISOString(), requestedCount: 3,
      childIds: ['one', 'two', 'three'], phase: 'complete' },
    [
      { operationId: 'one', state: 'succeeded', images: [{ assetId: 'shared' }] },
      { operationId: 'two', state: 'failed', images: [{ assetId: 'shared' }, { assetId: 'failed-output' }] },
      { operationId: 'three', state: 'unknown', images: [{ assetId: 'unknown-output' }] },
    ],
  )
  assert.deepEqual(result.images, [{ assetId: 'shared' }, { assetId: 'failed-output' }, { assetId: 'unknown-output' }])
  assert.equal(result.succeededCount, 1)
  assert.equal(result.state, 'partial')
})

test('requests over ten retain the first ten and preserve the notice across the native hop and recovery', async () => {
  const prepared = await fixture()
  const normalized = normalizeImageBatch({ items: items(11), requestedCount: 2 })
  assert.equal(normalized.items.length, 2); assert.ok(normalized.notice)
  const result = await runImageOperation({ ...value, items: normalized.items, requestedCount: normalized.requestedCount, batchTruncated: true }, human, prepared.deps)
  assert.equal(result.count, 2); assert.equal(result.notice, '单次生成最多10张图片')
  const next = await fixture()
  const ten = await runImageOperation({ ...value, items: items(13) }, { ...human, content: '生成13张图片' }, next.deps)
  assert.equal(ten.count, 10); assert.equal(ten.requestedCount, 13); assert.ok(ten.notice)
  assert.equal(next.calls.filter(call => call.path === '/api/desktop/tasks').length, 10)
})

test('99 plus five waits for whole-batch approval before any task is submitted', async () => {
  const prepared = await fixture(), entered = deferred(), decision = deferred()
  await seedUsage(prepared.deps, 99)
  prepared.deps.confirm = async input => { assert.equal(input.count, 5); entered.resolve(); return decision.promise }
  const running = runImageOperation({ ...value, items: items(5) }, human, prepared.deps)
  await entered.promise
  assert.equal(prepared.calls.filter(call => call.path === '/api/desktop/tasks').length, 0)
  decision.resolve({ response: 0 })
  const result = await running
  assert.equal(result.images.length, 5)
  assert.equal((await prepared.ledger.snapshot()).used, 104)
  assert.equal((await prepared.ledger.snapshot()).allowance, 200)
})

test('a declined crossing batch submits no tasks and its same-human retry cannot dispatch', async () => {
  const prepared = await fixture()
  await seedUsage(prepared.deps, 99)
  let approvals = 0
  prepared.deps.confirm = async () => { approvals++; return { response: 1 } }
  await assert.rejects(runImageOperation({ ...value, items: items(5) }, human, prepared.deps), { code: 'IMAGE_APPROVAL_DECLINED' })
  const result = await runImageOperation({ ...value, callId: 'changed', prompt: 'attempt again' }, human, prepared.deps)
  assert.equal(result.state, 'cancelled')
  assert.equal(approvals, 1)
  assert.equal(prepared.calls.filter(call => call.path === '/api/desktop/tasks').length, 0)
  assert.equal((await prepared.ledger.snapshot()).used, 99)
})

test('partial success keeps downloadable assets, releases only proven failures and retains unknown reservations', async () => {
  const prepared = await fixture(), base = prepared.deps.request
  prepared.deps.request = async (path, options = {}) => {
    const response = await base(path, options)
    if (path !== '/api/desktop/tasks') return response
    const body = JSON.parse(options.body), index = Number(body.parameters.prompt.split(' ').at(-1))
    if (index === 1) throw new Error('task response lost')
    if (index === 2) return Response.json({ task: { id: 'failed-original', state: 'failed', assets: [] } })
    return response
  }
  const result = await runImageOperation({ ...value, items: items(3) }, human, prepared.deps)
  assert.equal(result.state, 'partial'); assert.equal(result.images.length, 1); assert.equal(result.recoverable, true)
  assert.deepEqual(result.children.map(child => child.state), ['succeeded', 'unknown', 'failed'])
  assert.equal((await prepared.ledger.snapshot()).used, 2)
  assert.equal(result.images[0].assetId.startsWith('asset-'), true)
})

test('malformed success assets remain reserved across restart and recover only the original operation', async () => {
  for (const attributes of [{}, { assets: null }, { assets: {} }, { assets: [{}] }, { assets: [{ id: '' }] }, { assets: [{ id: 'known-asset' }, {}] }]) {
    const prepared = await fixture(), base = prepared.deps.request
    let queryAssets
    prepared.deps.request = async (path, options = {}) => {
      if (path.includes('/by-operation/')) {
        prepared.calls.push({ path, method: options.method ?? 'GET' })
        return Response.json({ task: { id: 'original-task', state: 'succeeded', ...(queryAssets === undefined ? {} : { assets: queryAssets }) } })
      }
      const response = await base(path, options)
      return path === '/api/desktop/tasks' ? Response.json({ task: { id: 'original-task', state: 'succeeded', ...attributes } }) : response
    }
    const first = await runImageOperation({ ...value, prompt: 'image' }, human, prepared.deps)
    const id = first.children[0].operationId
    assert.equal(first.children[0].state, 'unknown')
    assert.equal(first.state, first.images.length ? 'partial' : 'unknown')
    assert.equal(first.recoverable, true)
    assert.equal((await prepared.ledger.snapshot()).entries[id].status, 'reserved')
    assert.equal((await prepared.ledger.snapshot()).used, 1)
    Object.assign(prepared.deps, await imageStores(prepared.directory))
    const restored = prepared.deps.receipts.records.get(id).record
    assert.equal(restored.state, 'unknown'); assert.equal(restored.phase, 'task-pending'); assert.equal(restored.assetsVerified, false)
    assert.equal((await prepared.deps.ledger.snapshot()).used, 1)
    assert.equal((await prepared.deps.ledger.snapshot()).entries[id].status, 'reserved')
    const before = prepared.calls.length
    const unknown = await runImageOperation({ ...value, prompt: 'changed arguments must not submit' }, human, prepared.deps)
    assert.equal(unknown.children[0].state, 'unknown')
    assert.deepEqual(unknown.images.map(image => image.assetId), first.images.map(image => image.assetId))
    assert.equal((await prepared.deps.ledger.snapshot()).used, 1)
    queryAssets = [{ id: first.images[0]?.assetId ?? 'recovered-asset' }]
    const recovered = await runImageOperation({ ...value, prompt: 'ignored retry' }, human, prepared.deps)
    assert.equal(recovered.state, 'succeeded'); assert.equal(recovered.images.length, 1)
    assert.equal(prepared.deps.receipts.records.get(id).record.assetsVerified, true)
    assert.equal((await prepared.deps.ledger.snapshot()).used, 1)
    assert.ok(prepared.calls.slice(before).every(call => call.method === 'GET'))
    assert.equal(prepared.calls.slice(before).filter(call => call.path.includes('/by-operation/')).length, 2)
    assert.equal(prepared.calls.filter(call => call.path === '/api/desktop/tasks').length, 1)
  }
})

test('an explicitly verified empty success releases its reservation and remains released after restart', async () => {
  const prepared = await fixture(), base = prepared.deps.request
  prepared.deps.request = async (path, options) => {
    const response = await base(path, options)
    return path === '/api/desktop/tasks' ? Response.json({ task: { id: 'empty-task', state: 'succeeded', assets: [] } }) : response
  }
  const result = await runImageOperation({ ...value, prompt: 'image' }, human, prepared.deps)
  const id = result.children[0].operationId
  assert.equal(result.state, 'succeeded'); assert.deepEqual(result.images, [])
  assert.equal(prepared.receipts.records.get(id).record.assetsVerified, true)
  assert.equal((await prepared.ledger.snapshot()).used, 0)
  const restored = await imageStores(prepared.directory)
  assert.equal((await restored.ledger.snapshot()).used, 0)
  assert.equal((await restored.ledger.snapshot()).entries[id].status, 'released')
})

test('an unverified legacy empty success is reserved on restart and queried by startup and same-human recovery', async () => {
  const prepared = await fixture()
  const record = { accountId: 'account', sessionId: value.sessionId, operationId: 'legacy-empty', createdAt: new Date().toISOString(),
    phase: 'task-settled', state: 'succeeded', taskId: 'legacy-empty-task', assetIds: [] }
  await prepared.receipts.create(join(prepared.receipts.directory, prepared.batches.key(value.sessionId, human.id) + '.json'), record)
  await prepared.ledger.load()
  await prepared.ledger.settle(record.operationId, { released: true })
  Object.assign(prepared.deps, await imageStores(prepared.directory))
  assert.equal((await prepared.deps.ledger.snapshot()).used, 1)
  assert.equal((await prepared.deps.ledger.snapshot()).entries[record.operationId].status, 'reserved')
  let verified = false
  prepared.deps.request = async (path, options = {}) => {
    prepared.calls.push({ path, method: options.method ?? 'GET' })
    assert.equal(path, '/api/desktop/tasks/by-operation/legacy-empty')
    return Response.json({ task: { id: record.taskId, state: 'succeeded', ...(verified ? { assets: [] } : {}) } })
  }
  const startup = await recoverImageRecords([...prepared.deps.receipts.records.values()].map(entry => entry.record), prepared.deps)
  assert.equal(startup.length, 1); assert.equal(startup[0].status, 'fulfilled'); assert.equal(startup[0].value.state, 'unknown')
  assert.equal((await prepared.deps.ledger.snapshot()).used, 1)
  verified = true
  const recovered = await runImageOperation({ ...value, prompt: 'must not dispatch a replacement' }, human, prepared.deps)
  assert.equal(recovered.state, 'succeeded'); assert.deepEqual(recovered.images, [])
  assert.equal((await prepared.deps.ledger.snapshot()).used, 0)
  assert.equal(prepared.calls.length, 2); assert.ok(prepared.calls.every(call => call.method === 'GET'))
})

test('preview failures leave the original generated asset available in the aggregate', async () => {
  const prepared = await fixture(), base = prepared.deps.request
  prepared.deps.request = (path, options) => path.includes('/content') ? Promise.reject(new Error('preview unavailable')) : base(path, options)
  const result = await runImageOperation({ ...value, prompt: 'image' }, human, prepared.deps)
  assert.equal(result.state, 'succeeded'); assert.equal(result.images.length, 1)
  assert.equal(result.images[0].previewUnavailable, true); assert.ok(result.images[0].assetId)
})

test('reloaded batches recover original children with GET only and deduplicate overlapping root reads', async () => {
  const prepared = await fixture(), base = prepared.deps.request
  prepared.deps.request = async (path, options) => {
    const response = await base(path, options)
    if (path === '/api/desktop/tasks') throw new Error('lost task response')
    return response
  }
  const initial = await runImageOperation({ ...value, items: items(2) }, human, prepared.deps)
  const restored = await imageStores(prepared.directory)
  const root = restored.batches.records.get(initial.batchId).record
  const gate = deferred(), entered = deferred(), queries = []
  const recovery = { ...prepared.deps, ...restored, request: async (path, options = {}) => {
    queries.push({ path, method: options.method ?? 'GET' })
    if (path.includes('/content')) return new Response(new Uint8Array([1]))
    entered.resolve(); await gate.promise
    return Response.json({ task: { id: 'task-' + path.split('/').at(-1), state: 'succeeded', assets: [{ id: 'recovered-' + path.split('/').at(-1) }] } })
  } }
  recovery.observe = (wire, record, signal, publish) => observeImageTask(wire, record, { ...recovery, signal, publish,
    assertCurrent() { signal.throwIfAborted() }, preview: () => 'http://127.0.0.1/assets/' + 'b'.repeat(48),
  })
  const first = recoverImageBatch(root, recovery)
  await entered.promise
  const duplicate = recoverImageBatch(root, recovery)
  const startup = recoverImageRecords([...restored.receipts.records.values()].map(entry => entry.record), recovery)
  gate.resolve()
  const [result, duplicateResult] = await Promise.all([first, duplicate, startup])
  assert.equal(result.state, 'succeeded'); assert.equal(duplicateResult.images.length, 2)
  assert.equal(queries.filter(call => call.path.includes('/by-operation/')).length, 2)
  assert.ok(queries.every(call => call.method === 'GET'))
  const before = prepared.calls.length
  await runImageOperation({ ...value, callId: 'changed', prompt: 'different model text' }, human, recovery)
  assert.equal(prepared.calls.length, before)
})

test('corrupt root filenames and mismatched child ownership stay unknown without replacement submissions', async () => {
  for (const corruption of ['filename', 'human', 'childIndex', 'missing']) {
    const prepared = await fixture(), base = prepared.deps.request
    prepared.deps.request = async (path, options) => {
      const response = await base(path, options)
      if (path === '/api/desktop/tasks') throw new Error('unknown')
      return response
    }
    const initial = await runImageOperation({ ...value, items: items(2) }, human, prepared.deps)
    const entry = prepared.batches.records.get(initial.batchId), root = entry.record
    if (corruption === 'filename') entry.file = 'f'.repeat(64) + '.json'
    else if (corruption === 'missing') prepared.receipts.records.delete(root.childIds[0])
    else await prepared.receipts.settle(root.childIds[0], corruption === 'human' ? { userMessageId: 'another-human' } : { childIndex: 8 })
    const posts = prepared.calls.filter(call => call.path === '/api/desktop/tasks').length
    const result = await recoverImageBatch(root, prepared.deps)
    assert.equal(result.state, 'unknown', corruption); assert.equal(result.recoverable, true)
    assert.equal(prepared.calls.filter(call => call.path === '/api/desktop/tasks').length, posts)
  }
})

test('cancellation stops unsent children while preserving a submitted unknown reservation', async () => {
  const controller = new AbortController(), prepared = await fixture({ signal: controller.signal })
  const originalSettle = prepared.receipts.settle.bind(prepared.receipts), gate = deferred(), submitted = deferred()
  prepared.receipts.settle = async (id, update) => {
    const record = prepared.receipts.records.get(id)?.record
    if (update.phase === 'task-pending' && record.childIndex === 1) await gate.promise
    return originalSettle(id, update)
  }
  const base = prepared.deps.request
  prepared.deps.request = async (path, options) => {
    if (path !== '/api/desktop/tasks') return base(path, options)
    const pending = base(path, options)
    submitted.resolve(); controller.abort(new Error('user cancelled')); gate.resolve()
    await new Promise(() => {})
    return pending
  }
  const result = await runImageOperation({ ...value, items: items(2) }, human, prepared.deps)
  assert.equal(prepared.calls.filter(call => call.path === '/api/desktop/tasks').length, 1)
  assert.equal(result.children[0].state, 'unknown')
  assert.equal(result.children[1].submission, 'not-submitted')
  assert.equal((await prepared.ledger.snapshot()).used, 1)
})

test('the shared deadline stops quote work before any generation POST and preserves a queryable batch', async () => {
  assert.equal(IMAGE_EXECUTION_TIMEOUT_MS, 25 * 60 * 1000)
  const prepared = await fixture({ deadlineAt: Date.now() + 30 }), base = prepared.deps.request
  prepared.deps.request = async (path, options) => {
    if (path === '/api/desktop/quotes') await delay(70)
    return base(path, options)
  }
  await assert.rejects(runImageOperation({ ...value, items: items(2) }, human, prepared.deps), { code: 'IMAGE_DEADLINE' })
  assert.equal(prepared.calls.filter(call => call.path === '/api/desktop/tasks').length, 0)
  assert.ok([...prepared.receipts.records.values()].every(entry => entry.record.phase === 'not-submitted'))
  assert.equal([...prepared.batches.records.values()][0].record.phase, 'complete')
  await turn()
  assert.equal((await prepared.ledger.snapshot()).used, 0)
})

test('known task identity is checked and durable successes cannot be downgraded by a later failure', async () => {
  const prepared = await fixture()
  const first = await runImageOperation({ ...value, prompt: 'image' }, human, prepared.deps)
  const id = first.children[0].operationId, record = prepared.receipts.records.get(id).record
  const signal = new AbortController().signal
  await assert.rejects(observeImageTask({ task: { id: 'different-task', state: 'succeeded', assets: [{ id: 'untrusted' }] } }, record, { ...prepared.deps, signal }), /编号不匹配/)
  await prepared.receipts.settle(id, { state: 'failed', assetIds: [] })
  const latest = prepared.receipts.records.get(id).record
  assert.equal(latest.state, 'succeeded'); assert.deepEqual(latest.assetIds, first.images.map(image => image.assetId))
  assert.equal((await prepared.ledger.snapshot()).used, 1)
})
