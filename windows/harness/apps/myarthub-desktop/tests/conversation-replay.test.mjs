import { test } from 'node:test'
import { uploadSession } from './fixtures/upload-session.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImageReceipts } from '../src/image-receipts.mjs'
import { imageStores } from './fixtures/image-stores.mjs'
import { resolveImageBatchSources, readSelectedImage } from '../src/image-source.mjs'
import { runImageOperation } from '../src/image-workflow.mjs'
import { uploadImage } from '../src/image-upload.mjs'

const fixtureModule = await import('../scripts/image-wire-fixture.mjs').catch(() => ({}))
const proofModule = await import('../scripts/image-proof-assertions.mjs').catch(() => ({}))
const credential = 'mahd_' + 'f'.repeat(43)
const png = await readFile(new URL('./proof-image.png', import.meta.url))
const model = { publicId: 'fixture-image', name: 'Fixture Image', kind: 'image', adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['auto'] } }
const makeFixture = options => {
  assert.equal(typeof fixtureModule.createImageWireFixture, 'function', 'strict image fixture must be implemented')
  return fixtureModule.createImageWireFixture({ credential, png, variantId: model.publicId, ...options })
}
const desktop = (path, body, headers = {}) => new Request('http://fixture.invalid' + path, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json', ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const parameters = { prompt: 'Change the sky to green', size: '1024x1024', quality: 'auto', n: 1 }

test('strict wire rejects changed quote parameters, missing operation identity and foreign assets', async () => {
  const service = makeFixture()
  const quote = await (await service.handle(desktop('/api/desktop/quotes', { variantId: model.publicId, parameters }))).json()
  for (const [body, headers, code] of [
    [{ quoteId: quote.quote.id, parameters: { ...parameters, n: 2 } }, { 'idempotency-key': 'op-wrong' }, 'PARAMETERS_MISMATCH'],
    [{ quoteId: quote.quote.id, parameters }, {}, 'OPERATION_KEY_REQUIRED'],
  ]) {
    const rejected = await service.handle(desktop('/api/desktop/tasks', body, headers))
    assert.equal(rejected.status, 400)
    assert.equal((await rejected.json()).error.code, code)
  }
  const foreign = await service.handle(desktop('/api/desktop/quotes', { variantId: model.publicId, parameters: { ...parameters, assetIds: ['foreign-asset'] } }))
  assert.equal(foreign.status, 403)
  assert.equal((await foreign.json()).error.code, 'ASSET_NOT_OWNED')
  const accepted = await service.handle(desktop('/api/desktop/tasks', { quoteId: quote.quote.id, parameters }, { 'idempotency-key': 'op-stable' }))
  assert.equal(accepted.status, 200)
  const duplicate = await service.handle(desktop('/api/desktop/tasks', { quoteId: quote.quote.id, parameters: { ...parameters, prompt: 'different' } }, { 'idempotency-key': 'op-stable' }))
  assert.equal(duplicate.status, 409)
})

test('strict upload requires a private cookie exchange and exactly one multipart file', async () => {
  const service = makeFixture()
  const exchange = await service.handle(new Request('http://fixture.invalid/api/desktop/browser-entry?ticket=' + 't'.repeat(43), { headers: { origin: service.origin } }))
  const cookie = exchange.headers.get('set-cookie').split(';')[0]
  for (const [field, bearer, status] of [['image', false, 400], ['file', true, 401]]) {
    const data = new FormData(); data.append(field, new Blob([png], { type: 'image/png' }), 'source.png')
    const response = await service.handle(new Request(service.origin + '/api/assets', { method: 'POST', headers: { cookie, origin: service.origin, 'idempotency-key': 'upload-stable', ...(bearer ? { authorization: 'Bearer ' + credential } : {}) }, body: data }))
    assert.equal(response.status, status)
  }
  const data = new FormData(); data.append('file', new Blob([png], { type: 'image/png' }), 'source.png')
  const accepted = await service.handle(new Request(service.origin + '/api/assets', { method: 'POST', headers: { cookie, origin: service.origin, 'idempotency-key': 'upload-stable' }, body: data }))
  assert.equal(accepted.status, 200)
  assert.equal((await accepted.json()).asset.id, 'fixture-uploaded-1')
  const recovered = await service.handle(new Request(service.origin + '/api/asset-uploads/upload-stable', { headers: { cookie, origin: service.origin } }))
  assert.equal((await recovered.json()).asset.id, 'fixture-uploaded-1')
  const missingKey = await service.handle(new Request(service.origin + '/api/assets', { method: 'POST', headers: { cookie, origin: service.origin }, body: data }))
  assert.equal(missingKey.status, 400)
  assert.equal((await missingKey.json()).error.code, 'UPLOAD_KEY_REQUIRED')
  const changed = new FormData(); changed.append('file', new Blob([Buffer.from('changed bytes')], { type: 'image/png' }), 'source.png')
  const reused = await service.handle(new Request(service.origin + '/api/assets', { method: 'POST', headers: { cookie, origin: service.origin, 'idempotency-key': 'upload-stable' }, body: changed }))
  assert.equal(reused.status, 409)
  assert.equal((await reused.json()).error.code, 'UPLOAD_KEY_REUSED')
})

test('strict task recovery and asset content accept GET but reject side-effect HTTP methods', async () => {
  const service = makeFixture()
  const quote = await (await service.handle(desktop('/api/desktop/quotes', { variantId: model.publicId, parameters }))).json()
  const dispatched = await (await service.handle(desktop('/api/desktop/tasks', { quoteId: quote.quote.id, parameters }, { 'idempotency-key': 'method-operation' }))).json()
  for (const path of ['/api/desktop/tasks/by-operation/method-operation', '/api/desktop/tasks/' + dispatched.task.id, '/api/desktop/assets/fixture-asset-1/content']) {
    assert.equal((await service.handle(desktop(path))).status, 200)
    const response = await service.handle(desktop(path, {}))
    assert.equal(response.status, 405)
    assert.equal((await response.json()).error.code, 'GET_REQUIRED')
  }
})

async function replayHarness(options = {}) {
  const service = makeFixture(options)
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-conversation-replay-'))
  const stores = await imageStores(directory, 'fixture-account')
  const { receipts } = stores
  const trace = [], published = [], cleared = []
  const request = async (path, init = {}) => {
    const response = await service.handle(new Request(service.origin + path, { ...init, headers: { ...init.headers, authorization: 'Bearer ' + credential, 'content-type': 'application/json' } }))
    if (!response.ok) throw new Error((await response.json()).error.message)
    return response
  }
  const createSession = () => {
    let cookie
    return uploadSession({ setPermissionRequestHandler() {},
      fetch: async (url, init) => {
        const response = await service.handle(new Request(url, { ...init, headers: { ...init.headers, ...(cookie ? { cookie } : {}) } }))
        if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
        return response
      },
      clearStorageData: async () => cleared.push('storage'), clearAuthCache: async () => cleared.push('auth'), clearCache: async () => cleared.push('cache'),
    })
  }
  const deps = { ...stores, accountId: 'fixture-account', content: { defaults: { image: model.publicId }, models: [model] }, preferences: {},
    assertCurrent() {}, request, confirm: async () => ({ response: 0, checkboxChecked: false }), publish: result => published.push(result),
    upload: (record, data, receiptOnly) => uploadImage({ ...record, data }, { origin: service.origin, createSession, assertCurrent() {}, request }, receiptOnly),
    observe: async (wire, record) => {
      await deps.receipts.settle(record.operationId, { taskId: wire.task.id, assetIds: wire.task.assets.map(asset => asset.id), phase: 'succeeded', state: wire.task.state })
      return { operationId: record.operationId, sessionId: record.sessionId, callId: record.callId, operation: record.operation ?? 'generate', reference: record.reference, state: wire.task.state, images: wire.task.assets.map(asset => ({ assetId: asset.id })) }
    },
  }
  const execute = async (entry, messages) => {
    const args = structuredClone(entry.arguments)
    trace.push({ callId: entry.callId, arguments: args })
    const human = messages.findLast(message => message.role === 'user' && message.source?.kind === 'user')
    const [selected] = resolveImageBatchSources([args], messages, human)
    const read = reference => reference?.kind === 'attachment' ? readSelectedImage(reference, { readImage: async ref => ({ ref, data: png }) }) : reference
    const { assetId, imageIndex, ...input } = args
    const references = await Promise.all(selected.references.map(read))
    const mask = await read(selected.mask)
    return runImageOperation({ ...input, references, mask, sessionId: 'fixture-conversation', callId: entry.callId }, { id: human.id, seq: messages.length, content: human.content }, deps)
  }
  return { service, receipts, deps, trace, published, cleared, execute }
}

test('recorded conversation replays reference generation and preserves source identity', async () => {
  const recording = JSON.parse(await readFile(new URL('./fixtures/image-conversation.json', import.meta.url), 'utf8'))
  assert.equal(recording.attachmentId, 'sha256:cd18cd1e5cdf45d0082a81f5b100fdcf2b13178c0a08f77765303723d60969ed')
  const harness = await replayHarness()
  const messages = []
  const results = []
  for (const entry of recording.turns) {
    const message = structuredClone(entry.message)
    if (entry.attachment) message.content.push({ type: 'image', attachment: { attachmentId: recording.attachmentId, mediaType: 'image/png', bytes: png.length, width: 256, height: 256 } })
    messages.push(message)
    const entryWithAsset = structuredClone(entry)
    if (entryWithAsset.arguments.assetId === '$generated') entryWithAsset.arguments.assetId = results[0].images[0].assetId
    results.push(await harness.execute(entryWithAsset, messages))
  }
  assert.equal(results[0].operation, 'generate')
  assert.equal(results[0].reference, undefined)
  assert.deepEqual(results[1].reference, { kind: 'asset', assetId: 'fixture-asset-1' })
  assert.equal(results[2].reference.attachmentId, recording.attachmentId)
  assert.equal(results[2].reference.messageId, 'uploaded-user')
  assert.equal(results[2].reference.imageIndex, 1)
  assert.equal(results[2].reference.data, undefined)
  assert.equal(results[3].operation, 'generate')
  assert.equal(results[3].reference?.messageId, 'reference-user')
  assert.deepEqual(harness.trace, [
    { callId: 'generate-call', arguments: { prompt: 'A local test image' } },
    { callId: 'asset-edit-call', arguments: { operation: 'edit', assetId: 'fixture-asset-1', prompt: 'Change the sky to green' } },
    { callId: 'attachment-edit-call', arguments: { operation: 'edit', imageIndex: 1, prompt: 'Change the sky to green' } },
    { callId: 'reference-generate-call', arguments: { operation: 'generate', prompt: 'A new illustration inspired by the subject of the attached image' } },
  ])
  const restored = new ImageReceipts(harness.receipts.directory, 'fixture-account'); await restored.load()
  const records = [...restored.records.values()].map(entry => entry.record)
  const edit = records.find(record => record.callId === 'attachment-edit-call')
  assert.equal(edit.operation, 'edit')
  assert.deepEqual(edit.parameters.assetIds, ['fixture-uploaded-1'])
  assert.equal(edit.reference.attachmentId, recording.attachmentId)
  assert.equal(edit.reference.bytes, png.length)
  assert.match(edit.reference.sha256, /^[a-f0-9]{64}$/)
  assert.equal(edit.reference.attachmentId, 'sha256:' + edit.reference.sha256)
  assert.equal(edit.data, undefined)
  assert.deepEqual(records.find(record => record.callId === 'reference-generate-call').parameters.assetIds, ['fixture-uploaded-2'])
  assert.equal(harness.service.requests.filter(request => request.path === '/api/assets').length, 2)
  assert.deepEqual(harness.cleared, ['storage', 'auth', 'cache', 'storage', 'auth', 'cache'])
  const submissions = harness.service.requests.filter(request => request.path === '/api/desktop/tasks' && request.method === 'POST')
  assert.deepEqual(submissions.at(-1).body.parameters.assetIds, ['fixture-uploaded-2'])
  for (const dispatch of submissions) assert.equal(dispatch.body.parameters.n, 1)
})

for (const scenario of ['upload', 'edit-task']) test(`recorded ${scenario} response loss reloads receipts and queries without repeating side effects`, async () => {
  const harness = await replayHarness({ lostUpload: scenario === 'upload', lostEditResult: scenario === 'edit-task' })
  const message = { id: 'lost-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '编辑这张图片' }, { type: 'image', attachment: { attachmentId: 'sha256:cd18cd1e5cdf45d0082a81f5b100fdcf2b13178c0a08f77765303723d60969ed', mediaType: 'image/png', bytes: png.length, width: 256, height: 256 } }] }
  const entry = { callId: 'lost-call', arguments: { operation: 'edit', prompt: 'Change the sky to green' } }
  if (scenario === 'upload') await assert.rejects(harness.execute(entry, [message]), /上传|返回丢失/)
  else {
    const unknown = await harness.execute(entry, [message])
    assert.equal(unknown.state, 'unknown')
    assert.equal(unknown.recoverable, true)
  }
  const restored = new ImageReceipts(harness.receipts.directory, 'fixture-account'); await restored.load()
  harness.deps.receipts = restored
  const result = await harness.execute(entry, [message])
  assert.equal(result.operation, 'edit')
  assert.equal(result.reference.attachmentId, 'sha256:cd18cd1e5cdf45d0082a81f5b100fdcf2b13178c0a08f77765303723d60969ed')
  assert.equal(result.state, scenario === 'upload' ? 'uploaded' : 'succeeded')
  assert.equal(harness.service.requests.filter(request => request.path === '/api/assets').length, 1)
  assert.equal(harness.service.requests.filter(request => request.path === '/api/desktop/tasks' && request.method === 'POST').length, scenario === 'upload' ? 0 : 1)
  assert.equal(harness.service.requests.filter(request => request.path.startsWith(scenario === 'upload' ? '/api/asset-uploads/' : '/api/desktop/tasks/by-operation/')).length, 1)
})

test('proof classification distinguishes recovered upload receipts from dispatched successful edits', () => {
  assert.equal(typeof proofModule.classifyUploadedEdit, 'function')
  assert.deepEqual(proofModule.classifyUploadedEdit({ state: 'uploaded' }, { uploadQueries: 1, taskPosts: 0 }),
    { uploadedImageEdit: false, receiptRecoveredWithoutDispatch: true })
  assert.deepEqual(proofModule.classifyUploadedEdit({ state: 'succeeded' }, { uploadQueries: 0, taskPosts: 1 }),
    { uploadedImageEdit: true, receiptRecoveredWithoutDispatch: false })
  assert.deepEqual(proofModule.classifyUploadedEdit({ state: 'unknown' }, { uploadQueries: 0, taskPosts: 1 }),
    { uploadedImageEdit: false, receiptRecoveredWithoutDispatch: false })
})

test('proof layout rejects the wrong locale, missing failure feedback and viewport overflow', () => {
  assert.equal(typeof proofModule.assertImageCardLayout, 'function')
  const bounds = { locale: 'en', assetId: 'owned', saveLabel: 'Save locally', saveTitle: 'Save locally', controls: [
    { within: true, inViewport: true, textFits: true, visibleAtCenter: true, feedback: false },
    { within: true, inViewport: true, textFits: true, visibleAtCenter: true, feedback: false },
    { within: true, inViewport: true, textFits: true, visibleAtCenter: true, feedback: false },
    { within: true, inViewport: true, textFits: true, visibleAtCenter: true, feedback: true, role: 'alert', label: 'Could not save image' },
  ] }
  const expected = { locale: 'en', assetId: 'owned', feedback: 'failed' }
  assert.doesNotThrow(() => proofModule.assertImageCardLayout(bounds, expected))
  assert.throws(() => proofModule.assertImageCardLayout({ ...bounds, locale: 'zh-CN' }, expected), /locale/)
  assert.throws(() => proofModule.assertImageCardLayout({ ...bounds, saveLabel: '保存到本地' }, expected), /save label/)
  assert.throws(() => proofModule.assertImageCardLayout({ ...bounds, controls: bounds.controls.slice(0, 3) }, expected), /feedback/)
  assert.throws(() => proofModule.assertImageCardLayout({ ...bounds, controls: bounds.controls.map((control, index) => index === 3 ? { ...control, inViewport: false } : control) }, expected), /bounds/)
  assert.throws(() => proofModule.assertImageCardLayout({ ...bounds, controls: bounds.controls.map((control, index) => index === 2 ? { ...control, visibleAtCenter: false } : control) }, expected), /bounds/)
  assert.throws(() => proofModule.assertImageCardLayout({ ...bounds, controls: bounds.controls.map((control, index) => index === 3 ? { ...control, role: 'status' } : control) }, expected), /feedback/)
})

test('legacy generation result restores persisted metadata by the original operation without a new quote', async () => {
  const harness = await replayHarness()
  const recording = JSON.parse(await readFile(new URL('./fixtures/legacy-image-receipt.json', import.meta.url), 'utf8'))
  const quote = await (await harness.service.handle(desktop('/api/desktop/quotes', { variantId: model.publicId, parameters: recording.parameters }))).json()
  await harness.service.handle(desktop('/api/desktop/tasks', { quoteId: quote.quote.id, parameters: recording.parameters }, { 'idempotency-key': recording.operationId }))
  const filename = createHash('sha256').update(recording.sessionId + ':' + recording.userMessageId).digest('hex') + '.json'
  await writeFile(join(harness.receipts.directory, filename), JSON.stringify(recording))
  const restored = new ImageReceipts(harness.receipts.directory, 'fixture-account'); await restored.load()
  harness.deps.receipts = restored
  const before = harness.service.requests.length
  const result = await harness.execute({ callId: recording.callId, arguments: { prompt: 'A replay must not generate this prompt' } }, [
    { id: recording.userMessageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Generate one image' }] },
  ])
  assert.equal(result.operation, 'generate')
  assert.equal(result.reference, undefined)
  assert.equal(result.state, 'succeeded')
  assert.deepEqual(harness.service.requests.slice(before).map(request => request.path), ['/api/desktop/tasks/by-operation/legacy-operation'])
  const after = new ImageReceipts(harness.receipts.directory, 'fixture-account'); await after.load()
  assert.deepEqual(after.records.get('legacy-operation').record.assetIds, ['fixture-asset-1'])
})
