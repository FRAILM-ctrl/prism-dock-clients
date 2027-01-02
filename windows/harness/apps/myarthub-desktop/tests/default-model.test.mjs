import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import DefaultModel from '../src/default-model.mjs'
import Loader from '../../../vendor/loader/lib/index.js'

const initial = {
  manualDefault: true,
  content: {
    defaults: { text: 'official-text' },
    models: [{ kind: 'text', publicId: 'official-text', protocol: 'responses' }],
  },
}
let entered
const previousSend = process.send
const previousConnected = Object.getOwnPropertyDescriptor(process, 'connected')
Object.defineProperty(process, 'connected', { configurable: true, value: true })
process.send = message => {
  if (message.action === 'initialize' && entered) return entered.resolve(message)
  if (message.action !== 'initialize' && message.action !== 'personal-default') throw new Error('Unexpected native operation in model selection test')
  const value = message.action === 'initialize' ? initial : {}
  process.emit('message', { type: 'myarthub-reply', requestId: message.requestId, value })
}
after(() => {
  process.send = previousSend
  if (previousConnected) Object.defineProperty(process, 'connected', previousConnected)
  else delete process.connected
})

test('the product default model accepts an empty profile without inventing a provider or model', () => {
  let config
  assert.doesNotThrow(() => { config = DefaultModel.Config({}) })
  assert.equal(config.provider.get(), undefined)
  assert.equal(config.model.get(), undefined)
  assert.throws(() => DefaultModel.Config({ provider: 123 }))
})

test('service activation waits for native initialization before publishing a readable selection', { timeout: 5000 }, async () => {
  const ctx = new Context()
  entered = Promise.withResolvers()
  let pending
  class ObservedDefaultModel extends DefaultModel {
    constructor(context, config) { super(context, config); pending = this }
  }
  let mounted = false
  const mounting = ctx.use(ObservedDefaultModel, { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
    .then(fiber => { mounted = true; return fiber })
  const message = await entered.promise
  let answered = false
  try {
    assert.equal(mounted, false)
    assert.throws(() => pending.currentSelection(), /初始化|initial/i)
    process.emit('message', { type: 'myarthub-reply', requestId: message.requestId, value: initial })
    answered = true
    await mounting
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
  } finally {
    entered = undefined
    if (!answered) process.emit('message', { type: 'myarthub-reply', requestId: message.requestId, value: initial })
    await mounting.catch(() => {})
    await ctx.fiber.dispose()
  }
})

test('empty product settings use the initialized official choice even when the account has a personal-default flag', async () => {
  const ctx = new Context()
  try {
    await ctx.use(DefaultModel, {})
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-responses', model: 'official-text' })
    process.emit('message', { type: 'myarthub-config', value: {
      defaults: { text: 'next-text' },
      models: [{ kind: 'text', publicId: 'next-text', protocol: 'messages' }],
    } })
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-messages', model: 'next-text' })
  } finally {
    await ctx.fiber.dispose()
  }
})

test('an old Prism Claude default follows only its exact Messages route without changing the saved selection', async () => {
  const model = 'claude-sonnet-4-6@max'
  for (const provider of ['myarthub-chat', 'myarthub-responses', 'personal-provider']) {
    const ctx = new Context()
    const saved = { provider, model, reasoningEffort: 'high' }
    const refresh = publicId => process.emit('message', { type: 'myarthub-config', value: {
      ...initial.content, models: [...initial.content.models, { kind: 'text', publicId, protocol: 'messages' }],
    } })
    try {
      await ctx.use(DefaultModel, saved)
      refresh(model)
      assert.deepEqual(ctx.agentDefaultModel.currentSelection(),
        { ...saved, provider: provider === 'personal-provider' ? provider : 'myarthub-messages' })
      refresh('claude-sonnet-4-6@other')
      assert.deepEqual(ctx.agentDefaultModel.currentSelection(), saved)
    } finally { await ctx.fiber.dispose() }
  }
})

test('recommendation restore changes subsequent selections without overwriting the saved personal choice', async () => {
  const ctx = new Context()
  try {
    await ctx.use(DefaultModel, { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
    const updates = []
    ctx.on('llm/models-updated', provider => {
      updates.push({ provider, selection: ctx.agentDefaultModel.currentSelection() })
    })
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: false } })
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-responses', model: 'official-text' })
    assert.deepEqual(updates, [{
      provider: 'myarthub-responses', selection: { provider: 'myarthub-responses', model: 'official-text' },
    }])
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: true } })
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
    assert.equal(updates.length, 2)
    assert.deepEqual(updates[1].selection, ctx.agentDefaultModel.currentSelection())
  } finally {
    await ctx.fiber.dispose()
  }
})

// Exercise the upstream save path with an in-memory entry, without a profile file.
async function mountWithEditor(ctx, saved, edit) {
  ctx.provide('configEditor', { edit })
  const fiber = await ctx.use(DefaultModel, saved)
  Object.defineProperty(fiber, 'entry', { configurable: true, value: { id: 'fixture' } })
}

test('a failed profile write cannot reactivate the older personal default on restart', async t => {
  const ctx = new Context()
  const saved = { provider: 'myarthub-chat', model: 'old' }
  const official = { provider: 'myarthub-responses', model: 'official-text' }
  try {
    await mountWithEditor(ctx, saved, async (_entry, change) => {
      assert.equal(change().model, 'new')
      throw new Error('read-only document')
    })
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: false } })
    const send = t.mock.method(process, 'send')
    await assert.rejects(ctx.agentDefaultModel.saveSelection({ ...saved, model: 'new' }), /read-only document/)
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), official)
    assert.equal(send.mock.callCount(), 0, 'the native personal-default flag must stay off')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('a missing configuration editor does not promote an unrelated old profile', async t => {
  const ctx = new Context()
  try {
    await ctx.use(DefaultModel, { provider: 'myarthub-chat', model: 'old' })
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: false } })
    const send = t.mock.method(process, 'send')
    await ctx.agentDefaultModel.saveSelection({ provider: 'myarthub-chat', model: 'new' })
    assert.equal(send.mock.callCount(), 0)
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-responses', model: 'official-text' })
  } finally {
    await ctx.fiber.dispose()
  }
})

test('restoring the recommendation while a profile write is pending supersedes that save', async t => {
  const ctx = new Context()
  const saved = { provider: 'myarthub-chat', model: 'personal' }
  const writing = Promise.withResolvers()
  const finish = Promise.withResolvers()
  try {
    await mountWithEditor(ctx, saved, () => {
      writing.resolve()
      return finish.promise
    })
    const send = t.mock.method(process, 'send')
    const pending = ctx.agentDefaultModel.saveSelection(saved)
    await writing.promise
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: false } })
    finish.resolve()
    await pending
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-responses', model: 'official-text' })
    assert.equal(send.mock.callCount(), 0)
    await ctx.agentDefaultModel.saveSelection(saved)
    assert.equal(send.mock.callCount(), 1)
    assert.equal(send.mock.calls[0].arguments[0].action, 'personal-default')
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), saved)
  } finally {
    finish.resolve()
    await ctx.fiber.dispose()
  }
})

test('a real Loader composition starts the empty product default from a local cordis.yml', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-default-loader-'))
  const config = join(root, 'cordis.yml')
  await writeFile(config, JSON.stringify([
    { id: 'myarthub-default-model', name: new URL('../src/default-model.mjs', import.meta.url).href, config: {} },
  ]))
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  try {
    await ctx.use(Loader)
    await ctx.loader.create({
      name: new URL('../../../vendor/include/lib/index.js', import.meta.url).href,
      config: { path: pathToFileURL(config).href },
    })
    await ctx.loader.await()
    assert.ok(ctx.get('agentDefaultModel'), 'the product service must load through the real YAML include: ' + JSON.stringify(
      [...ctx.loader.entries()].map(entry => ({ id: entry.id, name: entry.options.name, state: entry.fiber?.state, error: entry.fiber?.error?.message })),
    ))
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-responses', model: 'official-text' })
  } finally {
    await ctx.fiber.dispose()
  }
})
