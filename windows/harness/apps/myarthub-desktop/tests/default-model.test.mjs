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
const entered = Promise.withResolvers()
const previousSend = process.send
const previousConnected = Object.getOwnPropertyDescriptor(process, 'connected')
Object.defineProperty(process, 'connected', { configurable: true, value: true })
process.send = message => {
  if (message.action === 'initialize') entered.resolve(message)
  else if (message.action === 'personal-default') process.emit('message', { type: 'myarthub-reply', requestId: message.requestId, value: {} })
  else throw new Error('Unexpected native operation in model selection test')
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
  let pending
  class ObservedDefaultModel extends DefaultModel {
    constructor(context, config) { super(context, config); pending = this }
  }
  let mounted = false
  const mounting = ctx.plugin(ObservedDefaultModel, { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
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
    if (!answered) process.emit('message', { type: 'myarthub-reply', requestId: message.requestId, value: initial })
    await mounting.catch(() => {})
    await ctx.fiber.dispose()
  }
})

test('empty product settings use the initialized official choice even when the account has a personal-default flag', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(DefaultModel, {})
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

test('recommendation restore changes subsequent selections without overwriting the saved personal choice', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(DefaultModel, { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: false } })
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'myarthub-responses', model: 'official-text' })
    process.emit('message', { type: 'myarthub-default-policy', value: { manualDefault: true } })
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), { provider: 'personal-provider', model: 'personal-model', reasoningEffort: 'high' })
  } finally {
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
    await ctx.plugin(Loader)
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
