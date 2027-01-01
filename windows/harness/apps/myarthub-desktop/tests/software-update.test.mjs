/** Offline workspace transitions using disposable signed releases and in-memory responses. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attachSoftwareUpdate } from '../src/software-update.mjs'
import { manifestUrl } from '../src/update-release.mjs'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')
function manifest(version = '0.3.6') {
  const payload = Buffer.from(JSON.stringify({
    schema: 1, platform: 'windows-x64', version, build: 306, notes: 'Offline update',
    url: 'https://download.shenqivip.com/windows/Prism-Dock-' + version + '-windows-x64-unsigned.exe',
    size: 4, sha256: createHash('sha256').update('test').digest('hex'),
  }))
  return Response.json({ payload: payload.toString('base64url'), signature: sign(null, payload, privateKey).toString('base64url') })
}

async function workspace(t, fetch) {
  const root = await mkdtemp(join(tmpdir(), 'prism-update-workspace-'))
  const contents = new EventEmitter(), window = new EventEmitter()
  let invoke, prompts = 0
  Object.assign(contents, {
    mainFrame: { url: 'dsh-app://app/' }, isDestroyed: () => false,
    ipc: { handle(_channel, handler) { invoke = handler } },
    send(_channel, state) { contents.emit(state.phase, state) },
  })
  Object.assign(window, {
    webContents: contents, isDestroyed: () => false, isMinimized: () => false,
    isVisible: () => true, isFocused: () => true, setProgressBar() {},
  })
  const control = attachSoftwareUpdate({
    window, root, current: '0.3.5', enabled: true, key, powerMonitor: new EventEmitter(),
    openSession: async () => ({ fetch }),
    dialog: { async showMessageBox() { prompts++; return { response: 1 } } },
  })
  t.after(async () => {
    await control.stop()
    window.emit('closed')
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const call = action => invoke({ sender: contents, senderFrame: contents.mainFrame }, action)
  await call('read')
  return { contents, call, folder: join(root, 'PrismDockUpdates'), prompts: () => prompts }
}

async function refreshWhileDismissing(t, version) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const refresh = Promise.withResolvers(), started = Promise.withResolvers()
  const requests = []
  const h = await workspace(t, url => {
    requests.push(url)
    if (requests.length === 1) return manifest()
    started.resolve()
    return refresh.promise
  })
  const first = once(h.contents, 'available')
  t.mock.timers.tick(6000)
  await first
  assert.equal((await h.call('read')).show, true)
  const past = new Date(Date.now() - 7 * 3_600_000)
  await utimes(join(h.folder, 'last-check'), past, past)
  t.mock.timers.tick(6 * 3_600_000)
  await started.promise
  await h.call('later')
  assert.equal((await h.call('read')).show, false)
  const refreshed = once(h.contents, 'available')
  refresh.resolve(manifest(version))
  await refreshed
  assert.deepEqual(requests, [manifestUrl, manifestUrl])
  assert.equal(h.prompts(), 0)
  return h.call('read')
}

test('Later stays effective when an in-flight background refresh returns the same offer', { timeout: 5000 }, async t => {
  const state = await refreshWhileDismissing(t, '0.3.6')
  assert.equal(state.show, false)
})

test('Later does not silence a different version found during that refresh', { timeout: 5000 }, async t => {
  const state = await refreshWhileDismissing(t, '0.3.7')
  assert.equal(state.version, '0.3.7')
  assert.equal(state.show, true)
})

test('a new workspace waits for a cancelled download to drain before binding its update controls', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  let checks = 0
  const h = await workspace(t, async (url, { signal }) => {
    if (url === manifestUrl) {
      if (++checks === 1) return manifest()
      throw new Error('offline')
    }
    started.resolve(signal)
    await finish.promise
    signal.throwIfAborted()
    return new Response('test')
  })
  const checking = h.call('check')
  const signal = await started.promise
  await h.call('cancel')
  assert.equal(signal.aborted, true)
  h.contents.mainFrame = { url: 'dsh-app://app/' }
  h.contents.emit('did-navigate')
  const obsolete = h.call('read')
  h.contents.mainFrame = { url: 'dsh-app://app/' }
  h.contents.emit('did-navigate')
  const next = h.call('read')
  finish.resolve()
  await checking
  assert.equal(await obsolete, undefined)
  assert.deepEqual(await next, { current: '0.3.5', phase: 'idle' })
  assert.deepEqual(await readdir(h.folder), ['last-check'])
  await h.call('check')
  assert.equal(checks, 2)
  assert.deepEqual(await h.call('read'), { current: '0.3.5', phase: 'checkFailed', show: false })
  assert.equal(h.prompts(), 1)
})
