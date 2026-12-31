import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBroker } from '../src/broker.mjs'
import { gatewayFetch } from '../src/client-gateway.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { inferenceRoute, desktopFailure } from '../src/inference-route.mjs'
import { ImageReceipts } from '../src/image-receipts.mjs'

test('Messages beta requests preserve raw bytes and protocol headers, while arbitrary queries are refused', async () => {
  const calls = []
  const account = siteIdentity(sites[0], 'sk-' + 'a'.repeat(16))
  const broker = await createBroker(account.origin, account, gatewayFetch(account, async (url, init) => {
    calls.push({ url: String(url), init }); return new Response('event: message_stop\ndata: {"type":"message_stop"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  }))
  const headers = { 'x-api-key': broker.access, 'x-myarthub-epoch': broker.epoch, 'anthropic-beta': 'fixture-extension', 'anthropic-version': '2023-06-01' }
  try {
    for (const path of ['/v1/messages?beta=false', '/v1/messages?beta=true&beta=true', '/v1/messages?url=https://third.test', '/v1/v1/messages?beta=true']) {
      const failure = await fetch(broker.origin + path, { method: 'POST', headers, body: '{}' })
      assert.equal(failure.status, 400)
      assert.equal((await failure.json()).error.code, 'DESKTOP_ROUTE_UNSUPPORTED')
    }
    const body = '{ "model":"fixture", "thinking":{"type":"adaptive"}, "extension":{"raw":1} }'
    const response = await fetch(broker.origin + '/v1/messages?beta=true', { method: 'POST', headers, body })
    assert.equal(response.status, 200); assert.match(await response.text(), /message_stop/)
    assert.equal(calls.length, 1); assert.equal(calls[0].url, account.origin + '/client-gateway/windows/v1/messages?beta=true')
    assert.equal(calls[0].init.headers.authorization, 'Bearer ' + account.credential)
    assert.equal(calls[0].init.body.toString(), body); assert.equal(calls[0].init.headers['anthropic-beta'], 'fixture-extension')
    assert.equal(calls[0].init.headers['x-api-key'], undefined)
  } finally { await broker.close() }
  assert.equal(inferenceRoute('/v1/messages%2f../responses'), null)
  assert.equal(desktopFailure({ code: 'AUTH', message: '401 DESKTOP_SESSION_EXPIRED' }).code, 'MYARTHUB_SESSION')
})

test('historical image receipts survive restart and isolate tasks and assets by account and conversation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-receipts-'))
  const filename = join(root, 'a'.repeat(64) + '.json')
  const record = { accountId: 'account-a', sessionId: 'session-a', operationId: 'operation-a', createdAt: new Date().toISOString() }
  await writeFile(filename, JSON.stringify(record))
  const receipts = new ImageReceipts(root, 'account-a'); await receipts.load()
  await Promise.all([receipts.settle(record.operationId, { taskId: 'task-a', elapsedMs: 42000 }), receipts.settle(record.operationId, { state: 'succeeded', assetIds: ['asset-a'] })])
  const reopened = new ImageReceipts(root, 'account-a'); await reopened.load()
  assert.equal(reopened.task('session-a', 'task-a').elapsedMs, 42000)
  reopened.asset('session-a', 'asset-a')
  assert.throws(() => reopened.asset('session-b', 'asset-a'))
  assert.throws(() => reopened.task('session-b', 'task-a'))
  const other = new ImageReceipts(root, 'account-b'); await other.load()
  assert.equal(other.records.size, 0); assert.equal(other.warnings.length, 1)
  assert.throws(() => other.asset('session-a', 'asset-a'))
})
