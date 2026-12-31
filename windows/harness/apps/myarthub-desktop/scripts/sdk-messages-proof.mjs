/** Built-artifact regression: exercise every published Messages model against a loopback-only fixture. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { providerProfiles } from '../lib/plugin.mjs'
import { createBroker } from '../src/broker.mjs'
const release = JSON.parse(await readFile(new URL('../resources/official-models.json', import.meta.url), 'utf8'))
const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
const results = [], requests = []
const broker = await createBroker('https://myarthub.test', { credential: 'mahd_' + 'a'.repeat(43) }, async (url, init) => {
  const body = JSON.parse(init.body)
  requests.push({ path: new URL(url).pathname + new URL(url).search, model: body.model, hasTools: body.tools?.length > 0, thinking: body.thinking?.type, betaHeader: init.headers['anthropic-beta'] })
  const sse = event('message_start', { message: { id: 'msg_local_fixture', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } })
    + event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    + event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } })
    + event('content_block_stop', { index: 0 })
    + event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
    + event('message_stop', {})
  return new Response(sse, { headers: { 'content-type': 'text/event-stream' } })
})
try {
  const profiles = providerProfiles({ origin: broker.origin, epoch: broker.epoch }, release.content)
  const messages = profiles.get('myarthub-messages')
  assert.equal(messages.baseURL, broker.origin)
  for (const model of await messages.piProvider.getModels()) {
    const received = []
    const events = messages.piProvider.streamSimple(model, {
      messages: [{ role: 'system', content: '', timestamp: 0, toolsAdded: [{ name: 'fixture_tool', description: 'Loopback only', parameters: { type: 'object', properties: { value: { type: 'string' } } } }] },
        { role: 'user', content: [{ type: 'text', text: 'Loopback fixture' }], timestamp: Date.now() }],
    }, { apiKey: broker.access, maxTokens: 4096, reasoning: 'high', maxRetries: 0,
      headers: { ...messages.headers, 'anthropic-beta': 'fixture-extension' }, timeoutMs: 10000 })
    for await (const item of events) received.push(item.type)
    assert.ok(received.includes('done'), `Messages model ${model.id} did not finish: ${received}`)
    results.push({ model: model.id, terminal: received.at(-1), sdkAttempts: requests.filter(request => request.model === model.id).length })
  }
  assert.ok(results.length > 0)
  assert.ok(results.every(result => result.sdkAttempts === 1))
  assert.ok(requests.every(request => request.path === '/api/desktop/v1/messages?beta=true' && request.hasTools && request.betaHeader?.includes('fixture-extension')), JSON.stringify(requests))
  const proof = { configVersion: release.version, paidCalls: 0, results, requests }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(proof, null, 2) + '\n')
  console.log(JSON.stringify(proof, null, 2))
} finally { await broker.close() }
