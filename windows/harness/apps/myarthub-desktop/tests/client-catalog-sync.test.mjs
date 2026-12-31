import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { createDevice, deviceId } from '../src/client-gateway.mjs'
import { watchClientCatalog } from '../src/client-catalog-sync.mjs'
import { catalogRelease, siteCatalog } from '../src/prism-catalog.mjs'
import { rebase, parsedConfig } from '../src/model-overrides.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'

const names = (...ids) => ({ data: ids.map(id => ({ id, supported_endpoint_types: ['openai', 'openai-response', 'gemini'] })) })
const models = (...ids) => siteCatalog(names(...ids))
const standard = 'gemini-4-hydrogen'
const ultra = standard + '@ultra'
const count = '[enterprise]' + standard + '@gemini-count'
const official = standard + '@gemini-official'
const interval = 300_000
function fixture(t, { personal = false, legacy = false, fresh = false, reply, deferred } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 })
  const device = createDevice()
  const account = personal || legacy ? siteIdentity(sites[0], 'sk-synthetic-fixture', personal ? undefined : 8)
    : siteIdentity(sites[0], deviceId(device), 8, undefined, device)
  const lifetime = new AbortController()
  t.after(() => lifetime.abort())
  const requests = [], commits = []
  let current = { readAt: fresh ? Date.now() : 0 }
  const advance = () => { current = { readAt: Date.now() } }
  const window = Object.assign(new EventEmitter(), {
    visible: true, isVisible() { return this.visible }, isMinimized: () => false, isDestroyed: () => false,
  })
  const stop = watchClientCatalog({
    account, target: window, signal: lifetime.signal, current: () => current,
    transport: async (url, options) => {
      requests.push({ url, options })
      return reply ? reply(requests.length, options.signal) : Response.json(names(ultra, count))
    },
    async commit(content, payload, valid) {
      if (deferred) await deferred
      if (valid()) { commits.push({ content, payload }); advance() }
    },
  })
  return { account, requests, commits, advance, window, lifetime, stop }
}

test('a dedicated grant reads the live catalog and follows changes without replacing its credential', async t => {
  const f = fixture(t, {reply: n => Response.json(n === 1 ? names(ultra, count) : names(official))})
  const key = f.account.credential
  await setImmediate()
  assert.equal(f.requests.length, 1)
  const { url, options } = f.requests[0]
  assert.equal(url, sites[0] + '/client-gateway/windows/v1/models')
  assert.equal(options.method, 'GET')
  assert.equal(inspectProof(options.headers.dpop).id, key)
  assert.deepEqual(f.commits[0].content.models.map(m => [m.publicId, m.protocol]), [[ultra,'gemini'],[count,'responses']])
  assert.deepEqual(f.commits[0].payload, names(ultra, count))
  f.window.emit('focus')
  t.mock.timers.tick(interval - 1)
  assert.equal(f.requests.length, 1)
  t.mock.timers.tick(1)
  await setImmediate()
  assert.deepEqual(f.commits[1].content.models.map(m => m.publicId), [official])
  assert.equal(f.account.credential, key)
  assert.equal(inspectProof(f.requests[1].options.headers.dpop).id, key)
  f.lifetime.abort()
  assert.equal(f.window.listenerCount('focus'), 0)
  t.mock.timers.tick(interval)
  assert.equal(f.requests.length, 2)
})

test('old browser login remains separate from a manually entered API key', async t => {
  const f = fixture(t, { legacy: true })
  await setImmediate()
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].options.headers.authorization, 'Bearer ' + f.account.credential)
  assert.equal(f.commits.length, 1)
})

test('personal keys are not enrolled in automatic synchronization', async t => {
  const f = fixture(t, { personal: true })
  f.window.emit('focus')
  t.mock.timers.tick(interval)
  assert.equal(f.window.listenerCount('focus'), 0)
  assert.equal(f.requests.length, 0)
})

test('no duplicate after login, polling while hidden, or parallel refresh during a refocus', async t => {
  const gate = Promise.withResolvers()
  const f = fixture(t, { fresh: true, reply: () => gate.promise })
  assert.equal(f.requests.length, 0)
  f.window.visible = false
  t.mock.timers.tick(2 * interval)
  assert.equal(f.requests.length, 0)
  f.window.visible = true
  f.window.emit('show')
  f.window.emit('focus')
  assert.equal(f.requests.length, 1)
  gate.resolve(Response.json(names(ultra)))
  await setImmediate()
  assert.equal(f.commits.length, 1)
  f.window.emit('closed')
  t.mock.timers.tick(interval)
  assert.equal(f.requests.length, 1)
})

for (const change of ['logout','renewal','manual-refresh','host-stop']) {
  test('discard a late refresh on ' + change, async t => {
    const gate = Promise.withResolvers()
    const f = fixture(t, { deferred: gate.promise })
    await setImmediate()
    if (change === 'host-stop') f.lifetime.abort()
    if (change === 'logout') f.window.emit('closed')
    if (change === 'renewal') f.account.credential = 'replacement'
    if (change === 'manual-refresh') f.advance()
    gate.resolve()
    await setImmediate()
    assert.equal(f.commits.length, 0)
    if (change === 'host-stop' || change === 'logout') assert.ok(f.requests[0].options.signal.aborted)
  })
}

test('authorization rejection, malformed responses and empty lists preserve the previous directory', async t => {
  const f = fixture(t, { reply: n => [
    new Response(null, { status: 401 }), new Response('invalid'), Response.json(names()), Response.json(names(ultra)),
  ][n - 1] })
  for (let n=1; n<=3; n++) {
    await setImmediate()
    f.window.emit('focus')
    assert.equal(f.requests.length, n)
    assert.equal(f.commits.length, 0)
    t.mock.timers.tick(60_000)
  }
  await setImmediate()
  assert.equal(f.commits.length, 1)
  assert.equal(f.requests.length, 4)
})

test('the new label keeps hidden, renamed, deleted and default choices without modifying a fixed catalog', () => {
  const base = models(official, standard, 'gemini-4-neon', 'gemini-4-carbon')
  const edited = structuredClone(base)
  edited.models[1].name='我的线路'
  edited.models[2].hidden=true
  edited.models.pop()
  edited.defaults.text = standard
  const next = models(official, ultra, 'gemini-4-neon@ultra', 'gemini-4-carbon@ultra', count)
  const result = parsedConfig(rebase(base, edited, next))
  assert.equal(result.active.defaults.text, ultra)
  assert.equal(result.active.models.find(m => m.publicId === ultra).name, '我的线路')
  assert.deepEqual(result.active.models.map(m => m.publicId), [official,ultra,count])
  assert.ok(result.content.models.find(m => m.publicId === 'gemini-4-neon@ultra').hidden)
  assert.deepEqual(rebase(base,edited,base),edited)
  const both = rebase(base,edited,models(official,standard,ultra))
  assert.equal(both.defaults.text,standard)
  assert.equal(both.models.find(m => m.publicId === ultra).name,ultra)
  assert.equal(edited.defaults.text,standard)
  const first = catalogRelease(next)
  assert.equal(catalogRelease(next,first),first)
})
