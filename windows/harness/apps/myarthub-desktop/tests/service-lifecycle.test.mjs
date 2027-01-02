import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import vm from 'node:vm'
import { build } from 'esbuild'
import { resolveAccountContext } from '../src/account-paths.mjs'
import { imageQuotaDay } from '../src/image-ledger.mjs'
import * as workflow from '../src/image-workflow.mjs'
import { saveOwnedImage } from '../src/image-save.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { productIdentity } from '../src/product-identity.mjs'
import { createDevice, deviceId } from '../src/client-gateway.mjs'
import { AccountVault } from '../src/vault.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'
import { validateRelease } from '../src/config.mjs'
import metadata from '../package.json' with { type: 'json' }

const dependency = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../../../', import.meta.url))

const catalog = { data: [
  { id: 'gpt-4o', supported_endpoint_types: ['openai'] },
  { id: 'gpt-image-2', supported_endpoint_types: ['image-generation'] },
] }
const modelPath = '/client-gateway/windows/v1/models'
function workspace() {
  const parent = new EventEmitter()
  parent.isDestroyed = () => false
  parent.webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} })
  return parent
}

class ReviewWindow extends EventEmitter {
  visible = false
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(), setWindowOpenHandler() {},
    send: (channel, summary) => {
      assert.equal(channel, 'pd-studio:summary')
      this.summary = summary
    },
  })
  async loadFile(path) {
    this.webContents.mainFrame = { url: pathToFileURL(path).href }
    this.review('ready')
  }
  review(action) {
    const sender = this.webContents
    sender.ipc.emit('pd-studio:review', { sender, senderFrame: sender.mainFrame }, action)
  }
  show() { this.visible = true }
  isVisible() { return this.visible }
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true; this.visible = false; this.emit('closed') }
}

const official = JSON.parse(await fs.readFile(new URL('../resources/official-models.json', import.meta.url), 'utf8'))
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/services.mjs', import.meta.url))],
  bundle: true, write: false, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'silent',
  plugins: [{
    name: 'services-external-fixtures',
    setup(builder) {
      builder.onLoad({ filter: /[/\\]plugin\.mjs$/ }, () => ({ contents: 'export function providerProfiles() { return new Map() }', loader: 'js' }))
      builder.onLoad({ filter: /[/\\]broker\.mjs$/ }, () => ({ contents: 'export async function createBroker(origin, account, send, {media}) { return Object.assign(globalThis.fixtureBroker,{media}) }', loader: 'js' }))
      builder.onResolve({ filter: /^\.\/image-(workflow|save)\.mjs$/ }, ({ path }) => ({ path, external: true }))
    },
  }],
})

async function fixture(t, { recovery, approval = false, cached = false, legacySave = false, pending = false,
  readModels, videoDialog, onCatalogUnavailable, brokenCache = false, initialFiles = {}, deviceExit } = {}) {
  const temp = await fs.mkdtempDisposable(join(tmpdir(), 'prism-services-'))
  t.after(() => temp.remove())
  const directory = temp.path
  const device = deviceExit && createDevice()
  const account = device
    ? siteIdentity(sites[0], deviceId(device), 35, Date.now() + 600_000_000, device)
    : siteIdentity(sites[0], 'sk-local-service-fixture')
  const protection = new Map()
  const vault = device && new AccountVault(join(directory, 'test-only.enc'), {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const id = String(protection.size)
      protection.set(id, text)
      return Buffer.from(id)
    },
    decryptString: value => protection.get(value.toString()),
  })
  if (vault) await vault.save(account)
  const context = resolveAccountContext(directory, account.account.id)
  const operations = join(context.directory, 'operations')
  await fs.mkdir(operations, { recursive: true })
  for (const [file, contents] of Object.entries(initialFiles)) await fs.writeFile(join(context.directory, file), contents)
  const record = { operationId: 'original-operation', accountId: account.account.id, sessionId: 'fixture-session',
    taskId: 'original-task', createdAt: '2026-10-19T00:00:00Z',
    ...(recovery || pending ? { phase: 'task-pending', state: 'queued' }
      : { phase: 'task-settled', state: 'succeeded', assetIds: ['original-asset'] }) }
  const filename = join(operations, 'a'.repeat(64) + '.json')
  await fs.writeFile(filename, JSON.stringify(record))
  const writing = Promise.withResolvers(), release = Promise.withResolvers(), dialogOpened = Promise.withResolvers(), dialogResult = Promise.withResolvers()
  const approvalOpened = Promise.withResolvers(), approvalResult = Promise.withResolvers(), approvalAborted = Promise.withResolvers()
  const events = [], requests = [], legacyRequests = []
  const review = Promise.withResolvers()
  const configFile = join(context.directory, 'official-models.json')
  if (cached || approval) await fs.writeFile(configFile, JSON.stringify(official))
  if (brokenCache) await fs.writeFile(configFile, '{broken')
  if (approval) {
    const day = imageQuotaDay()
    await fs.writeFile(join(context.directory, 'image-quota-v1.json'), JSON.stringify({ version: 1, accountId: account.account.id, migrationDay: day,
      days: { [day]: { allowance: 100, entries: { previous: { batchId: 'previous', status: 'succeeded', assetIds: Array.from({ length: 100 }, (_, index) => 'spent-' + index) } } } } }))
  }
  let blocked = false
  const files = {
    ...fs,
    writeFile: async (file, ...args) => {
      if (recovery && !blocked && file === filename + '.new') {
        blocked = true; writing.resolve(); await release.promise
      }
      return fs.writeFile(file, ...args)
    },
    rename: async (from, to) => {
      await fs.rename(from, to)
      if (String(to).startsWith(operations + sep)) events.push('receipt-committed')
    },
  }
  const transport = async (input, options) => {
    const url = new URL(input)
    requests.push({ path: url.pathname, method: options.method })
    assert.equal(url.origin, account.origin)
    assert.equal(url.search, '')
    assert.equal(options.redirect, 'error')
    if (device) {
      const signature = inspectProof(options.headers.dpop)
      assert.equal(signature.id, account.credential)
      assert.equal(signature.htu, url.href)
      assert.equal(signature.htm, options.method)
      if (url.pathname === '/client-gateway/windows/api/desktop/deactivate') {
        assert.equal(options.method, 'POST')
        assert.equal(options.headers.authorization, undefined)
        assert.equal(await vault.load(), null)
        events.push('deactivate')
        if (deviceExit === 'offline') throw new Error('offline')
        return new Response(null, { status: 204 })
      }
      assert.equal(options.headers.authorization, 'DPoP ' + account.credential)
    } else assert.equal(options.headers.authorization, 'Bearer ' + account.credential)
    assert.equal(options.method, 'GET')
    if (url.pathname === modelPath) return readModels ? readModels(options.signal) : Response.json(catalog)
    throw new Error('Unexpected gateway request')
  }

  // Prism only forwards /v1/. Supply historical replies to the legacy workflow
  // itself, leaving the service's gateway checks and shutdown ownership intact.
  const background = Promise.withResolvers()
  const legacyRequest = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    legacyRequests.push({ path, method })
    if (approval && path === '/api/desktop/quotes' && method === 'POST') {
      return Response.json({ quote: { id: 'fixture-quote', maximumCny: '0.20', parameters: JSON.parse(options.body).parameters } })
    }
    if (recovery && path === '/api/desktop/tasks/by-operation/original-operation' && method === 'GET') {
      return Response.json({ task: { id: 'original-task', state: 'succeeded', assets: [{ id: 'original-asset' }] } })
    }
    throw new Error('Unexpected legacy image request')
  }
  const legacyWorkflow = {
    ...workflow,
    recoverImageRecords(records, deps) {
      const source = recovery === 'background-recovery' ? { ...deps, request: legacyRequest } : deps
      const job = workflow.recoverImageRecords(records, source)
      background.resolve(job)
      return job
    },
    recoverImageRecord(record, deps) {
      return workflow.recoverImageRecord(record, recovery ? { ...deps, request: legacyRequest } : deps)
    },
    runImageOperation(value, human, deps) {
      return workflow.runImageOperation(value, human, { ...deps, request: legacyRequest })
    },
  }
  const module = { exports: {} }
  const sandbox = {
    module, exports: module.exports,
    require: name => {
      if (name === 'node:fs/promises') return files
      if (videoDialog && name === 'node:child_process') return {
        execFile(executable, args, options, callback) {
          assert.match(executable,/ffprobe\.exe$/)
          callback(null,{stdout:JSON.stringify({format:{duration:'1'},streams:[{codec_type:'video',width:80,height:48}]})})
        },
      }
      if (name === './image-workflow.mjs') return recovery || approval ? legacyWorkflow : workflow
      if (name === './image-save.mjs') return {
        saveOwnedImage(value, deps) {
          if (!legacySave) return saveOwnedImage(value, deps)
          return saveOwnedImage(value, { ...deps, read: async id => {
            assert.equal(id, 'original-asset')
            return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), { headers: { 'content-type': 'image/png' } })
          } })
        },
      }
      if (name === 'undici') return { fetch: () => assert.fail('Unexpected direct fetch'), Agent: class {} }
      if (name === 'electron') return {
        app: {
          isPackaged: false, getPath: () => directory, getAppPath: () => directory,
          getVersion: () => cached ? metadata.version + '-beta.1' : metadata.version,
        },
        BrowserWindow: class extends ReviewWindow {
          show() { super.show(); review.resolve(this) }
          destroy() { events.push('review-closed'); super.destroy() }
        },
        dialog: {
          showSaveDialog: async () => { dialogOpened.resolve(); return dialogResult.promise },
          showMessageBox: (_window, options) => {
            if (videoDialog) return videoDialog(options,account)
            if (!approval) throw new Error('No image dispatch is allowed')
            options.signal.addEventListener('abort', () => { events.push('approval-aborted'); approvalAborted.resolve() }, { once: true })
            approvalOpened.resolve(options)
            return approvalResult.promise
          },
        },
        session: {}, shell: {},
      }
      return dependency(name)
    },
    fixtureBroker: { origin: 'http://127.0.0.1:1', access: 'fixture-local', epoch: 'fixture-generation',
      previewUrl: id => 'http://127.0.0.1:1/assets/' + id,
      addImage: () => { throw new Error('No asset download is required') },
      close: async () => { events.push('broker-closed') } },
    // The real image workflow is imported outside this VM. Use one Error identity
    // so its errors go through the same native channel as production.
    Error, DOMException, Buffer, URL, process: { resourcesPath: directory, env: {}, platform: process.platform }, console, AbortController, AbortSignal, Response, Headers, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, structuredClone,
  }
  vm.runInNewContext(compiled.outputFiles[0].text, sandbox, { filename: 'services-fixture.cjs' })
  const services = await module.exports.createMyArtHubServices({
    account, origin: account.origin, root, onCatalogUnavailable,
    vault: vault || { clear: async () => { events.push('vault-cleared') } },
    network: {fetch:transport,createUploadSession:()=>{throw new Error('No upload is expected')}},
  })
  if (!services) return { services, requests, events, configFile }
  await services.prepareHost()
  if (recovery && recovery !== 'background-recovery') {
    // Let the normal, blocked startup lookup finish before testing an explicit card read.
    const [outcome] = await background.promise
    assert.equal(outcome.status, 'rejected')
    assert.match(outcome.reason.message, /Prism Dock 网站/)
  }
  return { services, media:sandbox.fixtureBroker.media, filename, writing, release, dialogOpened, dialogResult, approvalOpened, approvalResult, approvalAborted,
    events, requests, legacyRequests, directory, configFile, review, vault, account }
}

test('a preview loads cached models offline and persists the stable compatibility version on gateway refresh', async t => {
  const f = await fixture(t, { cached: true })
  try {
    assert.equal(f.services.state().configVersion, official.version)
    assert.deepEqual(f.requests, [])
    const state = await f.services.action({ action: 'update-models' })
    assert.equal(state.configVersion, official.version + 1)
    assert.match(state.notice, /已读取 1 个站点模型/)
    assert.deepEqual(f.requests, [{ path: modelPath, method: 'GET' }])
    const saved = validateRelease(JSON.parse(await fs.readFile(f.configFile, 'utf8')), productIdentity.apiCompatibilityVersion)
    assert.equal(saved.version, state.configVersion)
    assert.match(saved.minimumClientVersion, /^\d+\.\d+\.\d+$/)
    assert.equal(saved.minimumClientVersion, productIdentity.apiCompatibilityVersion)
    assert.equal(saved.content.defaults.text, 'gpt-4o')
  } finally { await f.services.onHostStopping() }
})

test('missing catalog retries only the model read and admits the account after a successful retry', async t => {
  let reads = 0
  const recover = t.mock.fn(async () => true)
  const f = await fixture(t, {
    readModels: () => ++reads === 1 ? new Response(null, { status: 503 }) : Response.json(catalog),
    onCatalogUnavailable: recover,
  })
  try {
    assert.equal(recover.mock.callCount(), 1)
    assert.equal(reads, 2)
    assert.equal(f.services.state().mediaModels[0].id, 'gpt-4o')
    assert.deepEqual(f.events, [])
  } finally { await f.services.onHostStopping() }
})

test('abandoning a failed catalog read preserves damaged cache bytes and the stored login', async t => {
  const recover = t.mock.fn(async () => false)
  const f = await fixture(t, {
    brokenCache: true, readModels: () => { throw new Error('private transport detail') },
    onCatalogUnavailable: recover,
  })
  assert.equal(f.services, null)
  assert.equal(recover.mock.callCount(), 1)
  assert.equal(recover.mock.calls[0].arguments.length, 0)
  assert.deepEqual(f.events, [])
  assert.equal(await fs.readFile(f.configFile, 'utf8'), '{broken')
})

test('a manual directory read cannot block logout or overwrite the retained directory after stopping', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(), reply = Promise.withResolvers()
  const f = await fixture(t, { cached: true, readModels(signal) { started.resolve(signal); return reply.promise } })
  f.services.onWindow(workspace(), { restart: async commit => { await f.services.onHostStopping(); await commit() } })
  const pending = assert.rejects(f.services.action({ action: 'update-models' }), /取消|停止|abort/i)
  const signal = await started.promise
  const logout = f.services.action({ action: 'logout' })
  try {
    assert.equal((await logout).account, null)
    assert.equal(signal.aborted, true)
    reply.resolve(Response.json(catalog))
    await pending
    assert.deepEqual(JSON.parse(await fs.readFile(f.configFile, 'utf8')), official)
  } finally {
    reply.resolve(Response.json(catalog))
    await Promise.allSettled([pending, logout])
  }
})

test('a late manual result cannot seed a replacement Host or undo its directory update', { timeout: 5000 }, async t => {
  const old = Promise.withResolvers(), started = Promise.withResolvers()
  let reads = 0
  const f = await fixture(t, { cached: true, readModels() {
    if (++reads === 1) { started.resolve(); return old.promise }
    return Response.json(catalog)
  } })
  const refresh = () => f.services.action({ action: 'update-models' })
  const stale = assert.rejects(refresh(), /取消|停止|abort/i)
  try {
    await started.promise
    await f.services.onHostStopping()
    await f.services.prepareHost()
    const fresh = await refresh()
    old.resolve(Response.json({ data: [{ id: 'late-text' }, { id: 'late-image', supported_endpoint_types: ['image-generation'] }] }))
    await stale
    assert.equal(f.services.state().configVersion, fresh.configVersion)
    assert.equal(f.services.state().mediaModels[0].id, 'gpt-4o')
    const models = await f.services.action({ action: 'studio', value: { operation: 'models' } })
    assert.equal(models.image[0].id, 'gpt-image-2')
    assert.equal(reads, 2)
    assert.equal(JSON.parse(await fs.readFile(f.configFile, 'utf8')).content.defaults.text, 'gpt-4o')
  } finally {
    old.resolve(Response.json(catalog))
    await Promise.allSettled([stale, f.services.onHostStopping()])
  }
})

test('cancelling logout leaves the shared manual model read usable', { timeout: 5000 }, async t => {
  const reply = Promise.withResolvers()
  const f = await fixture(t, { cached: true, readModels: () => reply.promise })
  f.services.onWindow(workspace(), { restart: async () => false })
  const reads = [1, 2].map(() => f.services.action({ action: 'update-models' }))
  try {
    assert.ok((await f.services.action({ action: 'logout' })).account)
    reply.resolve(Response.json(catalog))
    for (const state of await Promise.all(reads)) assert.equal(state.mediaModels[0].id, 'gpt-4o')
    assert.equal(f.requests.length, 1)
    assert.deepEqual(f.events, [])
  } finally {
    reply.resolve(Response.json(catalog))
    await Promise.allSettled(reads)
    await f.services.onHostStopping()
  }
})

async function hostRequest(services, action, value) {
  const reply = Promise.withResolvers()
  assert.equal(services.onHostMessage({ type: 'myarthub-request', requestId: action, action, value }, reply.resolve), true)
  return reply.promise
}

for (const [file, broken] of [['preferences.json','{'], ['preferences.json','null'], ['preferences.json','{"manualDefault":"yes"}'],
  ['image-quota-v1.json','null'], ['image-quota-v1.json','{}']]) {
  test('damaged ' + file + ' (' + broken + ') preserves the file, text startup and existing receipts without a new image dispatch', async t => {
    const f = await fixture(t, { initialFiles: { [file]: broken } })
    const path = join(f.services.context.directory, file)
    try {
      assert.equal(await fs.readFile(path,'utf8'), broken)
      assert.match(f.services.state().notice, /原文件已保留/)
      const init = await hostRequest(f.services, 'initialize')
      assert.equal(init.error, undefined)
      assert.equal(f.services.state().mediaModels[0].id, 'gpt-4o')
      if (file === 'preferences.json') {
        assert.match((await hostRequest(f.services, 'personal-default')).error, /偏好/)
        await assert.rejects(f.services.action({action: 'restore-official'}), /偏好/)
      }
      const sessionId = 'fixture-session'
      const original = await f.services.action({ action:'image-operation', value:{ sessionId, operationId:'original-operation', localOnly:true } })
      assert.equal(original.images[0].assetId, 'original-asset')
      await hostRequest(f.services, 'human-message', { sessionId, messageId:'new', seq:2, content:'one image' })
      const result = await hostRequest(f.services, 'generate-image', { sessionId, userMessageId:'new', callId:'new-call', prompt:'one image' })
      assert.match(result.error, /偏好|账本/)
      assert.equal(f.legacyRequests.length, 0)
      assert.equal(await fs.readFile(path,'utf8'), broken)
    } finally { await f.services.onHostStopping() }
  })
}

test('an explicit default change preserves unrelated preferences and updates the saved policy', async t => {
  const f = await fixture(t, { initialFiles: { 'preferences.json': '{"imageBudgetCny":"2.10","manualDefault":false}' } })
  const read = async () => JSON.parse(await fs.readFile(join(f.services.context.directory, 'preferences.json'),'utf8'))
  try {
    assert.equal((await hostRequest(f.services, 'personal-default')).error, undefined)
    assert.deepEqual(await read(), { imageBudgetCny:'2.10', manualDefault:true })
    await f.services.action({action:'restore-official'})
    assert.deepEqual(await read(), { imageBudgetCny:'2.10', manualDefault:false })
    const path = join(f.services.context.directory, 'preferences.json')
    await fs.writeFile(path, '{"imageBudgetCny":"0.10","manualDefault":false}')
    assert.match((await hostRequest(f.services, 'personal-default')).error, /偏好/)
    assert.deepEqual(await read(), { imageBudgetCny:'0.10', manualDefault:false })
  } finally { await f.services.onHostStopping() }
})

test('settled card reads do not query, rewrite receipts or fetch historical content', async t => {
  const f = await fixture(t)
  try {
    for (const action of ['image-task', 'image-operation']) {
      const result = await f.services.action({ action, value: {
        sessionId: 'fixture-session', taskId: 'original-task', operationId: 'original-operation',
      } })
      assert.equal(result.state, 'succeeded')
      assert.ok(result.images[0].url.endsWith('/original-asset'))
    }
    assert.deepEqual(f.requests, [{ path: modelPath, method: 'GET' }])
    assert.equal(f.events.includes('receipt-committed'), false)
  } finally { await f.services.onHostStopping() }
})

test('a pending legacy card cannot issue a non-v1 gateway request or resubmit the task', async t => {
  const f = await fixture(t, { pending: true })
  try {
    for (const action of ['image-task', 'image-operation']) {
      const value = { sessionId: 'fixture-session', taskId: 'original-task', operationId: 'original-operation', localOnly: true }
      const local = await f.services.action({ action, value })
      assert.equal(local.state, 'unknown')
      assert.equal(local.images.length, 0)
      await assert.rejects(f.services.action({ action, value: { ...value, sessionId: 'other' } }), /不属于|不可用/)
      await assert.rejects(f.services.action({ action, value: {
        sessionId: 'fixture-session', taskId: 'original-task', operationId: 'original-operation',
      } }), /Prism Dock 网站/)
    }
  } finally { await f.services.onHostStopping() }
  assert.deepEqual(f.requests, [{ path: modelPath, method: 'GET' }])
  assert.equal(JSON.parse(await fs.readFile(f.filename, 'utf8')).state, 'queued')
  assert.deepEqual(f.events, ['broker-closed'])
})

for (const route of ['background-recovery', 'image-task', 'image-operation']) {
  test(`stopping waits for the legacy ${route} receipt commit before closing the broker`, { timeout: 10000 }, async t => {
    const f = await fixture(t, { recovery: route })
    let operation
    if (route !== 'background-recovery') {
      operation = f.services.action({ action: route, value: route === 'image-task'
        ? { sessionId: 'fixture-session', taskId: 'original-task' }
        : { sessionId: 'fixture-session', operationId: 'original-operation' } })
    }
    if (operation) await Promise.race([f.writing.promise, operation])
    else await f.writing.promise
    const stopping = f.services.onHostStopping()
    try {
      await setImmediate()
      assert.equal(f.events.includes('broker-closed'), false, 'broker must remain owned until the existing receipt write finishes')
    } finally {
      f.release.resolve()
      await Promise.all([stopping, operation && assert.rejects(operation, /取消|变化|abort/i)])
    }
    assert.deepEqual(f.legacyRequests, [{ path: '/api/desktop/tasks/by-operation/original-operation', method: 'GET' }])
    assert.deepEqual(f.requests, [{ path: modelPath, method: 'GET' }])
    assert.ok(f.events.includes('receipt-committed'))
    assert.equal(f.events.at(-1), 'broker-closed')
    const saved = JSON.parse(await fs.readFile(f.filename, 'utf8'))
    assert.equal(saved.taskId, 'original-task')
    assert.equal(saved.state, 'succeeded')
    assert.deepEqual(saved.assetIds, ['original-asset'])
  })
}

for (const action of ['studio', 'save-image']) {
  test(`stopping drains the ${action} Save dialog and prevents a late file write`, { timeout: 10000 }, async t => {
    const f = await fixture(t, { legacySave: action === 'save-image' })
    const selected = join(f.directory, 'must-not-be-written.png')
    let value = { sessionId: 'fixture-session', assetId: 'original-asset' }
    if (action === 'studio') {
      const library = join(f.services.context.directory, 'studio-v1')
      const id = '12345678-1234-4567-89ab-123456789abc'
      await fs.mkdir(library)
      await fs.writeFile(join(library, id + '.json'), JSON.stringify({
        id, kind: 'image', model: 'gpt-image-2', prompt: 'Blue', status: 'done', assets: ['image/png'],
      }))
      await fs.writeFile(join(library, id + '.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
      value = { operation: 'save', id }
    }
    const saving = f.services.action({ action, value })
    await Promise.race([f.dialogOpened.promise, saving])
    const stopping = f.services.onHostStopping()
    try {
      await setImmediate()
      assert.equal(f.events.includes('broker-closed'), false)
    } finally {
      f.dialogResult.resolve({ canceled: false, filePath: selected })
      await Promise.all([stopping, assert.rejects(saving, action === 'studio' ? { name: 'AbortError' } : /取消|变化/)])
    }
    assert.equal(f.events.at(-1), 'broker-closed')
    await assert.rejects(fs.stat(selected), { code: 'ENOENT' })
  })
}

for (const route of ['cancel', 'host-stop']) {
  test(`studio ${route} closes the review without submitting a paid request`, { timeout: 10000 }, async t => {
    const f = await fixture(t)
    // Expose the existing desktop decoder under the same module root as the shipped DSH.
    const modules = join(f.directory, 'app.asar.unpacked', 'dsh', 'node_modules')
    await fs.mkdir(modules, { recursive: true })
    await fs.symlink(await fs.realpath(join(root, 'apps', 'desktop', 'node_modules', 'sharp')), join(modules, 'sharp'), 'junction')
    assert.equal(f.services.hasActiveStudioTask(), false)
    f.services.onWindow(workspace(), {})
    const studio = value => f.services.action({ action: 'studio', value })
    const models = await studio({ operation: 'models' })
    assert.equal(models.image[0].id, 'gpt-image-2')
    const generating = studio({ operation: 'generate', kind: 'image', model: 'gpt-image-2', prompt: 'Blue', scheme: 'light' })
    let stopping
    try {
      const popup = await Promise.race([f.review.promise, generating])
      assert.equal(f.services.hasActiveStudioTask(), true)
      assert.equal(popup.isVisible(), true)
      assert.equal(popup.summary.model, 'gpt-image-2')
      assert.equal(popup.summary.prompt, 'Blue')
      if (route === 'cancel') popup.review('cancel')
      else stopping = f.services.onHostStopping()
      assert.equal((await generating).status, 'cancelled')
      assert.equal(f.services.hasActiveStudioTask(), false)
      assert.equal(popup.isDestroyed(), true)
      popup.review('approve')
    } finally { await (stopping ?? f.services.onHostStopping()) }
    assert.deepEqual(f.events, ['review-closed', 'broker-closed'])
    assert.deepEqual(f.requests, [{ path: modelPath, method: 'GET' }])
  })
}

for (const route of ['cancel-image', 'host-stop']) {
  test(`${route} aborts legacy image approval and teardown drains its original dialog promise`, { timeout: 10000 }, async t => {
    const f = await fixture(t, { approval: true })
    const send = async (requestId, action, value) => {
      const result = Promise.withResolvers()
      assert.equal(f.services.onHostMessage({ type: 'myarthub-request', requestId, action, value }, reply => result.resolve(reply)), true)
      return result.promise
    }
    await send('human', 'human-message', { sessionId: 'fixture-session', messageId: 'new-human', seq: 1, content: 'Generate one image' })
    const generating = send('generation', 'generate-image', { sessionId: 'fixture-session', userMessageId: 'new-human', callId: 'new-call', prompt: 'A blue square' })
    let stopping
    try {
      const options = await Promise.race([f.approvalOpened.promise, generating])
      assert.ok(options.signal, options.error ?? 'Missing approval')
      assert.equal(options.signal.aborted, false)
      assert.match(options.message + options.detail, /100/)
      if (route === 'cancel-image') {
        const cancelled = await send('cancel', 'cancel-image', { sessionId: 'fixture-session', userMessageId: 'new-human' })
        assert.ok(cancelled.value)
      } else stopping = f.services.onHostStopping()
      await f.approvalAborted.promise
      assert.equal(options.signal.aborted, true)
      assert.match((await generating).error, /停止|取消/)
      stopping ??= f.services.onHostStopping()
      await setImmediate()
      assert.equal(f.events.includes('broker-closed'), false, 'raw native dialog completion remains owned after abort-racing generation has settled')
      assert.deepEqual(f.legacyRequests, [{ path: '/api/desktop/quotes', method: 'POST' }])
    } finally {
      f.approvalResult.resolve({ response: 0 })
      await (stopping ?? f.services.onHostStopping())
    }
    assert.ok(f.events.includes('approval-aborted'))
    assert.equal(f.events.at(-1), 'broker-closed')
    assert.deepEqual(f.legacyRequests, [{ path: '/api/desktop/quotes', method: 'POST' }])
    assert.deepEqual(f.requests, [])
  })
}

test('logout restarts through the official lifecycle without waiting on its own renderer action', { timeout: 10000 }, async t => {
  const f = await fixture(t)
  f.services.onWindow(workspace(), { restart: async operation => { await f.services.onHostStopping(); await operation() } })
  const state = await f.services.action({ action: 'logout' })
  assert.equal(state.account, null)
  assert.deepEqual(f.requests, [{ path: modelPath, method: 'GET' }])
  assert.deepEqual(f.events.filter(event => ['broker-closed', 'vault-cleared'].includes(event)), ['broker-closed', 'vault-cleared'])
})

for (const deviceExit of ['ok', 'offline']) {
  test('signed logout stops the Host, locks locally and waits for website deactivation: ' + deviceExit, { timeout: 10000 }, async t => {
    const f = await fixture(t, { deviceExit })
    f.services.onWindow(workspace(), { restart: async operation => { await f.services.onHostStopping(); await operation() } })
    const first = f.services.action({ action: 'logout' })
    const second = assert.rejects(f.services.action({ action: 'logout' }), /停止|登录/)
    const state = await first
    await second
    assert.equal(state.account, null)
    assert.equal(await f.vault.load(), null)
    assert.deepEqual(f.events.filter(name => ['broker-closed', 'deactivate'].includes(name)), ['broker-closed', 'deactivate'])
    assert.equal(f.requests.filter(r => r.method === 'POST').length, 1)
    if (deviceExit === 'offline') {
      assert.match(state.notice, /尚未确认/)
      await assert.rejects(f.vault.dormant(f.account.origin), /尚未确认/)
    } else {
      assert.match(state.notice, /已停用/)
      const stored = await f.vault.dormant(f.account.origin)
      assert.equal(stored.length, 1)
      assert.equal(stored[0].credential, f.account.credential)
    }
  })
}

test('the desktop confirms local reads, cancels on account change and reports a reply without video reads',async t=>{
  const model='gpt-6.3-astra@sale',dialogs=[]
  let change=false
  const f=await fixture(t,{
    readModels:()=>Response.json({data:[{id:model,supported_endpoint_types:['openai-response']}]}),
    videoDialog:async(options,owner)=>{
      dialogs.push(options)
      if(change)owner.credential='sk-fixture-after-change'
      return {response:0}
    },
  })
  t.after(()=>f.services.onHostStopping())
  f.services.onWindow(workspace(),{})
  const raw=Buffer.from('synthetic video')
  const hash=createHash('sha256').update(raw).digest('hex')
  const folder=join(f.services.context.home,'attachments','v1','file-objects',hash.slice(0,2))
  await fs.mkdir(folder,{recursive:true})
  await fs.writeFile(join(folder,hash),raw)
  const ref={name:'sample.mp4',attachmentId:'sha256:'+hash,bytes:raw.length}
  const route={refs:[ref],protocol:'responses',model,video:true}
  const entry=f.services.state().mediaModels.find(m=>m.id===model)
  assert.equal(entry.video,true)
  assert.equal('astraFiles' in entry,false)
  for(const selection of [{...route,protocol:'chat'},{...route,model:'unknown'}]){
    assert.match((await hostRequest(f.services,'media-open',selection)).error,/模型/)
  }
  let sends=0
  async function turn(){
    const opened=await hostRequest(f.services,'media-open',route)
    assert.equal(opened.error,undefined)
    const {token,markers}=opened.value
    try{
      const body=Buffer.from(JSON.stringify({model,input:[{role:'user',content:markers[0]}]}))
      return await f.media.send(body,'/v1/responses',data=>{
        sends++
        assert.deepEqual(JSON.parse(data).tools,[{type:'video_read',execution:'client'}])
        return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[]}]})
      },new AbortController().signal)
    }finally{await hostRequest(f.services,'media-close',{token})}
  }
  await turn()
  assert.deepEqual([...dialogs[0].buttons],['本地按需读取','取消'])
  assert.equal(dialogs[0].defaultId,dialogs[0].cancelId)
  assert.equal(f.services.state().mediaStatus,undefined)
  assert.match(f.services.state().notice,/未请求视频画面或音轨/)
  await f.services.action({action:'set-locale',value:'en'})
  assert.match(f.services.state().notice,/did not request video/)
  await hostRequest(f.services,'human-message',{sessionId:'fixture',messageId:'next',seq:2,content:'next'})
  assert.doesNotMatch(f.services.state().notice,/did not request video/)
  change=true
  await assert.rejects(turn(),{name:'AbortError'})
  assert.deepEqual([...dialogs[1].buttons],['Read locally on demand','Cancel'])
  assert.equal(sends,1)
  assert.equal(f.requests.filter(r=>r.method==='POST').length,0)
})
