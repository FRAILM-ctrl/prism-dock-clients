import SessionStore from '../../../packages/core/session-store/lib/index.js'
import SessionData from '../../../packages/session/session-data-persisted/lib/index.js'
import * as NativeToolExecutor from '../../../packages/core/tool-registry-native/lib/index.js'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as myarthub from '../lib/plugin.mjs'
import { createBroker } from '../src/broker.mjs'

const load = name => import('../../../packages/'+(name==='session-projection'?'session':name==='llm-retry'?'llm':'core')+'/'+name+'/lib/index.js')
const [sessions, projections, systemPrompt, agents, agentLoop, retry] = await Promise.all(
  ['session', 'session-projection', 'system-prompt', 'agent', 'agent-loop', 'llm-retry'].map(load),
)
const content = { defaults: { text: 'fixture-responses', image: 'fixture-image' }, models: [
  ...['chat', 'responses', 'messages'].map(protocol => ({
    publicId: 'fixture-' + protocol, name: protocol, kind: 'text', protocol,
    capabilities: { tools: true, vision: false }, adapter: { contextWindow: 8192, maxOutputTokens: 256 },
  })),
  { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { sizes: ['1024x1024'], qualities: ['auto'] } },
] }
const requests = []
let respond = () => { throw new Error('Preparing a call must not contact an upstream') }
const broker = await createBroker('https://myarthub.test', { credential: 'mahd_' + 'a'.repeat(43) }, async (url, init) => {
  requests.push({ path: url.pathname, body: JSON.parse(init.body) })
  return respond(requests.length)
})
const oldSend = process.send, oldConnected = Object.getOwnPropertyDescriptor(process, 'connected')
Object.defineProperty(process, 'connected', { configurable: true, value: true })
process.send = message => queueMicrotask(() => process.emit('message', {
  type: 'myarthub-reply', requestId: message.requestId,
  value: { content, origin: broker.origin, epoch: broker.epoch, access: broker.access },
}))
const ctx = new Context()
after(async () => {
  await ctx.fiber.dispose()
  process.send = oldSend
  if (oldConnected) Object.defineProperty(process, 'connected', oldConnected)
  else delete process.connected
  await broker.close()
})
await ctx.plugin(LlmRuntime)
await ctx.plugin(SessionStore)
await ctx.plugin(SessionData)
await ctx.plugin(projections.default)
await ctx.plugin(systemPrompt.default)
await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
await ctx.plugin(agents.default)
await ctx.plugin(retry)
await ctx.plugin(agentLoop.default, {})
await myarthub.apply(ctx)

for (const protocol of ['chat', 'responses', 'messages']) {
  test(`MyArtHub ${protocol} prepared calls inherit the official bounded retry defaults`, async () => {
    const prepared = await ctx.llm.prepareCall({ provider: 'myarthub-' + protocol, model: 'fixture-' + protocol })
    assert.deepEqual(prepared.retryPolicy, {
      mode: 'normal', maxRetries: 5,
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1,
    })
  })
}

function success() {
  const item = { type: 'message', id: 'msg_retry', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Recovered text.', annotations: [] }] }
  const response = { id: 'resp_retry', status: 'completed', output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
  const event = (type, value) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`
  return new Response(event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
    + event('response.output_item.added', { output_index: 0, item: { ...item, content: [] } })
    + event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: 'Recovered text.' })
    + event('response.output_item.done', { output_index: 0, item })
    + event('response.completed', { response }), { headers: { 'content-type': 'text/event-stream' } })
}
function failure(status) {
  return Response.json({ error: { message: status === 401 ? 'Invalid fixture credential' : 'Temporary fixture outage',
    type: status === 401 ? 'authentication_error' : 'server_error' } }, { status })
}
async function send(id, response) {
  requests.length = 0
  respond = response
  const agent = await ctx.agentLoop.create(sessions.SessionId(id), {
    provider: 'myarthub-responses', model: 'fixture-responses',
  })
  agent.followup(createUserMessage({
    content: [{ type: 'text', text: 'Use the original text request' }], source: { kind: 'user' },
  }))
  await agent.whenIdle()
  return { agent, events: agent.session.snapshotEvents() }
}

test('transient MyArtHub HTTP failures recover through the official retry plugin', { timeout: 60000 }, async () => {
  const { agent, events } = await send('retry-transient', attempt => attempt === 1 ? failure(503) : success())
  assert.equal(requests.length, 2)
  assert.deepEqual(requests.map(request => request.path), ['/v1/responses', '/v1/responses'])
  assert.deepEqual(requests[1].body, requests[0].body)
  assert.deepEqual(events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code), ['SERVER'])
  assert.equal(events.filter(event => event.type === 'step/start').length, 1)
  assert.deepEqual(agent.session.deriveMessages().at(-1).content, [{ type: 'text', text: 'Recovered text.' }])
  assert.equal(events.at(-1).data.reason.kind, 'completed')
})

test('MyArtHub stops after five retries instead of making a seventh request', { timeout: 60000 }, async () => {
  const { events } = await send('retry-exhausted', () => failure(503))
  assert.equal(requests.length, 6)
  const scheduled = events.filter(event => event.type === 'llm/retry')
  assert.deepEqual(scheduled.map(event => event.data.retry), [1, 2, 3, 4, 5])
  assert.ok(scheduled.every(event => event.data.maxRetries === 5 && event.data.failure.code === 'SERVER'))
  assert.equal(events.filter(event => event.type === 'step/start').length, 1)
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(events.at(-1).data.reason.error.code, 'SERVER')
})

test('MyArtHub authentication failures do not consume the automatic retry budget', { timeout: 60000 }, async () => {
  const { events } = await send('retry-auth', () => failure(401))
  assert.equal(requests.length, 1)
  assert.equal(events.filter(event => event.type === 'llm/retry').length, 0)
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(events.at(-1).data.reason.error.code, 'MYARTHUB_AUTH')
})
