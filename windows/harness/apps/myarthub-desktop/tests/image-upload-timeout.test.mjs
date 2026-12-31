import test from 'node:test'
import assert from 'node:assert/strict'
import { uploadImage } from '../src/image-upload.mjs'
import { IMAGE_EXECUTION_TIMEOUT_MS } from '../src/image-execution.mjs'
import { uploadSession } from './fixtures/upload-session.mjs'

function fixture(t, { loginMs = 0, transferMs = 0, controller, receiptOnly = false } = {}) {
  let now = 0, posts = 0, queries = 0, cleared = 0
  const timers = []
  t.mock.method(AbortSignal, 'timeout', milliseconds => {
    const timer = new AbortController()
    timers.push({ deadline: now + milliseconds, timer })
    return timer.signal
  })
  const advance = milliseconds => {
    now += milliseconds
    for (const { deadline, timer } of timers) if (deadline <= now) {
      timer.abort(new DOMException('The operation timed out', 'TimeoutError'))
    }
  }
  const jar = uploadSession({
    setPermissionRequestHandler() {},
    fetch: async (url, options) => {
      if (url.includes('browser-entry?')) return new Response(null, { status: 302, headers: { location: '/canvas' } })
      if (new URL(url).pathname === '/canvas') return new Response('canvas')
      if (options.method === 'POST') posts++
      else queries++
      advance(transferMs)
      controller?.abort(new Error('account operation cancelled'))
      options.signal.throwIfAborted()
      return Response.json({ asset: { id: 'uploaded' } })
    },
    clearStorageData: async () => cleared++,
    clearAuthCache: async () => cleared++,
    clearCache: async () => cleared++,
  })
  const result = uploadImage({ uploadKey: 'original', reference: { mediaType: 'image/png' },
    ...(!receiptOnly ? { data: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex') } : {}) }, {
    origin: 'https://site.test', createSession: () => jar, assertCurrent() {}, signal: controller?.signal,
    request: async (_path, options) => {
      advance(loginMs)
      options.signal.throwIfAborted()
      return Response.json({ ticket: 't'.repeat(43) })
    },
  }, receiptOnly)
  return { result, counts: () => ({ posts, queries, cleared }) }
}

test('a reference transfer can take over thirty seconds after its login exchange', async t => {
  const f = fixture(t, { loginMs: 25_000, transferMs: 31_000 })
  assert.deepEqual(await f.result, { assetId: 'uploaded' })
  assert.deepEqual(f.counts(), { posts: 1, queries: 0, cleared: 3 })
})

test('reference upload keeps the finite image execution deadline without repeating the POST', async t => {
  const f = fixture(t, { transferMs: IMAGE_EXECUTION_TIMEOUT_MS + 1 })
  await assert.rejects(f.result, { name: 'TimeoutError' })
  assert.deepEqual(f.counts(), { posts: 1, queries: 0, cleared: 3 })
})

test('the login exchange still stops within thirty seconds before any upload', async t => {
  const f = fixture(t, { loginMs: 30_001 })
  await assert.rejects(f.result, { name: 'TimeoutError' })
  assert.deepEqual(f.counts(), { posts: 0, queries: 0, cleared: 3 })
})

test('original receipt queries retain their short deadline and never upload', async t => {
  const f = fixture(t, { transferMs: 30_001, receiptOnly: true })
  await assert.rejects(f.result, { name: 'TimeoutError' })
  assert.deepEqual(f.counts(), { posts: 0, queries: 1, cleared: 3 })
})

test('account cancellation still interrupts the reference upload and clears its private jar', async t => {
  const f = fixture(t, { controller: new AbortController(), transferMs: 1000 })
  await assert.rejects(f.result, /account operation cancelled/)
  assert.deepEqual(f.counts(), { posts: 1, queries: 0, cleared: 3 })
})
