import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImageReceipts } from '../src/image-receipts.mjs'
import { imageStores } from './fixtures/image-stores.mjs'
import { imageRecordView } from '../src/image-batches.mjs'
import { uploadSession } from './fixtures/upload-session.mjs'

const source = await import('../src/image-source.mjs').catch(() => ({}))
const upload = await import('../src/image-upload.mjs').catch(() => ({}))
const saving = await import('../src/image-save.mjs').catch(() => ({}))
const workflow = await import('../src/image-workflow.mjs').catch(() => ({}))
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const attachment = { attachmentId: 'a'.repeat(64), mediaType: 'image/png', bytes: png.length, width: 2, height: 3 }
const user = (id, images = [attachment]) => ({ role: 'user', source: { kind: 'user' }, id, content: images.map(attachment => ({ type: 'image', attachment })) })

test('editing freezes the latest real user attachment before asynchronous reading', async () => {
  assert.equal(typeof source.resolveImageSource, 'function')
  const messages = [user('old'), { ...user('fake'), source: { kind: 'subagent' } }, user('new')]
  const selected = source.resolveImageSource({ operation: 'edit' }, messages)
  messages.at(-1).content[0].attachment.width = 99
  const read = await source.readSelectedImage(selected, { readImage: async ref => ({ ref, data: png }) })
  assert.equal(read.messageId, 'new')
  assert.equal(read.width, 2)
  assert.deepEqual(Buffer.from(read.data), png)
})
test('multiple images require an explicit one-based selector and selectors cannot conflict', () => {
  assert.equal(typeof source.resolveImageSource, 'function')
  assert.throws(() => source.resolveImageSource({ operation: 'edit' }, [user('two', [attachment, attachment])]), /imageIndex/)
  assert.throws(() => source.resolveImageSource({ operation: 'edit', imageIndex: 0 }, [user('one')]), /imageIndex/)
  assert.throws(() => source.resolveImageSource({ operation: 'edit', imageIndex: 3 }, [user('two', [attachment, attachment])]), /imageIndex/)
  assert.throws(() => source.resolveImageSource({ operation: 'edit', assetId: 'owned', imageIndex: 1 }, []), /互斥/)
})
test('generation remains the default and model-provided bytes and locations cannot select a source', () => {
  assert.equal(typeof source.resolveImageSource, 'function')
  assert.equal(source.resolveImageSource({}, [user('one')]), undefined)
  for (const value of [{ operation: 'edit', url: 'https://other/image' }, { operation: 'edit', path: 'C:/image.png' }, { operation: 'edit', data: 'AAAA' }])
    assert.throws(() => source.resolveImageSource(value, [user('one')]), /来源/)
  assert.throws(() => source.resolveImageSource({ operation: 'generate', assetId: 'owned' }, []), /编辑/)
  assert.throws(() => source.resolveImageSource({ operation: 'edit' }, [{ ...user('fake'), role: 'assistant' }]), /重新上传/)
})
test('attachment reading receives cancellation and rejects changed content', async () => {
  assert.equal(typeof source.readSelectedImage, 'function')
  const selected = source.resolveImageSource({ operation: 'edit' }, [user('one')])
  const signal = new AbortController().signal
  await source.readSelectedImage(selected, { readImage: async (ref, actual) => { assert.equal(actual, signal); return { ref, data: png } } }, signal)
  await assert.rejects(source.readSelectedImage(selected, { readImage: async ref => ({ ref, data: Buffer.from('wrong') }) }), /附件/)
})
test('native saving writes unmodified owned bytes with a matching extension', async () => {
  assert.equal(typeof saving.saveOwnedImage, 'function')
  const dir = await mkdtemp(join(tmpdir(), 'myarthub-image-save-'))
  const receipts = { asset: (sessionId, assetId) => { assert.equal(sessionId, 's'); assert.equal(assetId, 'a') } }
  const result = await saving.saveOwnedImage({ sessionId: 's', assetId: 'a' }, {
    receipts, downloads: dir, assertCurrent: () => {},
    read: async () => new Response(png, { headers: { 'content-type': 'image/png' } }),
    showSaveDialog: async options => { assert.equal(options.defaultPath, join(dir, 'myarthub-a.png')); return { filePath: join(dir, 'saved.png'), canceled: false } },
  })
  assert.deepEqual(result, { status: 'saved' })
  assert.deepEqual(await readFile(join(dir, 'saved.png')), png)
})
test('save cancellation writes nothing and lifecycle changes prevent writes after the dialog', async () => {
  assert.equal(typeof saving.saveOwnedImage, 'function')
  const deps = { receipts: { asset() {} }, downloads: tmpdir(), assertCurrent() {}, read: async () => new Response(png), showSaveDialog: async () => ({ canceled: true }) }
  assert.deepEqual(await saving.saveOwnedImage({ sessionId: 's', assetId: 'a' }, deps), { status: 'cancelled' })
  await assert.rejects(saving.saveOwnedImage({ sessionId: 's', assetId: 'a' }, { ...deps, receipts: { asset() { throw new Error('ownership') } } }), /ownership/)
  let current = true
  await assert.rejects(saving.saveOwnedImage({ sessionId: 's', assetId: 'a' }, {
    ...deps, assertCurrent() { if (!current) throw new Error('restarted') },
    showSaveDialog: async () => { current = false; return { canceled: false, filePath: join(tmpdir(), 'never-written.png') } },
  }), /restarted/)
})
test('save type is detected from PNG JPEG and WebP bytes and incompatible filenames reject', () => {
  assert.equal(typeof saving.imageFileType, 'function')
  assert.equal(saving.imageFileType(png, 'image/jpeg').extension, 'png')
  assert.equal(saving.imageFileType(Buffer.from('ffd8ffe0', 'hex'), 'image/jpeg').extension, 'jpg')
  assert.equal(saving.imageFileType(Buffer.from('RIFF0000WEBP'), 'image/webp').extension, 'webp')
  assert.throws(() => saving.imageFileType(Buffer.from('not an image'), 'text/plain'), /格式/)
})
test('private upload uses cookies, fixed origin, multipart file and clears its isolated jar', async () => {
  assert.equal(typeof upload.uploadImage, 'function')
  const calls = [], cleared = []
  const jar = uploadSession({ setPermissionRequestHandler() {}, fetch: async (url, init) => {
    calls.push({ url, init })
    assert.equal(init.redirect, new URL(url).pathname.startsWith('/api/assets') ? 'error' : 'follow')
    assert.equal(init.headers.origin, 'https://site.test')
    assert.equal(init.headers.authorization, undefined)
    if (url.includes('browser-entry?')) return new Response(null, { status: 302, headers: { location: '/canvas' } })
    if (new URL(url).pathname === '/canvas') return new Response('canvas')
    assert.equal(init.body.get('file').type, 'image/png')
    assert.equal(init.headers['idempotency-key'], 'stable-upload')
    return Response.json({ asset: { id: 'uploaded' } })
  }, clearStorageData: async () => cleared.push('storage'), clearAuthCache: async () => cleared.push('auth'), clearCache: async () => cleared.push('cache') })
  const result = await upload.uploadImage({ uploadKey: 'stable-upload', reference: { ...attachment }, data: png }, {
    origin: 'https://site.test', createSession: () => jar, assertCurrent() {},
    request: async (path, options) => { assert.equal(path, '/api/desktop/page-ticket'); assert.equal(JSON.parse(options.body).path, '/canvas'); return Response.json({ ticket: 't'.repeat(43) }) },
  })
  assert.equal(result.assetId, 'uploaded')
  assert.deepEqual(cleared, ['storage', 'auth', 'cache'])
  assert.equal(calls.length, 3)
})
test('unknown uploads are recovered by receipt only and cleanup runs after failures', async () => {
  assert.equal(typeof upload.uploadImage, 'function')
  let posts = 0, cleared = 0
  const jar = uploadSession({ setPermissionRequestHandler() {}, fetch: async (url, init) => {
    if (url.includes('browser-entry?')) return new Response(null, { status: 302, headers: { location: '/canvas' } })
    if (new URL(url).pathname === '/canvas') return new Response('canvas')
    if (init.method === 'POST') { posts++; throw new Error('response lost') }
    assert.equal(url, 'https://site.test/api/asset-uploads/stable')
    return Response.json({ asset: { id: 'recovered' } })
  }, clearStorageData: async () => cleared++, clearAuthCache: async () => cleared++, clearCache: async () => cleared++ })
  const deps = { origin: 'https://site.test', createSession: () => jar, assertCurrent() {}, request: async () => Response.json({ ticket: 't'.repeat(43) }) }
  await assert.rejects(upload.uploadImage({ uploadKey: 'stable', reference: attachment, data: png }, deps), /response lost/)
  assert.equal((await upload.uploadImage({ uploadKey: 'stable', reference: attachment }, deps, true)).assetId, 'recovered')
  assert.equal(posts, 1); assert.equal(cleared, 6)
})
test('private upload refuses invalid browser redirects before sending bytes and always clears its jar', async () => {
  for (const [status, location] of [[200, '/canvas'], [302, 'https://other.test/canvas'], [302, '/videos'], [302, '/canvas?next=other']]) {
    let calls = 0, cleared = 0
    const jar = uploadSession({ setPermissionRequestHandler() {}, fetch: async (_url, options) => {
      calls++; assert.equal(options.redirect, 'follow')
      return new Response(null, { status, headers: { location } })
    }, clearStorageData: async () => cleared++, clearAuthCache: async () => cleared++, clearCache: async () => cleared++ })
    await assert.rejects(upload.uploadImage({ uploadKey: 'stable', reference: attachment, data: png }, {
      origin: 'https://site.test', createSession: () => jar, assertCurrent() {}, request: async () => Response.json({ ticket: 't'.repeat(43) }),
    }), /交换未完成/)
    assert.equal(calls, 1); assert.equal(cleared, 3)
  }
})

const model = { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['auto'] } }
async function setup(overrides = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-image-workflow-'))
  const stores = await imageStores(directory)
  const { receipts } = stores
  const calls = [], views = []
  let current = true
  const deps = {
    ...stores, accountId: 'account', content: { defaults: { image: model.publicId }, models: [model] }, preferences: {},
    assertCurrent() { if (!current) throw new Error('workspace restarted') },
    confirm: async () => ({ response: 0, checkboxChecked: false }),
    request: async (path, options = {}) => {
      calls.push({ path, options })
      if (path === '/api/desktop/quotes') return Response.json({ quote: { id: 'quote', maximumCny: '0.20', parameters: JSON.parse(options.body).parameters } })
      return Response.json({ task: { id: 'task', state: 'succeeded', assets: [] } })
    },
    upload: async () => ({ assetId: 'uploaded' }),
    observe: async (result, record) => { await receipts.settle(record.operationId, { state: result.task.state, taskId: result.task.id, phase: 'task-settled', assetIds: (result.task.assets ?? []).map(asset => asset.id) }); return imageRecordView(record) },
    publish: view => views.push(view),
    ...overrides,
  }
  return { deps, calls, views, receipts, restart() { current = false } }
}
const value = { sessionId: 's', callId: 'call', prompt: 'blue square' }
const human = { id: 'user', seq: 1, content: '生成图片' }
test('default generation quotes and dispatches identical parameters with one output', async () => {
  assert.equal(typeof workflow.runImageOperation, 'function')
  const { deps, calls } = await setup()
  await workflow.runImageOperation(value, human, deps)
  assert.deepEqual(JSON.parse(calls[0].options.body).parameters, { prompt: 'blue square', size: '1024x1024', quality: 'auto', n: 1 })
  assert.deepEqual(JSON.parse(calls[1].options.body).parameters, JSON.parse(calls[0].options.body).parameters)
})

test('submission and durable recovery use the server-normalized quoted dimensions', async () => {
  const { deps, calls, receipts } = await setup()
  const request = deps.request
  let canonical
  deps.request = async (path, options) => {
    const response = await request(path, options)
    if (path !== '/api/desktop/quotes') return response
    const body = await response.json()
    canonical = { ...body.quote.parameters, resolution: '1k' }
    return Response.json({ quote: { ...body.quote, parameters: canonical } })
  }
  await workflow.runImageOperation({ ...value, size: '16:9' }, human, deps)
  assert.deepEqual(JSON.parse(calls[1].options.body).parameters, canonical)
  assert.deepEqual([...receipts.records.values()][0].record.parameters, canonical)
})

test('missing or malformed quoted parameters stop the batch before submission', async () => {
  for (const parameters of [undefined, null, [], 'untrusted', {}, { prompt: '', n: 1 }, { prompt: 'blue square', n: 2 }]) {
    const { deps, calls } = await setup()
    const request = deps.request
    deps.request = async (path, options) => {
      const response = await request(path, options)
      return path === '/api/desktop/quotes'
        ? Response.json({ quote: { ...(await response.json()).quote, parameters } }) : response
    }
    await assert.rejects(workflow.runImageOperation(value, human, deps), /报价无效/)
    assert.equal(calls.filter(call => call.path === '/api/desktop/tasks').length, 0)
  }
})
test('generated-asset editing enforces ownership and default model capability', async () => {
  assert.equal(typeof workflow.runImageOperation, 'function')
  const { deps, calls } = await setup()
  await assert.rejects(workflow.runImageOperation({ ...value, operation: 'edit', assetId: 'foreign' }, { ...human, content: '生成图片并编辑这张图片' }, deps), /不属于/)
  deps.receipts.remember(join(deps.receipts.directory, 'b'.repeat(64) + '.json'), { operationId: 'old', accountId: 'account', sessionId: 's', assetIds: ['owned'] })
  await workflow.runImageOperation({ ...value, operation: 'edit', assetId: 'owned' }, { ...human, content: '生成图片并编辑这张图片' }, deps)
  assert.deepEqual(JSON.parse(calls[0].options.body).parameters.assetIds, ['owned'])
  const unsupported = await setup({ content: { defaults: { image: model.publicId }, models: [{ ...model, adapter: { ...model.adapter, imageEdit: false } }] } })
  await assert.rejects(workflow.runImageOperation({ ...value, operation: 'edit', assetId: 'owned' }, human, unsupported.deps), /编辑/)
  assert.equal(unsupported.calls.length, 0)
})
test('external identity and stable upload key are durable before uploading', async () => {
  assert.equal(typeof workflow.runImageOperation, 'function')
  const { deps, calls } = await setup()
  deps.upload = async record => {
    const persisted = JSON.parse(await readFile(join(deps.receipts.directory, deps.receipts.records.get(record.operationId).file), 'utf8'))
    assert.equal(persisted.uploadKey, record.uploadKey)
    assert.equal(persisted.reference.attachmentId, attachment.attachmentId)
    assert.equal(persisted.reference.messageId, 'source-user')
    assert.equal(typeof persisted.reference.sha256, 'string')
    assert.equal(persisted.data, undefined)
    return { assetId: 'uploaded' }
  }
  await workflow.runImageOperation({ ...value, operation: 'edit', source: { kind: 'attachment', messageId: 'source-user', imageIndex: 1, ...attachment, data: png } }, { ...human, content: '生成图片并编辑这张图片' }, deps, 'a'.repeat(64))
  assert.deepEqual(JSON.parse(calls[0].options.body).parameters.assetIds, ['uploaded'])
})
test('upload uncertainty and task uncertainty never cause resubmission after restoration', async () => {
  assert.equal(typeof workflow.runImageOperation, 'function')
  const { deps, calls, receipts } = await setup()
  const file = join(receipts.directory, 'a'.repeat(64) + '.json')
  receipts.remember(file, { operationId: 'op', uploadKey: 'upload', phase: 'upload-unknown', operation: 'edit', accountId: 'account', sessionId: 's', reference: attachment, parameters: { prompt: 'old' } })
  let recovery = 0
  deps.upload = async (_record, _data, onlyReceipt) => { assert.equal(onlyReceipt, true); recovery++; return { assetId: 'uploaded' } }
  await workflow.recoverImageRecord(receipts.records.get('op').record, deps)
  assert.equal(recovery, 1); assert.equal(calls.length, 0)
  const taskRecord = { operationId: 'task-op', phase: 'task-unknown', operation: 'generate', sessionId: 's', accountId: 'account' }
  receipts.remember(join(receipts.directory, 'b'.repeat(64) + '.json'), taskRecord)
  await workflow.recoverImageRecord(taskRecord, deps)
  assert.equal(calls[0].path, '/api/desktop/tasks/by-operation/task-op')
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 0)
})
test('restart to the same account after quote prevents task dispatch', async () => {
  assert.equal(typeof workflow.runImageOperation, 'function')
  const prepared = await setup()
  const request = prepared.deps.request
  prepared.deps.request = async (...args) => { const response = await request(...args); if (args[0].endsWith('quotes')) prepared.restart(); return response }
  await assert.rejects(workflow.runImageOperation(value, human, prepared.deps), /restarted/)
  assert.equal(prepared.calls.length, 1)
})
test('an uncertain task retains its daily reservation and replay only queries its original operation', async () => {
  assert.equal(typeof workflow.runImageOperation, 'function')
  const { deps, calls, receipts } = await setup()
  deps.request = async (path, options = {}) => {
    calls.push({ path, options })
    if (path.endsWith('quotes')) return Response.json({ quote: { id: 'quote', maximumCny: '0.20', parameters: JSON.parse(options.body).parameters } })
    if (options.method === 'POST') throw new Error('task response lost')
    return Response.json({ task: { id: 'task', state: 'succeeded', assets: [] } })
  }
  assert.equal((await workflow.runImageOperation(value, human, deps, 'a'.repeat(64))).state, 'unknown')
  assert.equal((await deps.ledger.snapshot()).used, 1)
  const record = [...receipts.records.values()][0].record
  assert.equal(record.phase, 'task-unknown')
  await workflow.recoverImageRecord(record, deps)
  assert.equal(calls.filter(call => call.path === '/api/desktop/tasks').length, 1)
})
test('in-memory receipts cannot authorize another account even when session ids match', async () => {
  const { receipts } = await setup()
  receipts.remember(join(receipts.directory, 'f'.repeat(64) + '.json'), { operationId: 'foreign', accountId: 'other', sessionId: 's', taskId: 'foreign-task', assetIds: ['foreign-asset'] })
  assert.throws(() => receipts.asset('s', 'foreign-asset'), /不属于/)
  assert.throws(() => receipts.task('s', 'foreign-task'), /不属于/)
})
test('per-image budget rejects over-budget quotes before daily reservation or dispatch', async () => {
  let confirmations = 0
  const exact = await setup({ preferences: { imageBudgetCny: '0.20' }, confirm: async () => { confirmations++; return { response: 1 } } })
  await workflow.runImageOperation(value, human, exact.deps)
  assert.equal(confirmations, 0)
  const limited = await setup({ preferences: { imageBudgetCny: '0.19999999' }, confirm: async () => { confirmations++; return { response: 1 } } })
  await assert.rejects(workflow.runImageOperation(value, human, limited.deps), { code: 'IMAGE_BUDGET_EXCEEDED' })
  assert.equal(confirmations, 0)
  assert.equal((await limited.deps.ledger.snapshot()).used, 0)
  assert.equal(limited.calls.filter(call => call.path.endsWith('/tasks')).length, 0)
})
test('concurrent conversations below the daily allowance each receive a fresh quote and dispatch', async () => {
  const { deps, calls } = await setup({ confirm: async () => ({ response: 1, checkboxChecked: true }) })
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => workflow.runImageOperation(value, { ...human, id: 'user-' + index }, deps)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 12)
  assert.equal(calls.filter(call => call.path === '/api/desktop/quotes').length, 12)
  assert.equal(calls.filter(call => call.path === '/api/desktop/tasks').length, 12)
})
test('upload response loss survives a real receipt reload and replay never uploads again', async () => {
  const { deps, receipts } = await setup({ upload: async () => { throw new Error('upload response lost') } })
  await assert.rejects(workflow.runImageOperation({ ...value, operation: 'edit', source: { kind: 'attachment', messageId: 'source', imageIndex: 1, ...attachment, data: png } }, { ...human, content: '生成图片并编辑这张图片' }, deps), /upload response lost/)
  const restored = new ImageReceipts(receipts.directory, 'account'); await restored.load()
  let queries = 0
  const result = await workflow.runImageOperation({ ...value, operation: 'edit' }, human, {
    ...deps, receipts: restored,
    upload: async (record, data, receiptOnly) => { assert.equal(receiptOnly, true); assert.equal(data, undefined); assert.equal(record.phase, 'upload-unknown'); queries++; return { assetId: 'recovered' } },
  })
  assert.equal(result.state, 'uploaded'); assert.equal(result.operation, 'edit'); assert.equal(result.images.length, 0); assert.equal(queries, 1)
  assert.equal(result.children[0].submission, 'not-submitted')
})
test('an old generation receipt recovers through its original operation without quote or approval', async () => {
  const { deps, calls, receipts } = await setup()
  const old = { operationId: 'legacy', accountId: 'account', sessionId: 's', createdAt: '2026-10-08T00:00:00Z', parameters: { prompt: 'old' } }
  receipts.remember(join(receipts.directory, 'a'.repeat(64) + '.json'), old)
  await workflow.recoverImageRecord(old, deps)
  assert.deepEqual(calls.map(call => call.path), ['/api/desktop/tasks/by-operation/legacy'])
})
test('private cleanup attempts every operation even when one cleanup method throws synchronously', async () => {
  const attempted = []
  const jar = uploadSession({ setPermissionRequestHandler() {}, fetch: async url => url.includes('browser-entry?') ? new Response(null, { status: 302, headers: { location: '/canvas' } }) : Response.json({ asset: { id: 'a' } }),
    clearStorageData() { attempted.push('storage'); throw new Error('storage blocked') },
    clearAuthCache: async () => attempted.push('auth'), clearCache: async () => attempted.push('cache') })
  await assert.rejects(upload.uploadImage({ uploadKey: 'stable', reference: attachment, data: png }, {
    origin: 'https://site.test', createSession: () => jar, assertCurrent() {}, request: async () => Response.json({ ticket: 't'.repeat(43) }),
  }), /清理/)
  assert.deepEqual(attempted, ['storage', 'auth', 'cache'])
})
test('tool invocation is trusted for edit wording the local intent heuristic does not recognize', async () => {
  const { deps, receipts } = await setup({ confirm: async () => { throw new Error('unexpected confirmation') } })
  receipts.remember(join(receipts.directory, 'b'.repeat(64) + '.json'), { operationId: 'old', accountId: 'account', sessionId: 's', assetIds: ['owned'] })
  await workflow.runImageOperation({ ...value, operation: 'edit', assetId: 'owned' }, { ...human, content: '把这张图的主角改为 GPT 的龙娘，图片质量用 high' }, deps)
})
test('native Save As title follows the renderer-owned locale rather than tool arguments', async () => {
  const result = await saving.saveOwnedImage({ sessionId: 's', assetId: 'a', locale: 'zh' }, {
    locale: 'en', receipts: { asset() {} }, downloads: tmpdir(), assertCurrent() {},
    read: async () => new Response(png), showSaveDialog: async options => { assert.equal(options.title, 'Save Image'); return { canceled: true } },
  })
  assert.deepEqual(result, { status: 'cancelled' })
})
test('tool invocation does not re-interpret the user text before dispatch', async () => {
  for (const intent of ['总结这篇文章', '不要生成图片，只解释费用', 'Edit this photo', '说明怎么生成图片']) {
    const { deps, calls } = await setup()
    await workflow.runImageOperation(value, { ...human, content: intent }, deps)
    assert.equal(calls.filter(call => call.path === '/api/desktop/tasks').length, 1)
  }
})
test('restart after a completed upload does not quote or submit an old-workspace edit', async () => {
  const prepared = await setup()
  prepared.deps.upload = async () => { prepared.restart(); return { assetId: 'uploaded' } }
  await assert.rejects(workflow.runImageOperation({ ...value, operation: 'edit', source: { kind: 'attachment', messageId: 'source', imageIndex: 1, ...attachment, data: png } }, { ...human, content: '编辑这张图片' }, prepared.deps), /restarted/)
  assert.equal(prepared.calls.length, 0)
})
test('JPEG and WebP Save As preserve exact bytes and reject mismatched user extensions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-image-types-'))
  for (const [bytes, extension] of [[Buffer.from('ffd8ffe0001122', 'hex'), 'jpeg'], [Buffer.from('RIFF0000WEBPsentinel'), 'webp']]) {
    const filename = join(directory, 'saved.' + extension)
    const deps = { receipts: { asset() {} }, downloads: directory, assertCurrent() {}, read: async () => new Response(bytes),
      showSaveDialog: async () => ({ canceled: false, filePath: filename }) }
    assert.deepEqual(await saving.saveOwnedImage({ sessionId: 's', assetId: 'a' }, deps), { status: 'saved' })
    assert.deepEqual(await readFile(filename), bytes)
    await assert.rejects(saving.saveOwnedImage({ sessionId: 's', assetId: 'a' }, { ...deps, showSaveDialog: async () => ({ canceled: false, filePath: join(directory, 'wrong.png') }) }), /扩展名/)
  }
})
for (const failure of ['404', 'network']) test(`reloaded unknown upload keeps a safe query projection after ${failure} and later recovers without resending`, async () => {
  const { deps, receipts, calls } = await setup()
  const wire = [], live = new Map()
  let receiptOutcome = failure
  const jar = uploadSession({ setPermissionRequestHandler() {}, fetch: async (url, options) => {
    const path = new URL(url).pathname
    wire.push({ path, method: options.method ?? 'GET' })
    if (path === '/api/desktop/browser-entry') return new Response(null, { status: 302, headers: { location: '/canvas' } })
    if (path === '/canvas') return new Response('canvas')
    if (path === '/api/assets') throw new Error('initial upload response lost')
    assert.match(path, /^\/api\/asset-uploads\//)
    if (receiptOutcome === '404') return Response.json({}, { status: 404 })
    if (receiptOutcome === 'network') throw new Error('receipt network unavailable')
    return Response.json({ asset: { id: 'original-uploaded-asset' } })
  }, clearStorageData: async () => {}, clearAuthCache: async () => {}, clearCache: async () => {} })
  deps.upload = (record, data, receiptOnly) => upload.uploadImage({ ...record, data }, {
    origin: 'https://site.test', assertCurrent: deps.assertCurrent, createSession: () => jar,
    request: async () => Response.json({ ticket: 't'.repeat(43) }),
  }, receiptOnly)
  await assert.rejects(workflow.runImageOperation({ ...value, operation: 'edit',
    source: { kind: 'attachment', messageId: 'source-user', imageIndex: 1, ...attachment, data: png } }, { ...human, content: '生成图片并编辑这张图片' }, deps), /initial upload response lost/)
  const restored = new ImageReceipts(receipts.directory, 'account'); await restored.load()
  const record = [...restored.records.values()][0].record
  const recovery = { ...deps, receipts: restored, publish: projection => live.set(projection.operationId, projection) }
  await assert.rejects(workflow.recoverImageRecord(record, recovery), error =>
    failure === '404' ? error.status === 404 : error.message === 'receipt network unavailable')
  const unknown = live.get(record.operationId)
  assert.ok(unknown, 'the original operation remains available for another receipt query')
  assert.equal(unknown.state, 'upload-unknown')
  assert.equal(unknown.operationId, record.operationId)
  assert.equal(unknown.sessionId, 's')
  assert.equal(unknown.callId, 'call')
  assert.equal(unknown.operation, 'edit')
  assert.equal(unknown.reference.messageId, 'source-user')
  assert.equal(unknown.reference.attachmentId, 'a'.repeat(64))
  assert.deepEqual(unknown.reference, record.reference)
  assert.equal(unknown.submission, 'not-submitted')
  assert.deepEqual(unknown.images, [])
  assert.equal(unknown.data, undefined)
  assert.equal(unknown.error, undefined)
  assert.equal(restored.records.get(record.operationId).record.phase, 'upload-unknown')
  receiptOutcome = 'success'
  const recovered = await workflow.recoverImageRecord(record, recovery)
  assert.equal(recovered.state, 'uploaded')
  assert.equal(live.get(record.operationId).submission, 'not-submitted')
  assert.equal(restored.records.get(record.operationId).record.uploadedAssetId, 'original-uploaded-asset')
  assert.equal(wire.filter(call => call.path === '/api/assets').length, 1)
  assert.deepEqual(wire.filter(call => call.path.startsWith('/api/asset-uploads/')), [
    { path: '/api/asset-uploads/' + record.uploadKey, method: 'GET' },
    { path: '/api/asset-uploads/' + record.uploadKey, method: 'GET' },
  ])
  assert.equal(calls.length, 0)
})
test('reloaded legacy unknown task keeps its operation projection after a failed query without submitting again', async () => {
  const { deps, receipts } = await setup()
  const original = { accountId: 'account', sessionId: 's', callId: 'legacy-call', operationId: 'legacy-operation',
    createdAt: '2026-10-08T00:00:00Z', parameters: { prompt: 'legacy image' } }
  await writeFile(join(receipts.directory, 'a'.repeat(64) + '.json'), JSON.stringify(original))
  const restored = new ImageReceipts(receipts.directory, 'account'); await restored.load()
  const record = restored.records.get('legacy-operation').record
  const live = new Map(), queries = []
  let queryFails = true
  const recovery = { ...deps, receipts: restored, publish: projection => live.set(projection.operationId, projection),
    request: async (path, options = {}) => {
      queries.push({ path, method: options.method ?? 'GET' })
      if (queryFails) { const error = new Error('original task not found yet'); error.status = 404; throw error }
      return Response.json({ task: { id: 'original-task', state: 'succeeded', assets: [] } })
    },
    observe: async (result, observed) => {
      await restored.settle(observed.operationId, { taskId: result.task.id, state: result.task.state })
      return { state: result.task.state, taskId: result.task.id }
    },
  }
  await assert.rejects(workflow.recoverImageRecord(record, recovery), error => error.status === 404)
  const unknown = live.get('legacy-operation')
  assert.ok(unknown, 'the original legacy task remains available for another query')
  assert.equal(unknown.state, 'unknown')
  assert.equal(unknown.sessionId, 's')
  assert.equal(unknown.callId, 'legacy-call')
  assert.equal(unknown.operation, 'generate')
  queryFails = false
  assert.deepEqual(await workflow.recoverImageRecord(record, recovery), { state: 'succeeded', taskId: 'original-task' })
  assert.deepEqual(queries, [
    { path: '/api/desktop/tasks/by-operation/legacy-operation', method: 'GET' },
    { path: '/api/desktop/tasks/by-operation/legacy-operation', method: 'GET' },
  ])
})
test('recovery never publishes or queries after an invalid account or workspace lifetime', async () => {
  const { deps, views, calls } = await setup({ assertCurrent() { throw new Error('account or lifetime expired') } })
  let uploads = 0
  await assert.rejects(workflow.recoverImageRecord({ operationId: 'original', accountId: 'account', sessionId: 's', phase: 'upload-unknown' }, {
    ...deps, upload: async () => { uploads++; return { assetId: 'original' } },
  }), /expired/)
  assert.equal(views.length, 0)
  assert.equal(calls.length, 0)
  assert.equal(uploads, 0)
})
for (const [locale, operation, intent, variant = ''] of [
  ['zh', 'generate', '请生成一张蓝天图片，不要出现文字'],
  ['en', 'generate', 'Generate a blue sky image, do not include any text.'],
  ['zh', 'edit', '请编辑这张图片，把背景改成蓝色，不要改变人物'],
  ['en', 'edit', 'Edit this photo, do not modify the person or include any text.'],
  ['zh', 'edit', '请编辑这张图片，把人物衣服改成蓝色，不要修改背景', ' background'],
  ['en', 'edit', 'Edit this photo, change the shirt to blue, do not modify the background.', ' background'],
]) test(`content constraints preserve the current image request for ${locale} ${operation}${variant}`, async () => {
  let confirmations = 0
  const { deps, calls, receipts } = await setup({ confirm: async () => { confirmations++; return { response: 0, checkboxChecked: false } } })
  if (operation === 'edit') receipts.remember(join(receipts.directory, 'b'.repeat(64) + '.json'), {
    operationId: 'prior-image', accountId: 'account', sessionId: 's', assetIds: ['owned'],
  })
  await workflow.runImageOperation({ ...value, operation, ...(operation === 'edit' ? { assetId: 'owned' } : {}) }, { ...human, content: intent }, deps)
  assert.equal(confirmations, 0)
  assert.equal(calls.filter(call => call.path === '/api/desktop/quotes').length, 1)
  assert.equal(calls.filter(call => call.path === '/api/desktop/tasks').length, 1)
})
