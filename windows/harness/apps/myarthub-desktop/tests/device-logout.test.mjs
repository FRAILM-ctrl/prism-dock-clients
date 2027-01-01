import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempDisposable, readFile } from 'node:fs/promises'
import { createDevice, deviceId } from '../src/client-gateway.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { AccountVault, pendingNotice } from '../src/vault.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'

const fixture = async t => {
  const temp = await mkdtempDisposable(join(tmpdir(), 'prism-dormant-'))
  t.after(() => temp.remove())
  const records = new Map()
  let serial = 0
  // Synthetic safeStorage; never touches the user's Windows account data.
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString: value => {
      const handle = 'mock-' + ++serial
      records.set(handle, value)
      return Buffer.from(handle)
    },
    decryptString: bytes => records.get(bytes.toString()),
  }
  const open = () => new AccountVault(join(temp.path, 'account.enc'), protection)
  const device = (userId, origin = sites[0]) => {
    const key = createDevice()
    return siteIdentity(origin, deviceId(key), userId, 2000000000000, key)
  }
  return { open, device }
}

test('confirmed sign-out persists just a dormant protected device and never auto-signs in', async t => {
  const { open, device } = await fixture(t)
  const vault = open(), a = device(7)
  await vault.save(a)
  let calls = 0
  const transport = async (url, options) => {
    calls++
    assert.equal(await open().load(), null)
    assert.equal(url, a.origin + '/client-gateway/windows/api/desktop/deactivate')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body, '{}')
    assert.deepEqual(Object.keys(options.headers).sort(), ['content-type','dpop'])
    const proof = inspectProof(options.headers.dpop)
    assert.equal(proof.id, a.credential)
    assert.equal(proof.htu, url)
    return new Response(null, { status: 204 })
  }
  assert.equal(await vault.suspend(a, transport), true)
  assert.equal(await open().load(), null)
  assert.equal(await open().finishSignOut(transport), true)
  assert.equal(calls, 1)
  assert.equal((await readFile(vault.filename)).includes(a.devicePrivate), false)
  const [parked] = await open().dormant(a.origin)
  assert.equal(parked.credential, a.credential)
  assert.equal(parked.expiresAt, undefined)
  assert.deepEqual(await open().dormant(sites[1]), [])
  await open().save(a)
  assert.deepEqual(await open().load(), a)
  assert.deepEqual(await open().dormant(a.origin), [])
})

test('a failed or ambiguous deactivation locks locally and requires acknowledgement before reauthorization', async t => {
  const { open, device } = await fixture(t)
  const a = device(7)
  await open().save(a)
  assert.equal(await open().suspend(a, async () => { throw new Error('offline') }), false)
  assert.equal(await open().load(), null)
  await assert.rejects(open().dormant(a.origin), { message: pendingNotice })
  assert.equal(await open().finishSignOut(async () => new Response('login page')), false)
  await assert.rejects(open().save(a), { message: pendingNotice })
  assert.equal(await open().finishSignOut(async () => new Response(null, { status: 204 })), true)
  assert.equal((await open().dormant(a.origin))[0].credential, a.credential)
})

test('switching accounts preserves independent dormant identities, not personal keys', async t => {
  const { open, device } = await fixture(t)
  const a = device(7), b = device(9)
  for (const value of [a, b]) {
    await open().save(value)
    assert.equal(await open().suspend(value, async () => new Response(null,{ status: 204 })), true)
  }
  const ordinary = siteIdentity(a.origin, 'sk-test-ordinary')
  await open().save(ordinary)
  await open().clear()
  assert.equal(await open().load(), null)
  const waiting = await open().dormant(a.origin)
  assert.deepEqual(waiting.map(x => x.credential), [a.credential, b.credential])
  await open().save(a)
  await assert.rejects(open().suspend(b, () => assert.fail('wrong target')), /账号状态/)
  assert.deepEqual(await open().load(), a)
  assert.deepEqual((await open().dormant(a.origin)).map(x => x.userId), [9])
})

test('a failed local save after browser approval withdraws only that grant or states that confirmation is missing', async t => {
  const { open, device } = await fixture(t)
  const a = device(7), vault = open()
  vault.writeState = async () => { throw new Error('synthetic disk error') }
  let attempts = 0
  await assert.rejects(vault.cancelLogin(a, async (url, options) => {
    attempts++
    assert.equal(url, a.origin + '/client-gateway/windows/api/desktop/deactivate')
    assert.equal(inspectProof(options.headers.dpop).id, a.credential)
    return new Response(null, { status: 204 })
  }), /已停用.*保护存储/)
  assert.equal(attempts, 1)
  await assert.rejects(vault.cancelLogin(a, async () => new Response(null, { status: 503 })), /尚未确认停用/)
  assert.equal(await open().load(), null)
})

const oldRoute = () => new Response('404 page not found\n', {
  status: 404, headers: { 'cache-control': 'private, no-store', 'content-type': 'text/plain; charset=utf-8' },
})

test('only an explicit local acknowledgement can clear a manual old-site stop, never a generic failure', async t => {
  const { open, device } = await fixture(t)
  const a = device(7)
  await open().save(a)
  assert.equal(await open().suspend(a, oldRoute), false)
  assert.equal(await open().load(), null)
  let prompts = 0
  const confirm = async site => { prompts++; assert.equal(site, a.origin); return true }
  for (const response of [new Response(null, { status: 404 }), new Response('login'), new Response(null, { status: 503 }),
    new Response('not here', { status: 404, headers: { 'cache-control': 'private, no-store' } })]) {
    assert.equal(await open().finishSignOut(async () => response, undefined, confirm), false)
  }
  assert.equal(prompts, 0)
  assert.equal(await open().finishSignOut(oldRoute, undefined, async () => false), false)
  await assert.rejects(open().dormant(a.origin), { message: pendingNotice })
  const cancel = new AbortController()
  assert.equal(await open().finishSignOut(oldRoute, cancel.signal, async () => { cancel.abort(); return true }), false)
  assert.equal(await open().finishSignOut(oldRoute, undefined, confirm), true)
  assert.equal(prompts, 1)
  assert.equal(await open().load(), null)
  assert.equal((await open().dormant(a.origin))[0].credential, a.credential)
})

test('an active 0.3.5 record remains usable, then becomes dormant without losing its device on restart', async t => {
  const { open, device } = await fixture(t)
  const a = device(11)
  const { writeFile } = await import('node:fs/promises')
  const vault = open()
  await writeFile(vault.filename, vault.protection.encryptString(JSON.stringify(a)))
  assert.deepEqual(await open().load(), a)
  assert.equal(await open().suspend(a, async () => new Response(null, { status: 204 })), true)
  assert.equal(await open().load(), null)
  assert.equal((await open().dormant(a.origin))[0].credential, a.credential)
})
