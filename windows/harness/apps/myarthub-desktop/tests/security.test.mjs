import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBroker } from '../src/broker.mjs'
import { gatewayFetch } from '../src/client-gateway.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { AccountVault } from '../src/vault.mjs'
import { mergeProfile, ensureOwnedPluginLink } from '../src/profile.mjs'
import { checksum, OfficialConfigStore, validateRelease } from '../src/config.mjs'

const credential = 'sk-' + 'a'.repeat(16)
const account = siteIdentity(sites[0], credential)
const content = { schemaVersion: 1, minimumClientVersion: '0.1.0', defaults: { text: 'fixture-text', image: 'fixture-image' }, models: [
  { publicId: 'fixture-text', name: 'Text', kind: 'text', protocol: 'responses', capabilities: { tools: true, vision: false }, adapter: { contextWindow: 8192, maxOutputTokens: 256 } },
  { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['auto'] } },
] }
const release = { version: 1, schemaVersion: 1, minimumClientVersion: '0.1.0', content, checksum: checksum(content), note: 'Synthetic fixture' }
test('local broker preserves raw SSE and sends the desktop credential only to the fixed origin', async () => {
  const calls = []
  const broker = await createBroker(account.origin, account, gatewayFetch(account, async (url, init) => {
    calls.push({ url: String(url), init }); return new Response('data: {"extension":1}\r\n\r\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'private=supplier' } })
  }))
  try {
    for (const path of ['/v1/../api/me', '/v1/images/generations', '/v1/responses?url=https://third.test'])
      assert.equal((await fetch(broker.origin + path, { method: 'POST' })).status, 403)
    const raw = '{ "model":"fixture-text", "extension":{"raw":true}, "tools":[{"custom":1}] }'
    const response = await fetch(broker.origin + '/v1/responses', { method: 'POST', body: raw,
      headers: { authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch, 'content-type': 'application/json' } })
    assert.equal(await response.text(), 'data: {"extension":1}\r\n\r\ndata: [DONE]\n\n')
    assert.equal(response.headers.get('set-cookie'), null)
    assert.equal(calls.length, 1); assert.equal(calls[0].url, account.origin + '/client-gateway/windows/v1/responses')
    assert.equal(calls[0].init.body.toString(), raw); assert.equal(calls[0].init.headers.authorization, 'Bearer ' + credential)
    assert.equal(calls[0].init.redirect, 'error')
    assert.equal((await fetch(broker.origin + '/v1/responses', { method: 'POST', headers: { authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': 'other-account' } })).status, 403)
    assert.equal(calls.length, 1)
  } finally { await broker.close() }
})
test('Gemini SDK local authentication relays generation and streaming with native usage', async () => {
  const calls = []
  const usage = '{"usageMetadata":{"cachedContentTokenCount":4096}}'
  const broker = await createBroker(account.origin, account, gatewayFetch(account, async (url, init) => {
    calls.push({ url: String(url), init })
    const stream = new URL(url).search === '?alt=sse'
    return new Response(stream ? `data: ${usage}\n\n` : usage, {
      headers: { 'content-type': stream ? 'text/event-stream' : 'application/json', 'x-oneapi-request-id': 'fixture-id' },
    })
  }))
  try {
    const base = '/v1beta/models/gemini-4-argon-cursor:'
    const raw = '{ "contents": [{"role":"user","parts":[{"text":"hello"}]}] }'
    const headers = { 'x-goog-api-key': broker.access, 'x-myarthub-epoch': broker.epoch, 'content-type': 'application/json' }
    for (const action of ['generateContent', 'streamGenerateContent?alt=sse']) {
      const response = await fetch(broker.origin + base + action, { method: 'POST', body: raw, headers })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('x-oneapi-request-id'), 'fixture-id')
      assert.equal(await response.text(), action.startsWith('stream') ? `data: ${usage}\n\n` : usage)
      assert.equal(calls.at(-1).url, account.origin + '/client-gateway/windows' + base + action)
      assert.equal(calls.at(-1).init.body.toString(), raw)
      assert.equal(calls.at(-1).init.headers.authorization, 'Bearer ' + credential)
      assert.equal(calls.at(-1).init.headers['x-goog-api-key'], undefined)
    }
    assert.equal((await fetch(broker.origin + base + 'generateContent', { method: 'POST',
      headers: { ...headers, 'x-myarthub-epoch': 'other-account' } })).status, 403)
    assert.equal((await fetch(broker.origin + base + 'countTokens', { method: 'POST', headers })).status, 400)
    assert.equal(calls.length, 2)
  } finally { await broker.close() }
})

test('Gemini config requires the compatible desktop version', () => {
  const next = { ...content, minimumClientVersion: '0.2.3', models: [...content.models, {
    ...content.models[0], publicId: 'gemini-4-argon-cursor', protocol: 'gemini',
  }] }
  const candidate = { ...release, content: next, minimumClientVersion: '0.2.3', checksum: checksum(next) }
  assert.equal(validateRelease(candidate, '0.2.3').content.models.at(-1).protocol, 'gemini')
  assert.throws(() => validateRelease(candidate, '0.2.2'))
})

test('local transport failure makes exactly one upstream attempt', async () => {
  let attempts = 0
  const broker = await createBroker('https://myarthub.test', { credential }, async () => { attempts++; throw new Error('unknown') })
  try {
    const response = await fetch(broker.origin + '/v1/messages', { method: 'POST', body: '{}',
      headers: { authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch } })
    assert.equal(response.status, 502); assert.equal(attempts, 1)
  } finally { await broker.close() }
})
test('Messages SDK local x-api-key is translated to a desktop bearer only at the fixed service origin', async () => {
  let forwarded
  const broker = await createBroker('https://myarthub.test', { credential }, async (_url, init) => { forwarded = init; return new Response('{}') })
  try {
    assert.equal((await fetch(broker.origin + '/v1/messages', { method: 'POST', body: '{}', headers: {
      'x-api-key': broker.access, 'x-myarthub-epoch': broker.epoch, 'anthropic-version': '2023-06-01',
    } })).status, 200)
    assert.equal(forwarded.headers.authorization, 'Bearer ' + credential)
    assert.equal(forwarded.headers['x-api-key'], undefined)
  } finally { await broker.close() }
})
test('a user-requested continuation after restart is forwarded despite a legacy unknown receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-text-ledger-'))
  let attempts = 0
  const transport = async () => {
    attempts++
    if (attempts === 1) throw new Error('submission unknown')
    return new Response('continued')
  }
  let broker = await createBroker('https://myarthub.test', { credential }, transport, root)
  const requestId = 'c'.repeat(64)
  const invoke = () => fetch(broker.origin + '/v1/responses', { method: 'POST', body: '{}', headers: {
    authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch, 'x-myarthub-request-id': requestId,
  } })
  assert.equal((await invoke()).status, 502); await broker.close()
  const legacyPath = join(root, requestId + '.json')
  const legacy = '{"state":"submitting","path":"/v1/responses","fingerprint":"previous-version"}'
  await writeFile(legacyPath, legacy)
  // Older callers supplied this fourth argument; old account files must no longer control text requests.
  broker = await createBroker('https://myarthub.test', { credential }, transport, root)
  try {
    const response = await invoke()
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'continued')
    assert.equal(attempts, 2)
    assert.equal(await readFile(legacyPath, 'utf8'), legacy)
  } finally { await broker.close() }
})
test('explicit text requests reach the provider instead of replaying a cached response', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-text-replay-'))
  let attempts = 0
  const transport = async () => {
    attempts++
    return new Response(`event: response.completed\ndata: {"type":"response.completed","attempt":${attempts}}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }
  const broker = await createBroker('https://myarthub.test', { credential }, transport, root)
  const invoke = () => fetch(broker.origin + '/v1/responses', { method: 'POST', body: '{}', headers: {
    authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch, 'x-myarthub-request-id': 'd'.repeat(64),
  } })
  try {
    assert.match(await (await invoke()).text(), /"attempt":1/)
    assert.match(await (await invoke()).text(), /"attempt":2/)
    assert.equal(attempts, 2)
  } finally { await broker.close() }
})
test('a subtask notice after a transport failure is forwarded even with a legacy operation header', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-text-notice-'))
  const bodies = []
  const broker = await createBroker('https://myarthub.test', { credential }, async (_url, init) => {
    bodies.push(init.body.toString())
    if (bodies.length === 1) throw new Error('terminated')
    return new Response('continued after notice')
  }, root)
  const invoke = body => fetch(broker.origin + '/v1/responses', { method: 'POST', body, headers: {
    authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch, 'x-myarthub-request-id': 'e'.repeat(64),
  } })
  try {
    assert.equal((await invoke('{"input":"original task"}')).status, 502)
    const response = await invoke('{"input":"original task","notice":"subtask settled"}')
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'continued after notice')
    assert.deepEqual(bodies, ['{"input":"original task"}', '{"input":"original task","notice":"subtask settled"}'])
  } finally { await broker.close() }
})
test('protected storage keeps the credential out of ordinary files and refuses unavailable encryption', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-vault-'))
  const protection = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value).map(byte => byte ^ 0x55), decryptString: bytes => Buffer.from(bytes).map(byte => byte ^ 0x55).toString() }
  const vault = new AccountVault(join(root, 'account.enc'), protection)
  const value = siteIdentity(sites[0], credential, 31, 4070908800000)
  await vault.save(value); assert.deepEqual(await vault.load(), value)
  assert.equal((await readFile(vault.filename)).includes(Buffer.from(credential)), false)
  protection.isEncryptionAvailable = () => false
  await assert.rejects(vault.save(value)); assert.deepEqual(await vault.load(), value)
  await vault.clear(); assert.equal(await vault.load(), null)
})
test('official configuration rejects corruption, code, alternate endpoints and incompatible versions without replacing the last usable release', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-config-'))
  const store = new OfficialConfigStore(join(root, 'official.json'), '0.1.0')
  await store.apply(release)
  await assert.rejects(store.apply({ ...release, version: 2, checksum: '0'.repeat(64) }))
  assert.equal(store.current.version, 1)
  assert.throws(() => validateRelease({ ...release, content: { ...content, endpoint: 'https://third.test', script: 'execute()' } }, '0.1.0'))
  const future = { ...content, minimumClientVersion: '2.0.0' }
  await assert.rejects(store.apply({ ...release, version: 2, minimumClientVersion: '2.0.0', content: future, checksum: checksum(future) }))
  assert.equal(JSON.parse(await readFile(store.filename, 'utf8')).version, 1)
})
test('the supported reasoning subset does not require unsupported none/minimal choices', () => {
  const scoped = structuredClone(content)
  scoped.models[0].adapter.reasoningEfforts = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
  const candidate = { ...release, content: scoped, checksum: checksum(scoped) }
  assert.deepEqual(validateRelease(candidate, '0.1.0').content.models[0].adapter.reasoningEfforts, scoped.models[0].adapter.reasoningEfforts)
})
test('login assembly preserves user-installed third-party plugins and bundle selection', () => {
  const current = { name: 'personal-profile', dependencies: { 'personal-plugin': '1.2.3' },
    dsh: { profile: { bundles: ['personal-bundle'], custom: 'preserved' } } }
  const merged = mergeProfile(current, 'C:/distribution/plugin')
  assert.equal(merged.dependencies['personal-plugin'], '1.2.3')
  assert.equal(merged.dsh.profile.custom, 'preserved')
  assert.ok(merged.dsh.profile.bundles.includes('personal-bundle'))
  assert.deepEqual(current.dsh.profile.bundles, ['personal-bundle'])
})
test('relocating the distribution refreshes only the owned plugin link and preserves user plugin files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-profile-relocation-'))
  const first = join(root, 'first'), second = join(root, 'second'), profile = join(root, 'profile')
  await mkdir(first); await mkdir(second)
  await writeFile(join(first, 'marker'), 'first'); await writeFile(join(second, 'marker'), 'second')
  await ensureOwnedPluginLink(profile, first)
  await ensureOwnedPluginLink(profile, second)
  assert.equal(await readFile(join(profile, 'node_modules', '@myarthub', 'desktop-plugin', 'marker'), 'utf8'), 'second')
  assert.equal(await readFile(join(first, 'marker'), 'utf8'), 'first')
})
