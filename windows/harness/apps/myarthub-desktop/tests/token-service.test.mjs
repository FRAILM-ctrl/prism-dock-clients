import assert from 'node:assert/strict'
import { mkdtempDisposable, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'

const requireDependency = createRequire(import.meta.url)
const compiled = await build({
  stdin: {
    contents: "export { createMyArtHubServices } from './services.mjs'; export { createWorkspaceApi } from './preload-api.mjs'",
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
  },
  bundle: true, write: false, packages: 'external', platform: 'node', format: 'cjs',
  plugins: [{
    name: 'offline-host-boundaries',
    setup(builder) {
      // Stop at the Host message boundary. No DSH runtime, sockets or renderer process.
      builder.onLoad({ filter: /[/\\]plugin\.mjs$/ }, () => ({
        contents: 'export function providerProfiles() { return new Map() }', loader: 'js',
      }))
      builder.onLoad({ filter: /[/\\]broker\.mjs$/ }, () => ({
        contents: 'export async function createBroker() { return { origin: "http://127.0.0.1:1", access: "local", epoch: "test", close() {} } }',
        loader: 'js',
      }))
    },
  }],
})

const route = { provider: 'myarthub-chat', model: 'fixture-text@cn-low' }
const sibling = { ...route, model: 'fixture-text@cn-high' }
const full = { contextWindow: 320000, maxInputTokens: 300000, maxOutputTokens: 32000 }
const automatic = full
const preferred = { contextWindow: 192000, maxInputTokens: 176000, maxOutputTokens: 16000 }

function catalog(caps) {
  return siteCatalog({ data: [
    { id: route.model, supported_endpoint_types: ['openai'], ...caps },
    { id: sibling.model, supported_endpoint_types: ['openai'], ...full },
  ] })
}

function adapter(content, target = route) {
  const entry = content.models.find(model => model.publicId === target.model && 'myarthub-' + model.protocol === target.provider)
  assert.ok(entry, 'Host projection includes ' + target.model)
  const { contextWindow, maxInputTokens, maxOutputTokens } = entry.adapter
  return { contextWindow, maxInputTokens, maxOutputTokens }
}

// Each launch gets a fresh service and module state. Only the disposable account directory survives.
async function fixture(t) {
  const dir = await mkdtempDisposable(join(tmpdir(), 'prism-token-service-'))
  t.after(() => dir.remove())
  const offline = t.mock.fn(() => { throw new Error('Network and account operations are forbidden') })
  t.after(() => assert.equal(offline.mock.callCount(), 0))
  return async function launch(caps, check) {
    let services
    const electron = {
      app: { isPackaged: false, getPath: () => dir.path },
      ipcRenderer: {
        async invoke(channel, input) {
          assert.equal(channel, 'myarthub:action')
          assert.equal(input.action, 'model-config')
          return structuredClone(await services.action(structuredClone(input)))
        },
      },
    }
    const module = { exports: {} }
    vm.runInNewContext(compiled.outputFiles[0].text, {
      module, exports: module.exports,
      require(name) {
        if (name === 'electron') return electron
        if (name === 'undici' || /^(?:node:)?(?:https?|net|tls)$/.test(name)) {
          return { fetch: offline, request: offline, get: offline, connect: offline, createServer: offline }
        }
        return requireDependency(name)
      },
      process: { resourcesPath: dir.path, env: {} }, fetch: offline, console, Buffer, URL,
      AbortController, AbortSignal, Response, TextDecoder, structuredClone, setTimeout, clearTimeout, setInterval, clearInterval,
    }, { filename: 'token-service-fixture.cjs' })
    const account = siteIdentity(sites[0], 'sk-fixture-offline')
    services = await module.exports.createMyArtHubServices({
      account, origin: account.origin, root: dir.path, catalog: catalog(caps),
      network: { fetch: offline, createUploadSession: offline }, vault: { save: offline, clear: offline },
    })
    try {
      await services.prepareHost()
      const updates = []
      const ready = Promise.withResolvers()
      const request = { type: 'myarthub-request', requestId: 'host-init', action: 'initialize' }
      assert.equal(services.onHostMessage(request, message => {
        if (message.type === 'myarthub-reply') ready.resolve(structuredClone(message))
        if (message.type === 'myarthub-config') updates.push(structuredClone(message.value))
      }), true)
      const reply = await ready.promise
      assert.equal(reply.requestId, request.requestId)
      assert.equal(reply.error, undefined)
      const { modelConfig } = module.exports.createWorkspaceApi()
      const file = join(services.context.directory, 'token-limits-v1.json')
      await check({
        initial: reply.value.content, updates, modelConfig,
        async custom(target = route) {
          const snapshot = await services.action({ action: 'state' })
          return snapshot.mediaModels.find(m => m.provider === target.provider && m.id === target.model).customLimits === true
        },
        saved: async () => JSON.parse(await readFile(file, 'utf8')),
      })
    } finally {
      await services.onHostStopping()
    }
  }
}

test('limits IPC publishes one route, persists it and restores it after a temporary catalog reduction', async t => {
  const launch = await fixture(t)
  const expectedFile = { [route.provider + ':' + route.model]: preferred }
  await launch(full, async ({ initial, updates, modelConfig, saved, custom }) => {
    assert.deepEqual(adapter(initial), automatic)
    assert.equal(await custom(), false)
    const before = await modelConfig('limits-read', route)
    assert.deepEqual(before.preferred, {})
    assert.deepEqual(updates, [])
    const result = await modelConfig('limits-save', { ...route, preferred }, before.version)
    assert.notEqual(result.version, before.version)
    assert.deepEqual(result.preferred, preferred)
    assert.deepEqual(await modelConfig('limits-read', route), result)
    assert.equal(updates.length, 1)
    assert.deepEqual(adapter(updates[0]), preferred)
    assert.equal(await custom(), true)
    assert.equal(await custom(sibling), false)
    assert.deepEqual(adapter(updates[0], sibling), automatic)
    assert.deepEqual((await modelConfig('limits-read', sibling)).preferred, {})
    assert.deepEqual(await saved(), expectedFile)
  })

  const reduced = { contextWindow: 64000, maxInputTokens: 60000, maxOutputTokens: 8000 }
  for (const [caps, expected] of [
    [full, preferred],
    [reduced, { ...reduced, maxInputTokens: 56000 }],
    [{ ...full, maxInputTokens: 48000 }, { ...preferred, maxInputTokens: 48000 }],
    [full, preferred],
  ]) {
    await launch(caps, async ({ initial, updates, modelConfig, saved }) => {
      const current = await modelConfig('limits-read', route)
      assert.deepEqual(current.preferred, preferred)
      assert.partialDeepStrictEqual(current.caps, caps)
      assert.deepEqual(adapter(initial), expected)
      assert.deepEqual(adapter(initial, sibling), automatic)
      assert.deepEqual(await saved(), expectedFile)
      assert.deepEqual(updates, [])
    })
  }
})

test('stale or invalid limits never publish or overwrite preferences, and reset survives restart', async t => {
  const launch = await fixture(t)
  const other = { contextWindow: 96000, maxInputTokens: 90000, maxOutputTokens: 6000 }
  await launch(full, async ({ modelConfig, updates, saved, custom }) => {
    const first = await modelConfig('limits-read', route)
    const current = await modelConfig('limits-save', { ...route, preferred }, first.version)
    const reset = { ...route, preferred: {} }
    await assert.rejects(modelConfig('limits-save', reset, first.version), /模型限制已更新/)
    const conflict = { ...preferred, maxInputTokens: 176001 }
    await assert.rejects(modelConfig('limits-save', { ...route, preferred: conflict }, current.version), /超过上下文/)
    assert.equal(updates.length, 1)
    assert.deepEqual(await saved(), { [route.provider + ':' + route.model]: preferred })
    const second = await modelConfig('limits-read', sibling)
    await modelConfig('limits-save', { ...sibling, preferred: other }, second.version)
    assert.deepEqual(adapter(updates[1]), preferred)
    assert.deepEqual(adapter(updates[1], sibling), other)
    await modelConfig('limits-save', reset, current.version)
    assert.equal(updates.length, 3)
    assert.deepEqual(adapter(updates[2]), automatic)
    assert.equal(await custom(), false)
    assert.equal(await custom(sibling), true)
    assert.deepEqual(adapter(updates[2], sibling), other)
    assert.deepEqual(await saved(), { [sibling.provider + ':' + sibling.model]: other })
  })
  await launch(full, async ({ initial, modelConfig }) => {
    assert.deepEqual((await modelConfig('limits-read', route)).preferred, {})
    assert.deepEqual(adapter(initial), automatic)
    assert.deepEqual(adapter(initial, sibling), other)
  })
})

test('/context survives restart and caps each new model without changing the saved default', async t => {
  const launch = await fixture(t)
  const window = 256000
  const defaults = { defaultContext: { contextWindow: window } }
  const capped = { contextWindow: window, maxInputTokens: window, maxOutputTokens: 32000 }
  await launch(full, async ({ initial, modelConfig, updates, custom, saved }) => {
    const routeBefore = await modelConfig('limits-read', route)
    const siblingBefore = await modelConfig('limits-read', sibling)
    const next = await modelConfig('context-default', { ...route, contextWindow: window }, routeBefore.version)
    assert.equal(next.caps.defaultContextWindow, window)
    assert.equal(next.caps.contextWindow, full.contextWindow)
    assert.equal(await custom(sibling), true)
    assert.deepEqual(next.preferred, {})
    assert.deepEqual(adapter(initial), full)
    assert.deepEqual(adapter(updates[0]), capped)
    assert.deepEqual(adapter(updates[0], sibling), capped)
    assert.deepEqual(await saved(), defaults)
    await assert.rejects(modelConfig('limits-save', { ...sibling, preferred }, siblingBefore.version), /已更新/)
  })
  const small = { contextWindow: 48000, maxInputTokens: 44000, maxOutputTokens: 4096 }
  for (const [caps, expected] of [[full, capped], [small, small], [full, capped]]) {
    await launch(caps, async ({ initial, saved }) => {
      assert.deepEqual(adapter(initial), expected)
      assert.deepEqual(adapter(initial, sibling), capped)
      assert.deepEqual(await saved(), defaults)
    })
  }
  await launch(full, async ({ modelConfig, updates, custom, saved }) => {
    const current = await modelConfig('limits-read', route)
    await modelConfig('context-default', { ...route, contextWindow: null }, current.version)
    assert.deepEqual(adapter(updates[0]), full)
    assert.deepEqual(adapter(updates[0], sibling), full)
    assert.equal(await custom(), false)
    assert.deepEqual(await saved(), {})
  })
  await launch(full, async ({ initial }) => assert.deepEqual(adapter(initial), full))
})

test('/context replaces only this window, preserves other overrides and rejects invalid or stale changes', async t => {
  const launch = await fixture(t)
  await launch(full, async ({ modelConfig, updates, saved }) => {
    const configure = async target => {
      const before = await modelConfig('limits-read', target)
      return modelConfig('limits-save', { ...target, preferred }, before.version)
    }
    await configure(sibling)
    const custom = await configure(route)
    for (const contextWindow of [undefined, '1', 0, 1, -1, 1.1, '128k', 320001]) {
      await assert.rejects(modelConfig('context-default', { ...route, contextWindow }, custom.version))
    }
    assert.equal(updates.length, 2)
    const changed = await modelConfig('context-default', { ...route, contextWindow: 265000 }, custom.version)
    assert.deepEqual(adapter(updates[2]), { ...preferred, contextWindow: 265000 })
    assert.deepEqual(adapter(updates[2], sibling), preferred)
    assert.deepEqual(changed.preferred, { maxInputTokens: 176000, maxOutputTokens: 16000 })
    await assert.rejects(modelConfig('context-default', { ...route, contextWindow: null }, custom.version), /更新/)
    assert.equal(updates.length, 3)
    assert.deepEqual((await saved()).defaultContext, { contextWindow: 265000 })
    await modelConfig('limits-save', { ...route, preferred: {} }, changed.version)
    assert.deepEqual(adapter(updates[3]), { contextWindow: 265000, maxInputTokens: 265000, maxOutputTokens: 32000 })
  })
})
