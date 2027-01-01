/** Offline request paths through the desktop relay, Studio and the account's SQLite worker. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtempDisposable, readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createBroker } from '../src/broker.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { createStudio } from '../src/studio.mjs'
import { createUsageHistory } from '../src/usage-history.mjs'
import { observeText } from '../src/usage-observer.mjs'

const temporary = () => mkdtempDisposable(join(tmpdir(), 'prism-usage-flow-'))
const origin = 'https://fixture.invalid'
const credential = 'sk-private-fixture-only'
const chat = '/v1/chat/completions'
const body = '{ "model": "wire-model", "messages": [{"role":"user","content":"private-prompt"}] }'
const streamHeaders = { 'content-type': 'text/event-stream', 'x-request-id': 'private-request-id' }
const first = 'data: {"choices":[{"delta":{"content":"private-reply 你好"}}],"usage":{"prompt_tokens":10}}\r\n\r\n'

function openStream() {
  let source
  const stream = new ReadableStream({
    start(controller) { source = controller; source.enqueue(Buffer.from(first)) },
  })
  return { source, stream }
}

function historyAt(directory, changed) {
  const history = createUsageHistory(directory, changed)
  const rows = []
  return {
    ...history, rows, [Symbol.asyncDispose]: history.close,
    recordUsage(row) { rows.push(row); return history.record(row) },
  }
}

function post(broker, headers = {}) {
  assert.match(broker.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  return fetch(broker.origin + chat, {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch, ...headers },
  })
}

test('a burst of writes cannot use up the separate read budget or make a partial dashboard look complete', async t => {
  await using dir = await temporary()
  const changed = t.mock.fn()
  await using history = historyAt(dir.path, changed)
  const at = Date.now()
  const writes = Array.from({ length: 64 }, () => history.record({
    id: randomUUID(), at, kind: 'text', model: 'test', status: 'ok', total: 2,
  }))
  const snapshot = history.read()
  await Promise.all([snapshot, ...writes])
  assert.ok(changed.mock.callCount() > 0 && changed.mock.callCount() < writes.length)
  assert.partialDeepStrictEqual(await snapshot, { count: 64, summary: { total: 128 }, failedWrite: false })
  const reads = Array.from({ length: 32 }, () => history.read())
  await assert.rejects(history.read(), /本机用量记录暂不可用/)
  await Promise.all(reads)
  assert.equal((await history.read()).count, 64)
})

test('overlapping account workers see the same logs and totals after another connection writes or completes a task', async () => {
  await using dir = await temporary()
  await using opening = historyAt(dir.path)
  await using retiring = historyAt(dir.path)
  const task = { id: randomUUID(), at: Date.now(), kind: 'video', model: 'v1', status: 'pending' }
  await retiring.record(task)
  assert.equal((await opening.read()).summary.requests, 1)
  await retiring.record({ ...task, id: randomUUID(), model: 'v2', status: 'ok', input: 13, total: 13 })
  const observed = await opening.read()
  assert.equal(observed.logs.length, 2)
  assert.deepEqual(observed.models, ['v1', 'v2'])
  assert.partialDeepStrictEqual(observed, { count: 2, summary: { requests: 2, successes: 1, total: 13 } })
  await opening.record({ ...task, status: 'ok', update: true, output: 21, total: 21 })
  assert.equal((await retiring.read()).summary.total, 34)
  await retiring.record({ ...task, id: randomUUID(), status: 'ok', total: 5 })
  await opening.record({ ...task, id: randomUUID(), model: 'v3', status: 'ok', total: 1 })
  assert.equal((await opening.read({ model: task.model })).summary.total, 26)
  assert.equal((await opening.read()).summary.total, 40)
  assert.deepEqual(await retiring.read(), await opening.read())
})

test('closing drains queued writes, rejects outstanding reads and silences the previous account generation', async t => {
  await using dir = await temporary()
  const changed = t.mock.fn()
  await using old = historyAt(dir.path, changed)
  const row = { id: randomUUID(), at: Date.now(), kind: 'text', model: 'original', status: 'ok' }
  const write = old.record(row)
  const read = assert.rejects(old.read(), /本机用量记录暂不可用/)
  await Promise.all([old.close(), write, read])
  await old.record({ ...row, id: randomUUID(), model: 'late' })
  await assert.rejects(old.read(), /本机用量记录暂不可用/)
  assert.equal(changed.mock.callCount(), 0)
  await using reopened = historyAt(dir.path)
  assert.partialDeepStrictEqual(await reopened.read(), { count: 1, models: ['original'], failedWrite: false })
})

test('worker open errors stay local and a later read reports the missed write after recovery', async () => {
  await using dir = await temporary()
  const account = join(dir.path, 'unavailable')
  await using history = historyAt(account)
  await history.record({ id: randomUUID(), at: Date.now(), kind: 'text', model: 'fixture', status: 'ok' })
  await assert.rejects(history.read(), { message: '本机用量记录暂不可用' })
  await mkdir(account)
  assert.partialDeepStrictEqual(await history.read(), { failedWrite: true, count: 0 })
})

test('broker streams before EOF, keeps route and effort local and records one private usage row', async t => {
  await using dir = await temporary()
  const changed = t.mock.fn()
  await using history = historyAt(dir.path, changed)
  const model = '[官逆]gemini-3.8-flash@gemini-count'
  const tail = 'data: {"choices":[],"usage":{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":4},' +
    '"completion_tokens":3,"total_tokens":13,"provider":"private-provider","cost":12}}\n\ndata: [DONE]\n\n'
  const { source, stream } = openStream()
  const transport = t.mock.fn(() => new Response(stream, { status: 201, headers: streamHeaders }))
  const broker = await createBroker(origin, { credential }, transport, { recordUsage: history.recordUsage })
  try {
    const response = await post(broker, {
      'x-prism-usage-model': Buffer.from(model).toString('base64url'), 'x-prism-usage-effort': 'high',
    })
    assert.equal(response.status, 201)
    for (const [name, value] of Object.entries(streamHeaders)) assert.equal(response.headers.get(name), value)
    const chunks = []
    for await (const chunk of response.body) {
      chunks.push(chunk)
      if (chunks.length === 1) {
        assert.equal(history.rows.length, 0)
        source.enqueue(Buffer.from(tail))
        source.close()
      }
    }
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(first + tail))
    assert.equal(transport.mock.callCount(), 1)
    const [url, init] = transport.mock.calls[0].arguments
    assert.equal(url.href, origin + chat)
    assert.equal(init.body.toString(), body)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('authorization'), 'Bearer ' + credential)
    for (const name of ['x-prism-usage-model', 'x-prism-usage-effort', 'x-myarthub-epoch']) assert.ok(!headers.has(name))

    const result = await history.read()
    assert.equal(history.rows.length, 1)
    assert.equal(changed.mock.callCount(), 1)
    assert.partialDeepStrictEqual(result.summary, { input: 6, output: 3, requests: 1, total: 13, hitRate: 0.4 })
    assert.partialDeepStrictEqual(result.logs[0], { model, effort: 'high', kind: 'text', http: 201, status: 'ok' })
    assert.ok(Number.isInteger(result.logs[0].firstMs))
    await history.close()
    const database = await readFile(join(dir.path, 'usage-v1.sqlite'))
    const recorded = JSON.stringify([history.rows, result])
    assert.doesNotMatch(recorded, /"(body|headers|provider|cost|prompt|content)":/)
    for (const value of ['private-', broker.access, broker.epoch]) {
      assert.ok(!recorded.includes(value))
      assert.ok(!database.includes(value))
    }
  } finally { await broker.close() }
})

test('local rejection is uncounted and each HTTP or transport failure has one dispatch and one row', async t => {
  const failure = '{"error":{"message":"private-error"}}'
  const transport = t.mock.fn(() => { throw new Error('private-network-error') })
  transport.mock.mockImplementationOnce(() => new Response(failure, { status: 429, headers: { 'retry-after': '3' } }))
  const rows = []
  const broker = await createBroker(origin, { credential }, transport, {
    recordUsage(row) { rows.push(row); throw new Error('Storage unavailable') },
  })
  try {
    const denied = await post(broker, { 'x-myarthub-epoch': 'stale' })
    assert.equal(denied.status, 403)
    await denied.body.cancel()
    assert.equal(transport.mock.callCount(), 0)
    assert.deepEqual(rows, [])
    const rejected = await post(broker)
    assert.equal(rejected.status, 429)
    assert.equal(rejected.headers.get('retry-after'), '3')
    assert.equal(await rejected.text(), failure)
    const lost = await post(broker)
    assert.equal(lost.status, 502)
    assert.equal((await lost.json()).error.code, 'DESKTOP_TRANSPORT_ERROR')
    assert.equal(transport.mock.callCount(), 2)
    assert.deepEqual(rows.map(r => [r.model, r.status, r.http]), [['wire-model', 'failed', 429], ['wire-model', 'failed', null]])
    assert.doesNotMatch(JSON.stringify(rows), /private-/)
  } finally { await broker.close() }
})

for (const [ending, status] of [
  ['client abort', 'cancelled'], ['transport error', 'failed'], ['early EOF', 'incomplete'], ['abort after DONE', 'ok'],
]) {
  test('SSE ' + ending + ' records ' + status + ' once with the counters already received', { timeout: 10_000 }, async t => {
    const abort = new AbortController()
    const saved = Promise.withResolvers()
    const record = t.mock.fn(saved.resolve)
    const { source, stream } = openStream()
    const response = await observeText({ path: chat, body, headers: {}, signal: abort.signal, record },
      () => new Response(stream, { headers: streamHeaders }))
    const reader = response.body.getReader()
    assert.deepEqual((await reader.read()).value, Buffer.from(first))
    if (ending === 'abort after DONE') {
      source.enqueue(Buffer.from('data: [DONE]\n\n'))
      await reader.read()
    }
    if (ending === 'early EOF') {
      source.close()
      assert.equal((await reader.read()).done, true)
    } else {
      const reason = new Error('private-interruption')
      if (ending === 'transport error') source.error(reason)
      else abort.abort(reason)
      await assert.rejects(reader.read(), error => error === reason)
    }
    const row = await saved.promise
    assert.equal(record.mock.callCount(), 1)
    assert.partialDeepStrictEqual(row, { http: 200, input: 10, output: null })
    assert.equal(row.status, status)
    assert.doesNotMatch(JSON.stringify(row), /private-/)
  })
}

test('mixed protocols contribute only paired cache and input counts to the worker hit rate', async () => {
  await using dir = await temporary()
  await using history = historyAt(dir.path)
  const signal = new AbortController().signal
  for (const [path, data] of [
    [chat, { usage: { prompt_tokens: 100, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 5 } } }],
    ['/v1/responses', { usage: { input_tokens: 20, output_tokens: 6 } }],
    ['/v1/messages', { usage: { input_tokens: 7, cache_read_input_tokens: 10, cache_creation_input_tokens: 3, output_tokens: 2 } }],
    ['/v1beta/models/gemini:generateContent', { usageMetadata: { promptTokenCount: 15, toolUsePromptTokenCount: 5,
      cachedContentTokenCount: 10, candidatesTokenCount: 3 } }],
  ]) {
    const response = await observeText({ path, headers: {}, body, signal, record: history.recordUsage }, () => Response.json(data))
    assert.deepEqual(await response.json(), data)
  }
  const result = await history.read()
  assert.partialDeepStrictEqual(result.summary, { requests: 4, input: 52, output: 15, total: 175,
    cached: 100, write: 8, hitRead: 100, hitInput: 140, hitRate: 100 / 140 })
})

const video = { operation: 'generate', kind: 'video', model: 'clip@video', prompt: 'private-video' }
const image = { operation: 'generate', kind: 'image', model: 'still@image', prompt: 'private-image' }

function studio(directory, { recordUsage }, request, confirm = () => true) {
  const service = createStudio({ directory, recordUsage, request, confirm, origin, signal: new AbortController().signal })
  service.seed({ data: [
    { id: video.model, supported_endpoint_types: ['openai-video'] },
    { id: image.model, supported_endpoint_types: ['image-generation'] },
  ] })
  return service.action
}

test('asynchronous receipt and completion failures do not change a successful response or replay it', async t => {
  const request = t.mock.fn(() => new Response('ok', { headers: { 'x-request-id': 'r1' } }))
  const reject = t.mock.fn(async () => { throw new Error('offline receipt store') })
  const broker = await createBroker(origin, { credential }, request, { onTextReceipt: reject, onTextFinish: reject })
  try {
    const res = await post(broker, { 'x-myarthub-conversation': Buffer.from('local').toString('base64url') })
    assert.equal(await res.text(), 'ok')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(request.mock.callCount(), 1)
    assert.deepEqual(reject.mock.calls.map(call => call.arguments), [['local','r1'], ['local']])
  } finally { await broker.close() }
})

test('a rejected asynchronous usage sink never retries a model call or changes its successful result', async t => {
  await using dir = await temporary()
  const rejected = t.mock.fn(async () => { throw new Error('local sink rejected') })
  const text = t.mock.fn(() => Response.json({ usage: { total_tokens: 12 } }))
  const answer = await observeText({ path: chat, headers: {}, body, record: rejected }, text)
  assert.deepEqual(await answer.json(), { usage: { total_tokens: 12 } })
  const generate = t.mock.fn(() => Response.json({ id: 'local-job', status: 'queued' }, { status: 202 }))
  const item = await studio(dir.path, { recordUsage: rejected }, generate)(video)
  assert.equal(item.status, 'pending')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(text.mock.callCount(), 1)
  assert.equal(generate.mock.callCount(), 1)
  assert.equal(rejected.mock.callCount(), 2)
})

test('video polls after restart fill the original row without counting a failed poll or content download', async () => {
  await using dir = await temporary()
  await using initial = historyAt(dir.path)
  const calls = []
  const task = '/v1/videos/private-task'
  const content = Buffer.from('000000186674797069736f6d', 'hex')
  const request = async (path, options) => {
    calls.push([options?.method ?? 'GET', path])
    if (path === '/v1/videos') return Response.json({ id: 'private-task', status: 'queued', usage: { input_tokens: 8 } }, { status: 202 })
    if (path === task + '/content') return new Response(content)
    if (calls.length === 2) throw Object.assign(new Error('private-error'), { status: 503 })
    return Response.json({ status: 'completed', usage: { output_tokens: 5, total_tokens: 13 } })
  }
  const item = await studio(dir.path, initial, request)(video)
  const pending = await initial.read()
  assert.equal(pending.count, 1)
  assert.partialDeepStrictEqual(pending.logs[0], { status: 'pending', http: 202, input: 8, output: null, total: null })
  await initial.close()

  await using history = historyAt(dir.path)
  const action = studio(dir.path, history, request)
  const check = { operation: 'check', id: item.id }
  await assert.rejects(action(check), /保留任务/)
  assert.partialDeepStrictEqual((await history.read()).logs[0], { status: 'pending', http: 503, input: 8 })
  assert.equal((await action(check)).status, 'done')
  assert.deepEqual((await action({ operation: 'preview', id: item.id })).data, content)
  assert.deepEqual(calls, [['POST', '/v1/videos'], ['GET', task], ['GET', task], ['GET', task + '/content']])
  const result = await history.read()
  assert.partialDeepStrictEqual(result.summary, { requests: 1, successes: 1, input: 8, output: 5, total: 13 })
  assert.partialDeepStrictEqual(result.logs[0], { at: item.time, kind: 'video', model: video.model, status: 'ok', http: 200 })
  const rows = [...initial.rows, ...history.rows]
  assert.deepEqual(rows.map(row => [row.id, row.update]), [[item.id, false], [item.id, true], [item.id, true]])
  assert.doesNotMatch(JSON.stringify([rows, result]), /private-/)
})

test('Studio counts one submitted image batch, skips declined prompts and distinguishes rejection from lost replies', async t => {
  await using dir = await temporary()
  await using history = historyAt(dir.path)
  const request = t.mock.fn(() => { throw new Error('private-timeout') })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN43KQJAAPaAY+sr/SAAAAAAElFTkSuQmCC'
  request.mock.mockImplementationOnce(() => Response.json({
    data: [{ b64_json: png }, { b64_json: png }], usage: { input_tokens: 2, output_tokens: 6 },
  }))
  request.mock.mockImplementationOnce(() => { throw Object.assign(new Error('private-denied'), { status: 403 }) }, 1)
  let approved = false
  const action = studio(dir.path, history, request, () => approved)
  assert.equal((await action(image)).status, 'cancelled')
  assert.equal(request.mock.callCount(), 0)
  assert.equal(history.rows.length, 0)
  approved = true
  assert.equal((await action({ ...image, options: { n: 2 } })).status, 'done')
  await assert.rejects(action(image), /未确认/)
  await assert.rejects(action(image), /未确认/)
  assert.equal(request.mock.callCount(), 3)
  assert.deepEqual(history.rows.map(row => [row.kind, row.status, row.http]), [
    ['image', 'ok', 200], ['image', 'failed', 403], ['image', 'incomplete', null],
  ])
  assert.partialDeepStrictEqual((await history.read()).summary, { requests: 3, reported: 1, total: 8 })
  assert.doesNotMatch(JSON.stringify(history.rows), /private-|b64_json/)
})

test('logout closes usage access and switching accounts isolates history across Host restarts', { timeout: 10_000 }, async t => {
  await using dir = await temporary()
  // Only replace the Electron shell and the DSH profile validator. Keep the real Host channel and broker.
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'electron') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(
        'export const app={getPath:()=>' + JSON.stringify(dir.path) + '}, dialog={}, shell={}, BrowserWindow={}, nativeTheme={}') }
      if (name === './plugin.mjs') return { shortCircuit: true, url: 'data:text/javascript,export function providerProfiles(){}' }
      return next(name, context)
    },
  })
  const { createMyArtHubServices } = await import('../src/services.mjs').finally(() => hooks.deregister())
  const catalog = siteCatalog({ data: [{ id: 'wire-model', supported_endpoint_types: ['openai'] }] })
  const transport = t.mock.fn(() => Response.json({ usage: { prompt_tokens: 3, completion_tokens: 4 } }))
  const clear = t.mock.fn()
  const read = { action: 'usage-read' }

  async function login(key, check) {
    const account = siteIdentity(sites[0], key)
    const services = await createMyArtHubServices({ account, origin: account.origin, root: dir.path,
      catalog, network: { fetch: transport }, vault: { clear } })
    let stopping
    const stop = () => stopping ??= services.onHostStopping()
    try {
      const missingPath = !Object.hasOwn(process, 'resourcesPath')
      if (missingPath) process.resourcesPath = dir.path
      try { await services.prepareHost() } finally { if (missingPath) delete process.resourcesPath }
      const window = new EventEmitter()
      window.webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} })
      services.onWindow(window, { restart: async operation => { await stop(); await operation() } })
      await check(services)
    } finally { await stop() }
  }

  await login(credential, async services => {
    const ready = Promise.withResolvers()
    const request = { type: 'myarthub-request', requestId: 'fixture', action: 'initialize' }
    assert.equal(services.onHostMessage(request, ready.resolve), true)
    const { value: broker } = await ready.promise
    assert.deepEqual(await (await post(broker)).json(), { usage: { prompt_tokens: 3, completion_tokens: 4 } })
    assert.equal((await services.action(read)).summary.total, 7)
    assert.equal(services.state().usageRevision, 1)
    assert.equal((await services.action({ action: 'logout' })).account, null)
    await assert.rejects(services.action(read), /停止|登录/)
  })
  assert.equal(clear.mock.callCount(), 1)
  await login('sk-other-fixture-only', async services => assert.equal((await services.action(read)).count, 0))
  await login(credential, async services => assert.equal((await services.action(read)).count, 1))
  assert.equal(transport.mock.callCount(), 1)
})
