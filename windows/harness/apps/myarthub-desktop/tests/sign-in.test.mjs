import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { deviceId } from '../src/client-gateway.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { signIn } from '../src/sign-in.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'

const origin = sites[1]
const code = 'C'.repeat(43)
const port = 43995

// Drive the real callback handler in memory without opening a port or a browser.
function authorization(t, { grant = code, status = 200, legacy = false } = {}) {
  const controller = new AbortController()
  const server = new EventEmitter()
  let closed = false, consent, exchange
  const calls = []
  Object.assign(server, {
    listen(requested, host, ready) {
      assert.equal(requested, 0)
      assert.equal(host, '127.0.0.1')
      ready()
    },
    address: () => ({ port }),
    close() { closed = true },
    closeIdleConnections() {},
  })
  const createServer = t.mock.method(http, 'createServer', () => server)
  syncBuiltinESMExports()
  t.after(() => {
    createServer.mock.restore()
    syncBuiltinESMExports()
    controller.abort()
  })

  function callback(state, value) {
    const res = {
      setHeader() {}, write() {}, end(html) { this.html = html },
      writeHead(status) { this.status = status; return this },
    }
    const url = '/prism-dock?' + new URLSearchParams({ state, code: value })
    server.emit('request', { method: 'GET', headers: { host: '127.0.0.1:' + port }, url }, res)
    return res
  }

  const options = {
    signal: controller.signal,
    openExternal(url) {
      calls.push('consent')
      const page = new URL(url)
      assert.equal(page.origin + page.pathname, origin + '/keys')
      assert.equal(page.searchParams.get('dock_client'), 'windows')
      assert.deepEqual([...page.searchParams.keys()].sort(), ['dock', 'dock_client'])
      const [listener, state, challenge] = page.searchParams.get('dock').split('.')
      assert.equal(listener, String(port))
      assert.match(state, /^[\w-]{43}$/)
      assert.match(challenge, /^[\w-]{43}$/)
      assert.equal(callback('wrong', code).status, 403)
      assert.equal(callback(state, 'invalid').status, 400)
      assert.deepEqual(calls, ['consent'])
      const response = callback(state, grant)
      consent = { url, state, challenge, response, replayStatus: callback(state, code).status }
    },
    async fetch(url, options) {
      calls.push('exchange')
      const proof = inspectProof(options.headers.dpop)
      exchange = { url, options, proof }
      return Response.json({
        user_id: 7, client_id: proof.id, expires_at: 2000000000,
        ...(legacy && { token: 'sk-legacy-fixture' }),
      }, { status })
    },
  }
  return { calls, options, get closed() { return closed }, get consent() { return consent }, get exchange() { return exchange } }
}

test('manual site keys are trimmed locally without requesting browser consent or exchanging cookies', async () => {
  const calls = []
  const options = { fetch: () => calls.push('fetch'), openExternal: () => calls.push('browser') }
  const key = 'sk-local-test-fixture'
  assert.deepEqual(await signIn(origin, '  ' + key + '  ', options), siteIdentity(origin, key))
  await assert.rejects(signIn(origin, 'private', options), /API 密钥/)
  for (const site of ['https://myarthub.top', 'http://127.0.0.1:43995', origin + '/other']) {
    await assert.rejects(signIn(site, undefined, options), /有效的 Prism Dock 站点/)
  }
  assert.deepEqual(calls, [])
})

test('Windows consent exchanges one code for a matching device grant without exposing the verifier to the browser', async t => {
  const f = authorization(t)
  const actual = await signIn(origin, undefined, f.options)
  assert.deepEqual(f.calls, ['consent', 'exchange'])
  assert.ok(f.closed)
  const { url, options, proof } = f.exchange
  assert.equal(url, origin + '/client-gateway/windows/api/desktop/exchange')
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(Object.keys(options.headers).sort(), ['content-type', 'dpop'])
  assert.equal(options.headers['content-type'], 'application/json')
  assert.equal(proof.htm, 'POST')
  assert.equal(proof.htu, url)
  const body = JSON.parse(options.body)
  assert.deepEqual(body, { code, verifier: body.verifier, state: f.consent.state, port })
  assert.match(body.verifier, /^[\w-]{43}$/)
  assert.equal(createHash('sha256').update(body.verifier).digest('base64url'), f.consent.challenge)
  assert.equal(deviceId(actual.devicePrivate), proof.id)
  assert.deepEqual(actual, siteIdentity(origin, proof.id, 7, 2000000000000, actual.devicePrivate))
  assert.equal(f.consent.response.status, 200)
  assert.equal(f.consent.replayStatus, 400)
  assert.match(f.consent.response.html, /showResult\('unknown'\)/)
  for (const secret of [body.verifier, code, actual.devicePrivate]) {
    assert.ok(!f.consent.url.includes(secret))
    assert.ok(!f.consent.response.html.includes(secret))
  }
})

test('denial closes the callback without exchanging a device grant', async t => {
  const f = authorization(t, { grant: 'denied' })
  await assert.rejects(signIn(origin, undefined, f.options), /网站未授权/)
  assert.deepEqual(f.calls, ['consent'])
  assert.equal(f.consent.replayStatus, 400)
  assert.match(f.consent.response.html, /showResult\('cancelled'\)/)
  assert.ok(f.closed)
})

for (const [reason, response, message] of [
  ['HTTP rejection', { status: 401 }, /未完成桌面授权/],
  ['legacy token', { legacy: true }, /未获得专属客户端授权/],
]) {
  test(`a failed exchange (${reason}) closes the callback without retrying or issuing a login`, async t => {
    const f = authorization(t, response)
    await assert.rejects(signIn(origin, undefined, f.options), message)
    assert.deepEqual(f.calls, ['consent', 'exchange'])
    assert.match(f.consent.response.html, /showResult\('failed'\)/)
    assert.ok(f.closed)
  })
}
