import assert from 'node:assert/strict'
import test from 'node:test'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { apply } from '../src/plugin.mjs'
import { persistentHeader } from '../src/persistent.mjs'

test('a summary drops the inherited Persistent mode without changing the conversation or its tools', async t => {
  const route = { provider: 'myarthub-responses', model: 'gpt-6.3-astra@sale' }
  const model = {
    kind: 'text', publicId: route.model, name: 'Astra', protocol: 'responses', capabilities: { tools: true },
    adapter: { contextWindow: 128000, maxInputTokens: 120000, maxOutputTokens: 8000 },
  }
  const connected = Object.getOwnPropertyDescriptor(process, 'connected')
  const send = process.send
  Object.defineProperty(process, 'connected', { configurable: true, value: true })
  process.send = message => {
    assert.equal(message.action, 'initialize')
    process.emit('message', { type: 'myarthub-reply', requestId: message.requestId, value: {
      content: { defaults: { text: route.model }, models: [model] }, origin: 'https://fixture.invalid', epoch: 'fixture',
    } })
  }
  t.after(() => {
    if (connected) Object.defineProperty(process, 'connected', connected)
    else delete process.connected
    if (send) process.send = send
    else delete process.send
  })

  // Stop at the SDK boundary, before any transport or model call.
  const calls = []
  t.mock.method(PiAiAdapter.prototype, 'stream', function* (input) {
    const profile = this.config.profiles().get(input.provider)
    const headers = this.config.prepareHeaders(input, new Headers(profile.headers))
    calls.push({ input, headers })
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  let adapter
  await apply({
    on() {}, get() {}, effect(register) { t.after(register()) },
    llm: { registerAdapter(_providers, instance) { adapter = instance } },
  })
  const prepared = await adapter.prepareCall(route.provider, route.model)
  const tools = [{ name: 'fixture_tool' }]
  const request = Object.freeze({ ...route, sessionId: 'fixture', reasoningEffort: 'persistent', messages: [], tools })
  const summary = Object.freeze({ ...request, purpose: 'compaction', maxTokens: 4096 })
  await Array.fromAsync(prepared.stream(summary))
  await Array.fromAsync(adapter.stream(request))
  await Array.fromAsync(adapter.stream(summary))
  await Array.fromAsync(prepared.stream({ ...summary, reasoningEffort: 'high' }))

  assert.equal(calls.length, 4)
  for (const { input, headers } of [calls[0], calls[2]]) {
    assert.equal(headers.has(persistentHeader), false)
    assert.equal(headers.has('x-prism-usage-effort'), false)
    assert.equal(input.reasoningEffort, undefined)
    assert.equal(input.maxTokens, 4096)
    assert.equal(input.purpose, 'compaction')
    assert.deepEqual(input.tools, tools)
  }
  assert.equal(calls[1].headers.get(persistentHeader), '1')
  assert.equal(calls[1].headers.get('x-prism-usage-effort'), 'persistent')
  assert.equal(calls[3].input.reasoningEffort, 'high')
  assert.equal(calls[3].headers.get('x-prism-usage-effort'), 'high')
})
