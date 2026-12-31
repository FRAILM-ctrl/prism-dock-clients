/** Offline Prism Dock v1 fixtures use throwaway keys and inert byte strings. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, symlink, mkdir, writeFile, rename, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { attachSoftwareUpdate, updateEnabled } from '../src/software-update.mjs'
import { assertStableClientVersion, myArtHubUpdateConfiguration } from '../src/client-update-config.mjs'
import { checkRelease, stableVersion, manifestUrl } from '../src/update-release.mjs'
import { beginCheck, saveInstaller, verifiedPath } from '../src/update-storage.mjs'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64')
const bytes = Buffer.from('Synthetic update, never execute.')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const signal = new AbortController().signal
const urlFor = v => 'https://download.shenqivip.com/windows/Prism-Dock-' + v + '-windows-x64-unsigned.exe'
const data = { schema: 1, platform: 'windows-x64', version: '0.3.5', build: 305, url: urlFor('0.3.5'), size: bytes.length, sha256, notes: '更新说明' }

function envelope(payload) {
  return { payload: payload.toString('base64url'), signature: sign(null, payload, privateKey).toString('base64url') }
}

function signed(fields = {}) {
  return JSON.stringify(envelope(Buffer.from(JSON.stringify({ ...data, ...fields }, null, 2))))
}

function session(body, options) {
  return { fetch: async (_url, init) => {
    assert.equal(init.method, 'GET')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.ok(!init.headers && !init.body)
    return new Response(body, options)
  } }
}

const parse = (body, current = '0.3.4') => checkRelease(session(body), current, signal, key)

test('electron-updater has no feed or channel metadata for production and legacy preview', () => {
  for (const version of ['0.3.5', '0.1.13-beta.1']) {
    assert.deepEqual(myArtHubUpdateConfiguration(version), { publish: null, extraMetadata: {} })
  }
})

test('stable product updates reject kernel prerelease and malformed versions', () => {
  assert.equal(assertStableClientVersion('0.1.9'), '0.1.9')
  for (const version of ['0.2.1-rc.5', 'v0.1.10', '01.1.10', '', undefined]) {
    assert.throws(() => assertStableClientVersion(version), /stable product version/)
    assert.equal(stableVersion(version), false)
  }
})

test('raw signed UTF-8 payload, fixed public endpoint and numerical version precedence', async () => {
  assert.equal(manifestUrl, 'https://download.shenqivip.com/updates/v1/windows-x64.json')
  assert.equal((await parse(signed())).version, '0.3.5')
  assert.equal(await parse(signed({ build: 2147483647 }), '0.3.5'), null)
  assert.equal(await parse(signed(), '0.4.0'), null)
  for (const version of ['0.3.10', '1.0.0', '99999.99999.99999']) {
    assert.equal((await parse(signed({ version, url: urlFor(version) }), '0.3.9')).version, version)
  }
  const maximum = await parse(signed({ size: 2 ** 30, notes: '🚢'.repeat(300), build: 2147483647 }))
  assert.equal(maximum.size, 2 ** 30)
  await assert.rejects(checkRelease(session(signed()), '0.3.4', signal))
})

test('noncanonical base64url, altered signature, invalid UTF-8 and oversized streams fail closed', async () => {
  const original = JSON.parse(signed())
  const alternate = JSON.parse(signed({ notes: 'different' }))
  const invalid = Buffer.from(JSON.stringify(data))
  invalid[invalid.indexOf('更新')] = 0xff
  for (const input of [
    null, {}, { ...original, extra: true }, { ...original, payload: alternate.payload },
    { ...original, signature: original.signature + '=' }, { ...original, payload: original.payload + '\n' },
    { ...original, signature: 'A' }, envelope(invalid), envelope(Buffer.from('not JSON')),
  ]) await assert.rejects(parse(JSON.stringify(input)))
  const max = signed().padEnd(16384)
  assert.equal((await parse(max)).version, '0.3.5')
  const oversized = session(max, { headers: { 'content-length': '16385' } })
  await assert.rejects(checkRelease(oversized, '0.3.4', signal, key))
  let cancelled = false
  await assert.rejects(parse(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(max)); controller.enqueue(Buffer.from(' ')) },
    cancel() { cancelled = true },
  })))
  assert.equal(cancelled, true)
})

test('only the literal versioned HTTPS installer and bounded signed Windows fields are accepted', async () => {
  for (const url of [
    data.url + '?', data.url + '#', data.url + '?token=1', data.url + '#fragment', data.url.replace('https:', 'http:'),
    data.url.replace('com/', 'com:443/'), data.url.replace('com/', 'com.invalid/'), urlFor('0.3.6'),
    data.url.replace('windows/', 'windows/../windows/'), data.url.replace('https://', 'https://user@'),
    data.url.replace('unsigned.exe', 'unsigned.exe/'), data.url.replace('windows-x64', 'windows-arm64'),
    data.url.replace('Prism', '%50rism'), data.url + '\n',
  ]) await assert.rejects(parse(signed({ url })))
  for (const version of ['01.0.1', '1.01.1', '1.1.01', '1.1.1.1', '100000.0.0', '1.0.2-rc.1', 305, '0.3.5\n']) {
    await assert.rejects(parse(signed({ version, url: urlFor(version) })))
  }
  for (const fields of [
    { schema: '1' }, { schema: 2 }, { platform: 'android-arm64' }, { extra: 1 }, { build: 0 }, { build: '305' },
    { build: 2147483648 }, { build: 2.5 }, { size: 0 }, { size: 1.2 }, { size: 2 ** 30 + 1 },
    { sha256: sha256.toUpperCase() }, { sha256: sha256.slice(1) }, { notes: '' }, { notes: ' ' }, { notes: 'x'.repeat(301) },
  ]) await assert.rejects(parse(signed(fields)))
})

test('no redirect, partial response or substituted final URL', async () => {
  for (const status of [206, 301, 302, 307, 308, 404, 500]) {
    await assert.rejects(checkRelease(session(signed(), { status }), '0.3.4', signal, key))
  }
  const response = new Response(signed())
  Object.defineProperty(response, 'url', { value: manifestUrl + '?other' })
  await assert.rejects(checkRelease({ fetch: () => response }, '0.3.4', signal, key))
})

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'prism-update-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const release = await parse(signed())
  const progress = []
  return { root, release, signal, progress: value => progress.push(value), values: progress }
}

test('streamed installer progress, exact contents and replacement checks before Explorer', async t => {
  const request = await fixture(t)
  const saved = await saveInstaller({ ...request, session: session(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 5))
      controller.enqueue(bytes.subarray(5))
      controller.close()
    },
  })) })
  assert.deepEqual(request.values, [Math.floor(500 / bytes.length), 100])
  const path = await verifiedPath(saved, signal)
  assert.deepEqual(await readFile(path), bytes)
  if (process.platform === 'win32') {
    assert.equal(await readFile(path + ':Zone.Identifier', 'utf8'), '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=' + data.url + '\r\n')
  }
  assert.deepEqual(await readdir(saved.folder.path), [request.release.filename])
  await writeFile(path, Buffer.alloc(bytes.length))
  await assert.rejects(verifiedPath(saved, signal))
  await rename(path, path + '.old')
  await writeFile(path, bytes)
  await assert.rejects(verifiedPath(saved, signal))
})

test('short, long, wrong digest, failed status, conflicting length and interrupted downloads remove partial files', async t => {
  const request = await fixture(t)
  for (const source of [
    session(bytes.subarray(1)), session(Buffer.concat([bytes, bytes])), session(Buffer.alloc(bytes.length)),
    session(bytes, { status: 302 }), session(bytes, { headers: { 'content-length': '12' } }),
    session(new ReadableStream({ start(c) { c.enqueue(bytes) }, pull(c) { c.error(new Error('broken')) } })),
  ]) {
    await assert.rejects(saveInstaller({ ...request, session: source }))
    assert.deepEqual(await readdir(join(request.root, 'PrismDockUpdates')), [])
  }
})

test('a substituted directory is refused and files in the junction target are untouched', async t => {
  const request = await fixture(t)
  const outside = join(request.root, 'other')
  await mkdir(outside)
  const junction = join(request.root, 'PrismDockUpdates')
  await symlink(outside, junction, 'junction')
  await assert.rejects(beginCheck(request.root, 0))
  await assert.rejects(saveInstaller({ ...request, session: session(bytes) }))
  assert.deepEqual(await readdir(outside), [])
})

test('a same-name destination introduced during the transfer cannot be overwritten or selected', async t => {
  const request = await fixture(t)
  let directory
  const source = {
    async fetch() {
      const base = join(request.root, 'PrismDockUpdates')
      directory = join(base, (await readdir(base))[0])
      await writeFile(join(directory, request.release.filename), 'existing user file')
      return new Response(bytes)
    },
  }
  await assert.rejects(saveInstaller({ ...request, session: source }))
  assert.deepEqual(await readdir(directory), [request.release.filename])
  assert.equal(await readFile(join(directory, request.release.filename), 'utf8'), 'existing user file')
})

test('automatic attempts persist across restarts, manual checks bypass the interval', async t => {
  const { root } = await fixture(t)
  const interval = 21600000
  assert.equal(await beginCheck(root, interval), 0)
  assert.ok(await beginCheck(root, interval) > interval - 5000)
  assert.equal(await beginCheck(root, 0), 0)
  const old = new Date(Date.now() - interval - 10)
  await utimes(join(root, 'PrismDockUpdates', 'last-check'), old, old)
  assert.equal(await beginCheck(root, interval), 0)
})

async function workspace(t, { enabled = true, current = '0.3.4', request, choices = [] } = {}) {
  const { root, release } = await fixture(t)
  const window = new EventEmitter(), powerMonitor = new EventEmitter(), contents = new EventEmitter()
  const calls = [], prompts = [], states = [], files = [], progress = []
  let invoke
  Object.assign(contents, {
    isDestroyed: () => false,
    mainFrame: { url: 'dsh-app://app/' },
    ipc: { handle(channel, handler) { assert.equal(channel, 'prism:software-update'); invoke = handler } },
    send(channel, value) {
      assert.equal(channel, 'prism:software-update')
      states.push(value)
      contents.emit(value.phase, value)
    },
  })
  Object.assign(window, {
    webContents: contents, visible: true, focused: true,
    isVisible: () => window.visible, isMinimized: () => false, isFocused: () => window.focused,
    isDestroyed: () => false, setProgressBar: value => progress.push(value),
  })
  const transport = {
    async fetch(input, init) {
      calls.push(input)
      assert.ok([data.url, manifestUrl].includes(input))
      if (request) return request(input, init)
      return session(input === manifestUrl ? signed() : bytes).fetch(input, init)
    },
  }
  const dialog = {
    async showMessageBox(owner, options) {
      assert.equal(owner, window)
      assert.equal(options.cancelId, 0)
      assert.equal(options.defaultId, 0)
      prompts.push(options)
      const next = choices.shift()
      const response = typeof next === 'function' ? await next(window) : next
      return { response }
    },
  }
  const shell = { showItemInFolder: path => files.push(path) }
  const control = attachSoftwareUpdate({
    window, powerMonitor, openSession: async () => transport, current, enabled, key, root, shell, dialog,
  })
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const call = (...args) => invoke(event, ...args)
  t.after(async () => {
    await control.stop()
    window.emit('closed')
    assert.equal(powerMonitor.listenerCount('resume'), 0)
  })
  return { window, contents, call, invoke, event, calls, prompts, files, progress, states, root, control, powerMonitor, release }
}

test('only packaged Prism Dock x64 main processes can enable the release channel', () => {
  const app = { isPackaged: true, getName: () => 'Prism Dock', getVersion: () => '0.3.5' }
  const runtime = { platform: 'win32', arch: 'x64', env: {}, type: 'browser', argv: [] }
  assert.equal(updateEnabled({ app, runtime }), true)
  for (const change of [
    { type: 'renderer' }, { arch: 'arm64' }, { platform: 'darwin' }, { defaultApp: true },
    { argv: ['--cli'] }, { env: { NODE_TEST_CONTEXT: 'child-v8' } }, { env: { NODE_ENV: 'development' } },
  ]) assert.equal(updateEnabled({ app, runtime: { ...runtime, ...change } }), false)
  for (const change of [{ isPackaged: false }, { getName: () => 'Other' }, { getVersion: () => '0.3.5-beta' }]) {
    assert.equal(updateEnabled({ app: { ...app, ...change }, runtime }), false)
  }
  assert.equal(updateEnabled({ app, runtime, explicitProfile: true }), false)
  assert.equal(updateEnabled({ app, runtime, fixture: 'synthetic' }), false)
})

test('foreign contents, child frames, login, extra arguments, dev and hidden windows cannot start a download', async t => {
  const blocked = await workspace(t, { enabled: false })
  assert.equal((await blocked.call('read')).phase, 'disabled')
  await blocked.call('check')
  assert.deepEqual(blocked.calls, [])
  const { event, call, invoke, window, contents, calls } = await workspace(t)
  await call('read')
  for (const change of [{ sender: {} }, { senderFrame: null }, { senderFrame: { ...event.senderFrame } }]) {
    assert.equal(await invoke({ ...event, ...change }, 'read'), undefined)
    await invoke({ ...event, ...change }, 'check')
  }
  for (const target of ['file:///login.html', 'dsh-app://app.invalid/', 'dsh-app://app/untrusted', 'https://app/']) {
    contents.mainFrame.url = target
    await call('check')
  }
  contents.mainFrame.url = 'dsh-app://app/'
  await call('check', { url: data.url })
  await call({ action: 'check' })
  await call('download')
  await call('review')
  await call('reveal', 'installer.exe')
  window.visible = false
  await call('check')
  assert.deepEqual(calls, [])
})

test('startup waits for the workspace and displays a dismissible offer without a modal', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { call, contents, calls, prompts, states, window } = await workspace(t, { choices: [0] })
  t.mock.timers.tick(10000)
  assert.equal((await call('read')).current, '0.3.4')
  window.emit('focus')
  t.mock.timers.tick(5999)
  assert.deepEqual(calls, [])
  const hint = once(contents, 'available')
  t.mock.timers.tick(1)
  await hint
  assert.deepEqual(calls, [manifestUrl])
  assert.equal(prompts.length, 0)
  assert.equal(states.at(-1).show, true)
  assert.equal(states.at(-1).notes, '更新说明')
  await call('later')
  assert.equal((await call('read')).show, false)
  await call('review')
  assert.equal(prompts.length, 1)
  assert.ok(prompts[0].message.includes('0.3.5（' + bytes.length + ' B）'))
  assert.match(prompts[0].detail, /更新说明.*\n\n.*通用设置/u)
  assert.deepEqual(calls, [manifestUrl])
})

test('current version, manual bypass and concurrent clicks make only one request per check', async t => {
  const { call, calls, prompts } = await workspace(t, { current: '0.3.5' })
  await call('read')
  await Promise.all([call('check'), call('check'), call('review')])
  assert.deepEqual(calls, [manifestUrl])
  assert.equal((await call('read')).phase, 'latest')
  await call('check')
  assert.deepEqual(calls, [manifestUrl, manifestUrl])
  assert.deepEqual(prompts, [])
})

test('a manual click joins an in-flight automatic check and gets interactive results', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers(), response = Promise.withResolvers()
  const { call, prompts, calls } = await workspace(t, {
    choices: [0], request() { started.resolve(); return response.promise },
  })
  await call('read')
  t.mock.timers.tick(6000)
  await started.promise
  const pending = call('check')
  assert.equal((await call('read')).phase, 'checking')
  response.resolve(new Response(signed()))
  await pending
  assert.deepEqual(calls, [manifestUrl])
  assert.equal(prompts.length, 1)
  assert.equal((await call('read')).show, false)
})

test('download consent and separate Explorer consent never run an installer', async t => {
  const { call, calls, prompts, files, states, progress, release } = await workspace(t, { choices: [0, 1, 0, 1] })
  await call('read')
  await call('check')
  assert.deepEqual(calls, [manifestUrl])
  assert.equal((await call('read')).show, false)
  await call('review', data.url)
  assert.equal(prompts.length, 1)
  await call('review')
  assert.deepEqual(calls, [manifestUrl, data.url])
  assert.deepEqual(prompts[1].buttons, ['稍后', '确认下载'])
  assert.deepEqual(progress, [0, 1, -1])
  assert.deepEqual(files, [])
  assert.equal((await call('read')).phase, 'ready')
  assert.ok(states.every(state => !('url' in state || 'path' in state || 'sha256' in state)))
  await call('reveal')
  assert.deepEqual(files, [])
  assert.match(prompts[2].detail, /未做 Windows 数字签名.*自行双击/)
  assert.deepEqual(prompts[2].buttons, ['稍后', '在文件夹中显示'])
  await call('reveal')
  assert.equal(files.length, 1)
  assert.ok(files[0].endsWith(release.filename))
  assert.deepEqual(await readFile(files[0]), bytes)
  await call('check')
  assert.deepEqual(calls, [manifestUrl, data.url, manifestUrl])
  assert.equal((await call('read')).phase, 'ready')
})

test('loss of focus before consent, cancellation and closed dialogs never authorize a GET', async t => {
  const { call, calls, window } = await workspace(t, { choices: [undefined, -1, owner => { owner.focused = false; return 1 }] })
  await call('read')
  await call('check')
  await call('review')
  await call('review')
  assert.equal(window.focused, false)
  await call('review')
  assert.deepEqual(calls, [manifestUrl])
})

test('download errors surface with no leaked local details or automatic retry', async t => {
  const { call, calls, files, progress, root } = await workspace(t, {
    choices: [1], request: input => new Response(input === manifestUrl ? signed() : Buffer.alloc(bytes.length)),
  })
  await call('read')
  await call('check')
  assert.deepEqual(await call('read'), { current: '0.3.4', phase: 'integrityFailed', show: true })
  assert.deepEqual(await readdir(join(root, 'PrismDockUpdates')), ['last-check'])
  assert.equal(progress.at(-1), -1)
  await call('reveal')
  assert.deepEqual(files, [])
  assert.deepEqual(calls, [manifestUrl, data.url])
})

test('a replaced installer is never revealed even after a second confirmation', async t => {
  const { call, files, root, release } = await workspace(t, { choices: [1, 1] })
  await call('read')
  await call('check')
  const path = join(root, 'PrismDockUpdates')
  const folder = (await readdir(path)).find(name => name.startsWith('windows-'))
  await writeFile(join(path, folder, release.filename), Buffer.alloc(bytes.length))
  await call('reveal')
  assert.equal((await call('read')).phase, 'integrityFailed')
  assert.deepEqual(files, [])
})

test('manual rejection of a foreign release is distinguished from a network outage', async t => {
  const { call, prompts, calls } = await workspace(t, { request: () => new Response(signed({ platform: 'android-arm64' })) })
  await call('read')
  await call('check')
  assert.equal((await call('read')).phase, 'manifestFailed')
  assert.deepEqual(prompts, [])
  assert.deepEqual(calls, [manifestUrl])
})

test('manual failure is visible, background failure is silent, and restored windows honor the saved interval', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const done = new EventEmitter()
  const { call, calls, window, root, states, powerMonitor } = await workspace(t, {
    request() { done.emit('get'); throw new Error('test network is unavailable') },
  })
  await call('read')
  window.visible = false
  t.mock.timers.tick(6000)
  assert.equal(calls.length, 0)
  const first = once(done, 'get')
  window.visible = true
  window.emit('show')
  await first
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(states, [])
  await call('check')
  assert.equal((await call('read')).phase, 'checkFailed')
  assert.equal(calls.length, 2)
  const old = new Date(Date.now() - 21610000)
  await utimes(join(root, 'PrismDockUpdates', 'last-check'), old, old)
  const next = once(done, 'get')
  powerMonitor.emit('resume')
  await next
  assert.equal(calls.length, 3)
})

for (const operation of ['cancel', 'stop']) {
  test(operation + ' aborts a stalled stream, drains file cleanup and clears progress', { timeout: 5000 }, async t => {
    const started = Promise.withResolvers()
    const { call, root, control, progress, files } = await workspace(t, {
      choices: [1],
      request(input, { signal }) {
        if (input === manifestUrl) return new Response(signed())
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0, 3))
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
            started.resolve()
          },
        }))
      },
    })
    await call('read')
    const pending = call('check')
    await started.promise
    if (operation === 'cancel') await call('cancel')
    else await control.stop()
    await pending
    assert.deepEqual(await readdir(join(root, 'PrismDockUpdates')), ['last-check'])
    assert.equal(progress.at(-1), -1)
    assert.deepEqual(files, [])
    if (operation === 'cancel') assert.equal((await call('read')).phase, 'cancelled')
  })
}
