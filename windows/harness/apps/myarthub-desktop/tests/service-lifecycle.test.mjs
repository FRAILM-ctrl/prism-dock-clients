import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import vm from 'node:vm'
import { build } from 'esbuild'
import { resolveAccountContext } from '../src/account-paths.mjs'
import { imageQuotaDay } from '../src/image-ledger.mjs'

const dependency = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../../../', import.meta.url))

async function fixture({ recovery = false, blockWrite = false, approval = false, onlineConfig = false, clientVersion = '0.1.9' } = {}) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'myarthub-services-drain-'))
  const context = resolveAccountContext(directory, 'fixture-account')
  const operations = join(context.directory, 'operations')
  await fs.mkdir(operations, { recursive: true })
  const record = { operationId: 'original-operation', accountId: 'fixture-account', sessionId: 'fixture-session',
    taskId: 'original-task', createdAt: '2026-10-19T00:00:00Z', phase: 'task-settled',
    state: recovery ? 'queued' : 'succeeded', assetIds: ['original-asset'] }
  const filename = join(operations, 'a'.repeat(64) + '.json')
  await fs.writeFile(filename, JSON.stringify(record))
  const writing = Promise.withResolvers(), release = Promise.withResolvers(), dialogOpened = Promise.withResolvers(), dialogResult = Promise.withResolvers()
  const approvalOpened = Promise.withResolvers(), approvalResult = Promise.withResolvers(), approvalAborted = Promise.withResolvers()
  const events = [], requests = []
  const official = JSON.parse(await fs.readFile(join(root, 'apps/myarthub-desktop/resources/official-models.json'), 'utf8'))
  if (approval) {
    const day = imageQuotaDay()
    await fs.writeFile(join(context.directory, 'image-quota-v1.json'), JSON.stringify({ version: 1, accountId: 'fixture-account', migrationDay: day,
      days: { [day]: { allowance: 100, entries: { previous: { batchId: 'previous', status: 'succeeded', assetIds: Array.from({ length: 100 }, (_, index) => 'spent-' + index) } } } } }))
  }
  let blocked = false
  const files = {
    ...fs,
    writeFile: async (file, ...args) => {
      if (blockWrite && !blocked && String(file).startsWith(operations + sep) && String(file).endsWith('.new')) {
        blocked = true; writing.resolve(); await release.promise
      }
      return fs.writeFile(file, ...args)
    },
    rename: async (from, to) => {
      await fs.rename(from, to)
      if (String(to).startsWith(operations + sep)) events.push('receipt-committed')
    },
  }
  const task = () => Response.json({ task: { id: 'original-task', state: 'succeeded', assets: [], completedAt: '2026-10-19T00:01:00Z' } })
  const transport = async (url, options = {}) => {
    requests.push({ path: url.pathname, search: url.search, method: options.method ?? 'GET' })
    if (onlineConfig && url.pathname === '/api/desktop/model-config') {
      // Production accepts a stable numeric API version, even for preview binaries.
      if (!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(url.searchParams.get('clientVersion') ?? '')) return Response.json({ error: 'invalid clientVersion' }, { status: 400 })
      return Response.json({ release: { ...official, version: official.version + 1 } })
    }
    if (approval && url.pathname === '/api/desktop/quotes') return Response.json({ quote: { id: 'fixture-quote', maximumCny: '0.20', parameters: JSON.parse(options.body).parameters } })
    if (url.pathname.startsWith('/api/desktop/tasks/')) return task()
    if (url.pathname.startsWith('/api/desktop/assets/')) return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), { headers: { 'content-type': 'image/png' } })
    if (url.pathname === '/api/desktop/logout') return Response.json({})
    throw new Error('Fixture is offline; no real service calls are allowed')
  }
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../src/services.mjs', import.meta.url))],
    bundle: true, write: false, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'silent',
    plugins: [{
      name: 'services-external-fixtures',
      setup(builder) {
        builder.onLoad({ filter: /[/\\]plugin\.mjs$/ }, () => ({ contents: 'export function providerProfiles() { return new Map() }', loader: 'js' }))
        builder.onLoad({ filter: /[/\\]broker\.mjs$/ }, () => ({ contents: 'export async function createBroker() { return globalThis.fixtureBroker }', loader: 'js' }))
      },
    }],
  })
  const module = { exports: {} }
  const sandbox = {
    module, exports: module.exports,
    require: name => {
      if (name === 'node:fs/promises') return files
      if (name === 'undici') return { fetch: transport, Agent: class {} }
      if (name === 'electron') return {
        app: { isPackaged: false, getPath: () => directory },
        dialog: {
          showSaveDialog: async () => { dialogOpened.resolve(); return dialogResult.promise },
          showMessageBox: (_window, options) => {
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
    Buffer, URL, process: Object.assign(Object.create(process), {resourcesPath: process.cwd()}), console, AbortController, AbortSignal, Response, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, structuredClone,
  }
  vm.runInNewContext(compiled.outputFiles[0].text, sandbox, { filename: 'services-fixture.cjs' })
  const services = await module.exports.createMyArtHubServices({
    account: { account: { id: 'fixture-account' }, credential: 'mahd_fixture-not-real' },
    vault: { clear: async () => { events.push('vault-cleared') } }, origin: 'https://myarthub.test', version: clientVersion, root,
    network: {fetch:transport,createUploadSession:()=>{throw new Error('No upload is expected')}},
  })
  await services.prepareHost()
  return { services, filename, writing, release, dialogOpened, dialogResult, approvalOpened, approvalResult, approvalAborted, events, requests, directory, official }
}

test('preview binary loads cached official models and negotiates the production API with its stable compatibility version', async () => {
  const f = await fixture({ onlineConfig: true, clientVersion: '0.3.3-beta.1' })
  try {
    assert.equal(f.services.state().configVersion, f.official.version + 1)
    const request = f.requests.find(item => item.path === '/api/desktop/model-config')
    assert.equal(new URLSearchParams(request.search).get('clientVersion'), '0.3.3')
    assert.match(f.services.state().notice, /已应用/)
  } finally { await f.services.onHostStopping() }
})

test('settled card reads do not query, rewrite receipts or fetch historical content', async () => {
  const f = await fixture()
  try {
    for (const action of ['image-task', 'image-operation']) {
      const result = await f.services.action({ action, value: {
        sessionId: 'fixture-session', taskId: 'original-task', operationId: 'original-operation',
      } })
      assert.equal(result.state, 'succeeded')
      assert.ok(result.images[0].url.endsWith('/original-asset'))
    }
    assert.equal(f.requests.some(item => /\/(tasks|assets)\//.test(item.path)), false)
    assert.equal(f.events.includes('receipt-committed'), false)
  } finally { await f.services.onHostStopping() }
})

for (const route of ['background-recovery', 'image-task', 'image-operation']) {
  test(`stopping waits for the ${route} receipt commit before closing the broker`, { timeout: 10000 }, async () => {
    const f = await fixture({ recovery: true, blockWrite: true })
    let operation
    if (route !== 'background-recovery') {
      operation = f.services.action({ action: route, value: route === 'image-task'
        ? { sessionId: 'fixture-session', taskId: 'original-task' }
        : { sessionId: 'fixture-session', operationId: 'original-operation' } }).catch(() => {})
    }
    await f.writing.promise
    const stopping = f.services.onHostStopping()
    try {
      await setImmediate()
      assert.equal(f.events.includes('broker-closed'), false, 'broker must remain owned until the existing receipt write finishes')
    } finally {
      f.release.resolve()
      await Promise.all([stopping, operation])
    }
    assert.ok(f.events.indexOf('receipt-committed') < f.events.indexOf('broker-closed'))
    assert.equal(JSON.parse(await fs.readFile(f.filename, 'utf8')).taskId, 'original-task')
  })
}

test('stopping waits for an open native Save dialog and prevents a file write after it returns', { timeout: 10000 }, async () => {
  const f = await fixture()
  const selected = join(f.directory, 'must-not-be-written.png')
  const saving = f.services.action({ action: 'save-image', value: { sessionId: 'fixture-session', assetId: 'original-asset' } })
  const saved = saving.catch(error => error.message)
  await f.dialogOpened.promise
  const stopping = f.services.onHostStopping()
  try {
    await setImmediate()
    assert.equal(f.events.includes('broker-closed'), false)
  } finally {
    f.dialogResult.resolve({ canceled: false, filePath: selected })
    await stopping
  }
  assert.match(await saved, /取消|变化/)
  await assert.rejects(fs.stat(selected), { code: 'ENOENT' })
})

for (const route of ['cancel-image', 'host-stop']) {
  test(`${route} aborts native image approval and teardown drains its original dialog promise`, { timeout: 10000 }, async () => {
    const f = await fixture({ approval: true })
    const send = async (requestId, action, value) => {
      const result = Promise.withResolvers()
      assert.equal(f.services.onHostMessage({ type: 'myarthub-request', requestId, action, value }, reply => result.resolve(reply)), true)
      return result.promise
    }
    await send('human', 'human-message', { sessionId: 'fixture-session', messageId: 'new-human', seq: 1, content: 'Generate one image' })
    const generating = send('generation', 'generate-image', { sessionId: 'fixture-session', userMessageId: 'new-human', callId: 'new-call', prompt: 'A blue square' })
    let stopping
    try {
      const options = await f.approvalOpened.promise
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
      assert.equal(f.requests.filter(request => request.path === '/api/desktop/tasks' && request.method === 'POST').length, 0)
      assert.equal(f.requests.filter(request => request.path === '/api/desktop/quotes').length, 1)
    } finally {
      f.approvalResult.resolve({ response: 0 })
      await (stopping ?? f.services.onHostStopping())
    }
    assert.ok(f.events.indexOf('approval-aborted') < f.events.indexOf('broker-closed'))
    assert.equal(f.requests.filter(request => request.path === '/api/desktop/tasks' && request.method === 'POST').length, 0)
  })
}

test('logout restarts through the official lifecycle without waiting on its own renderer action', { timeout: 10000 }, async () => {
  const f = await fixture()
  const window = new EventEmitter()
  window.webContents = new EventEmitter()
  f.services.onWindow(window, { restart: async operation => { await f.services.onHostStopping(); await operation() } })
  await f.services.action({ action: 'logout' })
  assert.deepEqual(f.events.filter(event => ['broker-closed', 'vault-cleared'].includes(event)), ['broker-closed', 'vault-cleared'])
})
