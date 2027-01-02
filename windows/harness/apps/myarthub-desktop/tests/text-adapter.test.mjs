import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../lib/plugin.mjs'
import { createBroker } from '../src/broker.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { TokenPreferences } from '../src/token-preferences.mjs'

const content = { defaults: { text: 'fixture-text', image: 'fixture-image' }, models: [
  { publicId: 'fixture-text', name: 'Text', kind: 'text', protocol: 'responses', capabilities: { tools: true, vision: false },
    adapter: { contextWindow: 8192, maxOutputTokens: 256 } },
  { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { sizes: ['1024x1024'], qualities: ['auto'] } },
] }
const requests = [], geminiRequests = [], chatRequests = [], messageRequests = []
const broker = await createBroker('https://myarthub.test', { credential: 'mahd_' + 'a'.repeat(43) }, async (url, init) => {
  assert.equal(new Headers(init.headers).has('x-prism-model-default'), false)
  assert.equal(new Headers(init.headers).has('x-prism-thinking'), false)
  assert.equal(new Headers(init.headers).has('x-prism-token-limits'), false)
  const headers = { 'content-type': 'text/event-stream' }
  if (url.pathname === '/v1/chat/completions') {
    const body = JSON.parse(init.body)
    chatRequests.push(body)
    const packet = { id: 'chatcmpl-fixture', model: body.model, object: 'chat.completion.chunk', created: 1,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'Done' }, finish_reason: 'stop' }] }
    return new Response(`data: ${JSON.stringify(packet)}\n\ndata: [DONE]\n\n`, { headers })
  }
  if (url.pathname === '/v1/messages') {
    const body = JSON.parse(init.body)
    assert.ok(new Headers(init.headers).has('anthropic-version'))
    assert.ok(Array.isArray(body.messages) && body.max_tokens > 0)
    assert.equal(body.input, undefined)
    messageRequests.push(body)
    const packets = [
      { type: 'message_start', message: { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ]
    return new Response(packets.map(p => `event: ${p.type}\ndata: ${JSON.stringify(p)}\n\n`).join(''), { headers })
  }
  if (url.pathname.startsWith('/v1beta/')) {
    geminiRequests.push({ url: url.pathname + url.search, body: JSON.parse(init.body) })
    const body = geminiRequests.at(-1).body
    const end = body.contents?.[0]?.parts?.[0]?.text
    if (end === 'fixture:MAX_TOKENS' || end === 'fixture:CONTINUATION') {
      const count = body.generationConfig?.maxOutputTokens
      const packet = {
        candidates: [{ index: 0, content: { role: 'model', parts: [] }, finishReason: end.slice(8) }],
        usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 0, thoughtsTokenCount: count, totalTokenCount: 400 + count },
      }
      return new Response('data: ' + JSON.stringify(packet) + '\n\n', { headers })
    }
    const data = { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Gemini completed.' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 6000, cachedContentTokenCount: 4096, candidatesTokenCount: 3, totalTokenCount: 6003 } }
    return new Response(`data: ${JSON.stringify(data)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }
  assert.equal(new Headers(init.headers).has('x-myarthub-persistent'), false)
  requests.push(JSON.parse(init.body))
  const item = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Summary completed.', annotations: [] }] }
  const response = { id: 'resp_fixture', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
  const event = (type, value) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`
  return new Response(event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
    + event('response.output_item.added', { output_index: 0, item: { ...item, content: [] } })
    + event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: 'Summary completed.' })
    + event('response.output_item.done', { output_index: 0, item })
    + event('response.completed', { response }), { headers: { 'content-type': 'text/event-stream' } })
})
const events = new Context(), disposers = []
const oldSend = process.send, oldConnected = Object.getOwnPropertyDescriptor(process, 'connected')
Object.defineProperty(process, 'connected', { configurable: true, value: true })
process.send = message => queueMicrotask(() => process.emit('message', {
  type: 'myarthub-reply', requestId: message.requestId,
  value: message.action==='media-open'?{token:'ephemeral',markers:['#media-file#']}:{ content, origin: broker.origin, epoch: broker.epoch, access: broker.access },
}))
let adapter
await apply({
  get() {},
  on(...args) { const dispose = events.on(...args); disposers.push(dispose); return dispose },
  effect(factory) { disposers.push(factory()) },
  llm: { registerAdapter(_providers, instance) { adapter = instance; return { replace() {} } } },
  tools: { register() { return () => {} } },
})
after(async () => {
  for (const dispose of disposers) dispose?.()
  process.send = oldSend
  if (oldConnected) Object.defineProperty(process, 'connected', oldConnected)
  else delete process.connected
  await broker.close()
})

test('compaction requests without a real human message use the original prepared adapter', async () => {
  const prepared = await adapter.prepareCall('myarthub-responses', 'fixture-text')
  const chunks = []
  for await (const chunk of prepared.stream({
    provider: 'myarthub-responses', model: 'fixture-text', sessionId: 'fixture-session', purpose: 'compaction',
    messages: [{ id: 'compaction-input', role: 'user', content: [{ type: 'text', text: 'Summarize the completed work' }] }],
  })) chunks.push(chunk)
  assert.ok(chunks.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'stop'), JSON.stringify(chunks))
  assert.equal(requests.length, 1)
  assert.match(JSON.stringify(requests[0].input), /Summarize the completed work/)
})

test('official configuration updates preserve a prepared call and reach the next text request', async () => {
  const start = requests.length
  const prepared = await adapter.prepareCall('myarthub-responses', 'fixture-text')
  const next = structuredClone(content)
  next.defaults.text = next.models[0].publicId = 'fixture-next-text'
  process.emit('message', { type: 'myarthub-config', value: next })
  const options = { provider: 'myarthub-responses', model: 'fixture-text', sessionId: 'fixture-session',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Continue with the existing context' }] }] }
  try {
    for (const stream of [prepared.stream(options), adapter.stream({ ...options, model: 'fixture-next-text' })]) {
      const chunks = []
      for await (const chunk of stream) chunks.push(chunk)
      assert.ok(chunks.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'stop'), JSON.stringify(chunks))
    }
    assert.deepEqual(requests.slice(start).map(request => request.model), ['fixture-text', 'fixture-next-text'])
  } finally { process.emit('message', { type: 'myarthub-config', value: content }) }
})

test('official Gemini config streams a native Cursor request and reports cached input', async () => {
  const model = 'gemini-4-argon-cursor'
  const next = { ...content, models: [...content.models, {
    ...content.models[0], publicId: model, protocol: 'gemini', capabilities: { tools: false, vision: false },
  }] }
  process.emit('message', { type: 'myarthub-config', value: next })
  try {
    const chunks = []
    for await (const chunk of adapter.stream({ model, provider: 'myarthub-gemini', sessionId: 'fixture-session',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Test the installed adapter' }] }],
      tools: [{ name: 'fixture_tool', description: 'Fixture only', parameters: { type: 'object', properties: {} } }],
    })) chunks.push(chunk)
    assert.ok(chunks.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'stop'), JSON.stringify(chunks))
    assert.match(JSON.stringify(chunks), /Gemini completed/)
    assert.ok(chunks.some(chunk => chunk.type === 'usage' && chunk.usage.cacheReadTokens === 4096), JSON.stringify(chunks))
    assert.equal(geminiRequests.length, 1)
    assert.equal(geminiRequests[0].url, '/v1beta/models/gemini-4-argon-cursor:streamGenerateContent?alt=sse')
    assert.match(JSON.stringify(geminiRequests[0].body.contents), /Test the installed adapter/)
    assert.ok(!geminiRequests[0].body.tools?.length, 'Gemini models with tools disabled send no tool declarations')
  } finally { process.emit('message', { type: 'myarthub-config', value: content }) }
})

for (const code of ['CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED']) {
  test(`MyArtHub leaves ${code} available to Harness recovery`, async () => {
    const reached = []
    const dispose = events.on('agent/request-error', (request, next) => {
      if (request.failure.code !== code) return next()
      reached.push(request.failure.code)
      return { kind: 'retry' }
    })
    try {
      const result = await events.waterfall('agent/request-error',
        { provider: 'myarthub-responses', failure: { code, message: 'fixture recovery' } }, () => undefined)
      assert.deepEqual(reached, [code])
      assert.deepEqual(result, { kind: 'retry' })
    } finally { dispose() }
  })
}

test('prepared and regular media calls bind attachment markers at the correct user turn', async () => {
  for (const protocol of ['gemini','responses']) {
    const selected={...content.models[0],protocol,capabilities:{audio:true,tools:true}}
    const target=protocol==='gemini'?geminiRequests:requests
    process.emit('message',{type:'myarthub-config',value:{...content,models:[selected,content.models[1]]}})
    try {
      const provider='myarthub-'+protocol
      const prepared=await adapter.prepareCall(provider,selected.publicId)
      const ref={name:'sample.wav',bytes:128,attachmentId:'sha256:'+'0'.repeat(64)}
      const input={provider,model:selected.publicId,sessionId:'fixture-session',messages:[
        {role:'user',content:[{type:'text',text:'Analyze the sound'},{type:'file',attachment:ref}]}
      ]}
      const chunks=[]
      for await (const item of prepared.stream(input))chunks.push(item)
      assert.ok(chunks.some(c=>c.type==='finish'&&c.reason.kind==='stop'),JSON.stringify(chunks))
      assert.match(JSON.stringify(target.at(-1)),/#media-file#/)
      assert.ok(!JSON.stringify(target.at(-1)).includes('sha256:'))
      assert.equal(input.messages[0].content[1].type,'file')
    } finally {process.emit('message',{type:'myarthub-config',value:content})}
  }
})

test('Persistent is an explicit Responses choice and stays isolated across concurrent calls and config refresh', async () => {
  const provider = 'myarthub-responses'
  const model = 'gpt-6.3-astra'
  const astra = { ...content.models[0], publicId: model,
    adapter: { ...content.models[0].adapter, reasoningEfforts: { high: 'high', max: 'max' } } }
  const next = { ...content, models: [...content.models, astra, { ...astra, publicId: model + '-sale' }] }
  const update = value => process.emit('message', { type: 'myarthub-config', value })
  const options = { provider, model, sessionId: 'fixture-persistent', reasoningEffort: 'persistent',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Test persistence' }] }],
    tools: [{ name: 'fixture_tool', description: 'Fixture only', parameters: { type: 'object', properties: {} } }],
  }
  async function consume(stream) {
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    assert.ok(chunks.some(chunk => chunk.type === 'finish' && chunk.reason.kind === 'stop'), JSON.stringify(chunks))
  }
  update(next)
  try {
    const prepared = await adapter.prepareCall(provider, model)
    const info = await adapter.resolveModel(provider, model + '-sale')
    for (const view of [prepared.model, info]) {
      assert.deepEqual(view.reasoning.efforts.map(level => level.id), ['high', 'max', 'ultra', 'persistent'])
      assert.notEqual(view.reasoning.defaultEffort, 'persistent')
    }
    assert.equal((await adapter.resolveModel(provider, 'fixture-text')).reasoning, undefined)
    const start = requests.length
    await Promise.all([
      consume(prepared.stream(options)),
      consume(adapter.stream({ ...options, reasoningEffort: 'max' })),
      consume(adapter.stream({ ...options, model: model + '-sale' })),
      consume(adapter.stream({ ...options, reasoningEffort: undefined })),
    ])
    const sent = requests.slice(start)
    assert.equal(sent.length, 4)
    const persistent = sent.filter(r => r.reasoning?.experimental?.persistent?.deadline === '24h')
    assert.equal(persistent.length, 2)
    assert.deepEqual(new Set(persistent.map(r => r.model)), new Set([model, model + '-sale']))
    for (const r of persistent) {
      assert.equal(r.reasoning.effort, undefined)
      assert.equal(r.reasoning.context, 'all_turns')
      assert.deepEqual(r.reasoning.experimental, { persistent: { deadline:'24h' } })
      assert.equal(r.input[0].tools[0].name,'clock')
      assert.deepEqual(r.tools.filter(t => t.type === 'clock'), [])
      assert.ok(r.tools.some(t => t.name === 'fixture_tool'))
      if (r.store === false) assert.ok(r.include.includes('reasoning.encrypted_content'))
    }
    const fixed = sent.filter(r => r.reasoning?.experimental?.persistent === undefined)
    assert.ok(fixed.some(r => r.reasoning?.effort === 'max'))
    assert.ok(fixed.every(r => !r.tools.some(t => t.type === 'clock')))
    update({ ...content, models: [...content.models, { ...astra, capabilities: { persistent: false } }] })
    assert.ok(!(await adapter.resolveModel(provider, model)).reasoning.efforts.some(e => e.id === 'persistent'))
    assert.throws(() => adapter.stream(options), /Persistent/)
    await consume(prepared.stream(options))
    assert.equal(requests.at(-1).reasoning.experimental?.persistent?.deadline, '24h')
    assert.equal(requests.at(-1).reasoning.effort, undefined)
  } finally { update(content) }
})


test('site catalog preserves allowed tools and history through all four adapter dispatch paths', async () => {
  for (const type of ['openai', 'openai-response', 'anthropic', 'gemini']) {
    const id = type === 'gemini' ? 'gemini-2.5-flash' : 'fixture-' + type
    const row = {id, supported_endpoint_types:[type], capabilities:{tools:true,audio:true}}
    const [model] = siteCatalog({data:[row]}).models
    const options = {messages:[], provider:'myarthub-'+model.protocol, model:id,
      tools:[{name:'local_read'}], toolHistory:[{name:'local_read'}]}
    const observe = async function* (input) { yield {type:'observed', input} }
    const [allowed] = await Array.fromAsync(adapter.dispatch(options,model,(_control, input) => observe(input)))
    assert.deepEqual(allowed.input.tools,options.tools)
    assert.deepEqual(allowed.input.toolHistory,options.toolHistory)
    assert.equal(model.capabilities.audio,true)
    const [denied] = siteCatalog({data:[row,{...row,capabilities:{tools:false}}]}).models
    const [filtered] = await Array.fromAsync(adapter.dispatch(options,denied,(_control, input) => observe(input)))
    assert.equal(filtered.input.tools,undefined)
    assert.equal(filtered.input.toolHistory,undefined)
  }
})

test('untouched Astra calls carry no effort, explicit effort stays on this call only', async () => {
  const model = 'gpt-6.3-astra@sale'
  const catalog = siteCatalog({ data: [{ id: model, supported_endpoint_types: ['openai-response'] }] })
  const provider = 'myarthub-responses'
  process.emit('message', { type: 'myarthub-config', value: catalog })
  try {
    const view = await adapter.resolveModel(provider, model)
    assert.equal(view.reasoning.defaultEffort, undefined)
    assert.deepEqual(view.reasoning.efforts.map(item => item.id), ['low','medium','high','xhigh','max','ultra','persistent'])
    const start = requests.length
    for (const selection of [{}, { reasoningEffort: 'high' }, {}]) {
      const stream = adapter.stream({ provider, model, ...selection, sessionId: 'fixture-autonomy',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Local test' }] }], tools: [] })
      for await (const chunk of stream) if (chunk.type === 'finish') assert.equal(chunk.reason.kind, 'stop')
    }
    assert.deepEqual(requests.slice(start).map(row => row.reasoning?.effort), [undefined, 'high', undefined])
  } finally { process.emit('message', { type: 'myarthub-config', value: content }) }
})

function updateModels(value) {
  process.emit('message', { type: 'myarthub-config', value })
}

async function exercise({ id, endpoints, levels, read, expected }) {
  const catalog = siteCatalog({ data: [{ id, supported_endpoint_types: endpoints }] })
  const { protocol } = catalog.models[0]
  const log = { gemini: geminiRequests, messages: messageRequests, responses: requests, chat: chatRequests }[protocol]
  const provider = 'myarthub-' + protocol
  updateModels(catalog)
  try {
    const prepared = await adapter.prepareCall(provider, id)
    const live = await adapter.resolveModel(provider, id)
    assert.deepEqual(live.reasoning, prepared.model.reasoning)
    assert.equal(live.reasoning.defaultEffort, undefined)
    assert.deepEqual(live.reasoning.efforts.map(item => item.id), levels)
    const offset = log.length
    for (const [index, effort] of [undefined, ...levels, undefined].entries()) {
      const options = { provider, model: id, sessionId: 'fixture-levels',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Local only' }] }],
        ...(effort ? { reasoningEffort: effort } : {}) }
      const chunks = await Array.fromAsync((index % 2 ? prepared : adapter).stream(options))
      assert.equal(chunks.at(-1)?.reason?.kind, 'stop', JSON.stringify(chunks.at(-1)))
    }
    const sent = log.slice(offset)
    assert.equal(sent.length, levels.length + 2)
    if (protocol !== 'gemini') assert.ok(sent.every(body => body.model === id))
    else assert.ok(sent.every(row => row.url.includes('/models/' + id + ':')))
    const bodies = sent.map(row => protocol === 'gemini' ? row.body : row)
    assert.deepEqual(bodies.map(read), [undefined, ...expected, undefined])
    for (const body of [bodies[0], bodies.at(-1)]) {
      for (const value of [body.reasoning?.effort, body.reasoning_effort, body.thinking, body.enable_thinking,
        body.output_config?.effort, body.generationConfig?.thinkingConfig]) assert.equal(value, undefined)
    }
  } finally { updateModels(content) }
}

const mixed = ['openai', 'openai-response', 'anthropic']
const full = ['low', 'medium', 'high', 'xhigh', 'max']
const binary = ['disabled', 'enabled']
const responseEffort = body => body.reasoning?.effort
for (const [id, levels, expected = levels] of [
  ['minimax-m3.1-flash@cn-low', full],
  ['MiniMax-M3.1-Flash@minimax-official', full],
  ['MiniMax-M3@minimax-official', binary, ['none', 'high']],
  ['mimo-v2.6-pro@cn-low', binary, ['none', 'high']],
  ['deepseek-v4-1-flash-261017@cn-low', ['disabled', 'low', 'high', 'max'], ['none', 'low', 'high', 'max']],
  ['glm-5.4@cn-low', ['low', 'high', 'max']],
  ['kimi-k3.1-pro@cn-low', ['low', 'high', 'max']],
  ['grok-4.7@cn-low', ['low', 'medium', 'high', 'xhigh']],
  ['step-5-preview@cn-low', ['low', 'medium', 'high']],
  ['[Vertex AI Express]gemini-3.1-pro-preview@gemini-count', ['low', 'medium', 'high']],
  ['[官逆]gemini-4-neon-tools@gemini-count', ['low', 'medium', 'high', 'xhigh']],
]) {
  test(id + ' sends each explicit effort over Responses without changing its public ID', () =>
    exercise({ id, endpoints: id.includes('gemini') ? ['gemini', 'openai-response'] : mixed, levels, read: responseEffort, expected }))
}

for (const [id, levels] of [
  ['claude-opus-5-6@quick-enterprise', full],
  ['claude-sonnet-4-6@max', ['low', 'medium', 'high', 'max']],
]) {
  test(id + ' sends mixed and unadvertised routes only to /v1/messages', async () => {
    for (const endpoints of [mixed, undefined]) {
      const before = [messageRequests.length, requests.length, chatRequests.length]
      await exercise({ id, endpoints, levels, read: body => body.output_config?.effort, expected: levels })
      assert.deepEqual([messageRequests.length, requests.length, chatRequests.length],
        [before[0] + levels.length + 2, before[1], before[2]])
    }
  })
}

test('unavailable Claude and stale OpenAI selections stop before dispatch while a manual route still works', async () => {
  const id = 'claude-sonnet-4-6@max'
  const catalog = siteCatalog({ data: [
    { id, supported_endpoint_types: mixed },
    { id: 'claude-sonnet-4-6@blocked', supported_endpoint_types: ['openai'] },
    { id: 'fixture-chat', supported_endpoint_types: ['openai'] },
  ] })
  const manual = 'claude-sonnet-4-6@local'
  catalog.models.push({ ...catalog.models[0], publicId: manual, protocol: 'responses' })
  const counts = () => [messageRequests.length, requests.length, chatRequests.length, geminiRequests.length]
  const before = counts()
  const input = { sessionId: 'fixture-routes', messages: [{ role: 'user', content: [{ type: 'text', text: 'Local only' }] }] }
  updateModels(catalog)
  try {
    for (const model of [id, 'claude-sonnet-4-6@blocked']) {
      for (const provider of ['myarthub-chat', 'myarthub-responses']) {
        assert.throws(() => adapter.stream({ ...input, provider, model }), /模型线路/)
        await assert.rejects(adapter.prepareCall(provider, model))
      }
    }
    assert.deepEqual(counts(), before)
    const chunks = await Array.fromAsync(adapter.stream({ ...input, provider: 'myarthub-responses', model: manual }))
    assert.equal(chunks.at(-1)?.reason.kind, 'stop')
    assert.equal(requests.at(-1).model, manual)
    assert.deepEqual(counts(), [before[0], before[1] + 1, before[2], before[3]])
  } finally { updateModels(content) }
})

for (const [id, endpoints, levels, read, expected] of [
  ['minimax-m3.1-flash@cn-low', ['openai'], full, body => body.reasoning_effort, full],
  ['MiniMax-M3', ['openai'], binary, body => body.thinking?.type, ['disabled', 'adaptive']],
  ['mimo-v2.6-pro', ['openai'], binary, body => body.thinking?.type, binary],
  ['claude-opus-4-8-thinking@max', ['anthropic'], full, body => body.output_config?.effort, full],
  ['claude-sonnet-4-5', ['anthropic'], ['disabled', 'low', 'medium', 'high'],
    body => body.thinking?.budget_tokens ?? body.thinking?.type, ['disabled', 12800, 32000, 51200]],
  ['claude-opus-4-5-20251101', ['anthropic'], ['low', 'medium', 'high'], body => body.output_config?.effort, ['low', 'medium', 'high']],
  ['gemini-helium@gemini-count', ['gemini'], ['minimal', 'low', 'medium', 'high', 'xhigh'],
    body => body.generationConfig?.thinkingConfig?.thinkingLevel, ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH']],
  ['gemini-2.5-flash', ['gemini'], ['disabled', 'minimal', 'low', 'medium', 'high'],
    body => body.generationConfig?.thinkingConfig?.thinkingBudget, [0, 128, 2048, 8192, 24576]],
]) {
  test(id + ' uses ' + endpoints[0] + ' native controls and clears them after selection', () =>
    exercise({ id, endpoints, levels, read, expected }))
}

test('auto-review routes stay fixed even under generic reasoning and persistent declarations', async () => {
  const provider = 'myarthub-responses', model = 'codex-auto-review@enterprise'
  const row = { id: model, supported_endpoint_types: mixed, reasoning_levels: ['low', 'high'] }
  const catalog = siteCatalog({ data: [row] })
  catalog.models[0].capabilities.persistent = true
  updateModels(catalog)
  try {
    const prepared = await adapter.prepareCall(provider, model)
    const prompt = { provider, model, sessionId: 'auto-review', messages: [{ role: 'user', content: [{ type: 'text', text: 'Local only' }] }] }
    assert.equal(prepared.model.reasoning, undefined)
    for (const caller of [adapter, prepared]) {
      assert.throws(() => caller.stream({ ...prompt, reasoningEffort: 'high' }), /思考强度/)
      assert.throws(() => caller.stream({ ...prompt, reasoningEffort: 'persistent' }), /持续推理/)
      const chunks = await Array.fromAsync(caller.stream(prompt))
      assert.equal(chunks.at(-1).reason.kind, 'stop')
      assert.equal(requests.at(-1).reasoning, undefined)
    }
  } finally { updateModels(content) }
})

for (const [type, name, log, output] of [
  ['openai', 'fixture-chat', chatRequests, body => body.max_completion_tokens ?? body.max_tokens],
  ['openai-response', 'gpt-6.3-astra@sale', requests, body => body.max_output_tokens],
  ['anthropic', 'claude-sonnet-4-5', messageRequests, body => body.max_tokens],
  ['gemini', 'gemini-helium@count', geminiRequests, row => row.body.generationConfig?.maxOutputTokens],
]) {
  test(type + ' enforces token ceilings on prepared, direct, summary and refreshed requests', async () => {
    const make = max => {
      const catalog = siteCatalog({ data: [{ id: name, supported_endpoint_types: [type] }] })
      catalog.models[0].adapter = { contextWindow: 16000, maxInputTokens: 600, maxOutputTokens: max }
      return catalog
    }
    const catalog = make(2048)
    const identity = { model: name, provider: 'myarthub-' + catalog.models[0].protocol }
    const limits = () => events.bail(events, 'compaction-basic/route-limits', identity)
    const options = { ...identity, sessionId: 'limit-test', messages: [{ role: 'user', content: [{ type: 'text', text: 'Short input' }] }] }
    updateModels(catalog)
    try {
      assert.deepEqual(limits(), { maxInputTokens: 600, maxOutputTokens: 2048 })
      assert.equal(events.bail(events, 'compaction-basic/route-limits', { ...identity, provider: 'external' }), undefined)
      const ready = await adapter.prepareCall(identity.provider, name)
      assert.equal(ready.model.context.contextWindow, 16000)
      assert.equal(ready.model.defaultMaxTokens, 2048)
      assert.throws(() => ready.stream({ ...options, model: 'not-this-route' }), /模型线路/)
      updateModels(make(4096))
      assert.equal(limits().maxOutputTokens, 4096)
      for (const [caller, extra, expected] of [
        [ready, { maxTokens: 90000 }, 2048], [adapter, {}, 4096], [ready, { maxTokens: 256 }, 256],
        [adapter, { purpose: 'compaction', maxTokens: 65536 }, 4096],
      ]) {
        const chunks = await Array.fromAsync(caller.stream({ ...options, ...extra }))
        assert.equal(chunks.at(-1)?.reason.kind, 'stop', JSON.stringify(chunks.at(-1)))
        assert.equal(output(log.at(-1)), expected)
      }
      const start = log.length
      const chunks = await Array.fromAsync(ready.stream({ ...options,
        messages: [{ role: 'user', content: [{ type: 'text', text: '中'.repeat(800) }] }] }))
      const last = chunks.at(-1)
      assert.equal(last.reason.kind, 'error')
      assert.match(last.reason.failure.message, /最大输入|context window/i)
      assert.equal(log.length, start, 'over-limit input must not reach transport')
    } finally { updateModels(content) }
  })
}

test('native Helium can receive explicitly granted file tools unless the directory denies them', async () => {
  const model = 'gemini-helium-black@count', provider = 'myarthub-gemini'
  const prompt = { model, provider, sessionId: 'mock-tools-only', messages: [
    { role: 'user', content: [{ type: 'text', text: 'Test a tool declaration only' }] },
  ] }
  const granted = [{ name: 'fixture_write', description: 'Local test tool', parameters: { type: 'object', properties: {} } }]
  try {
    for (const [capabilities, tools, expected] of [
      [undefined, granted, true], [undefined, [], false], [{ tools: false }, granted, false], [{ tools: true }, granted, true],
    ]) {
      updateModels(siteCatalog({ data: [{ id: model, supported_endpoint_types: ['gemini'], capabilities }] }))
      const chunks = await Array.fromAsync(adapter.stream({ ...prompt, tools }))
      assert.equal(chunks.at(-1)?.reason.kind, 'stop')
      const declarations = geminiRequests.at(-1).body.tools?.flatMap(item => item.functionDeclarations ?? []) ?? []
      assert.deepEqual(declarations.map(item => item.name), expected ? ['fixture_write'] : [])
    }
  } finally { updateModels(content) }
})

test('Helium follows per-alias automatic output on the wire and preserves previous prepared calls', async () => {
  const model = 'gemini-helium-black@count', provider = 'myarthub-gemini'
  const offer = limit => updateModels(siteCatalog({ data: [
    { id: model, supported_endpoint_types: ['gemini'], outputTokenLimit: limit },
    { id: 'gemini-helium', supported_endpoint_types: ['gemini'], max_output_tokens: 256 },
  ] }))
  const options = { provider, model, sessionId: 'automatic-limit', messages: [
    { role: 'user', content: [{ type: 'text', text: 'Short input' }] },
  ] }
  offer(undefined)
  try {
    const original = await adapter.prepareCall(provider, model)
    assert.equal(original.model.defaultMaxTokens, 65_536)
    for (const [caller, limit, expected] of [[adapter, 12_345, 12_345], [original, 2048, 65_536],
      [adapter, 2048, 2048], [adapter, undefined, 65_536]]) {
      offer(limit)
      const chunks = await Array.fromAsync(caller.stream(options))
      assert.equal(chunks.at(-1)?.reason.kind, 'stop')
      assert.equal(geminiRequests.at(-1).body.generationConfig.maxOutputTokens, expected)
    }
  } finally { updateModels(content) }
})

test('an inline context default reaches the next session and the serialized request after restart', async t => {
  const work = await mkdtempDisposable(join(tmpdir(), 'prism-next-chat-'))
  t.after(() => work.remove())
  const file = join(work.path, 'token-limits-v1.json')
  const model = 'gemini-helium-black@count', provider = 'myarthub-gemini'
  const target = { provider, model }
  const catalog = siteCatalog({ data: [
    { id: model, supported_endpoint_types: ['gemini'] },
    { id: 'fixture-smaller', supported_endpoint_types: ['openai-response'], context_window: 16_000, max_output_tokens: 2048 },
  ] })
  const preferences = new TokenPreferences(file)
  const configure = async (settings, contextWindow) => {
    const { version } = settings.read(catalog, catalog, target)
    await settings.save(catalog, catalog, { ...target, contextWindow }, version, 'context-default')
    updateModels(settings.project(catalog, catalog))
  }
  const check = async (sessionId, window) => {
    const prepared = await adapter.prepareCall(provider, model)
    assert.equal(prepared.model.context.contextWindow, window)
    const limits = events.bail(events, 'compaction-basic/route-limits', target)
    assert.equal(limits.maxInputTokens, window)
    assert.equal(limits.maxOutputTokens, Math.min(window, 65_536))
    const start = geminiRequests.length
    const chunks = await Array.fromAsync(prepared.stream({
      ...target, sessionId, messages: [{ role: 'user', content: [{ type: 'text', text: 'Short local prompt' }] }],
    }))
    assert.equal(chunks.at(-1)?.reason.kind, 'stop')
    assert.equal(geminiRequests.length, start + 1)
    const actual = geminiRequests.at(-1).body.generationConfig.maxOutputTokens
    if (window > 65_536) assert.equal(actual, 65_536)
    else assert.ok(actual > 0 && actual < window, 'output fits the remaining context')
  }
  try {
    const start = geminiRequests.length
    await configure(preferences, 32_000)
    assert.equal(geminiRequests.length, start)
    await check('current-dialog', 32_000)
    await check('next-dialog', 32_000)
    const next = new TokenPreferences(file)
    await next.load()
    updateModels(next.project(catalog, catalog))
    await check('next-after-restart', 32_000)
    const smaller = await adapter.prepareCall('myarthub-responses', 'fixture-smaller')
    assert.equal(smaller.model.context.contextWindow, 16_000)
    await configure(next, 128_000)
    await check('larger-next-dialog', 128_000)
    await configure(next, null)
    await check('next-after-reset', 1_048_576)
  } finally { updateModels(content) }
})

test('Helium shows a terminal output limit even without visible text and does not issue a second paid request', async () => {
  const model = 'gemini-helium-black@count', provider = 'myarthub-gemini'
  const config = siteCatalog({ data: [{ id: model, supported_endpoint_types: ['gemini'] }] })
  updateModels(config)
  try {
    const ready = await adapter.prepareCall(provider, model)
    for (const reason of ['MAX_TOKENS', 'CONTINUATION']) {
      const start = geminiRequests.length
      const chunks = await Array.fromAsync(ready.stream({
        model, provider, sessionId: 'limit-test', maxTokens: 8192,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture:' + reason }] }],
      }))
      assert.equal(geminiRequests.length, start + 1)
      const wire = geminiRequests.at(-1)
      assert.match(wire.url, /gemini-helium-black@count:streamGenerateContent/)
      assert.equal(wire.body.generationConfig.maxOutputTokens, 8192)
      assert.equal(chunks.at(-1)?.reason.kind, 'max-tokens', JSON.stringify(chunks))
      assert.ok(chunks.some(chunk => chunk.type === 'usage' && chunk.usage.outputTokens === 8192), JSON.stringify(chunks))
      assert.ok(!chunks.some(chunk => chunk.type === 'text-delta' && chunk.delta))
    }
  } finally { updateModels(content) }
})

test('switches stay isolated across concurrent calls and a directory refresh', async () => {
  const model = 'mimo-v2.6-pro@cn-low', provider = 'myarthub-responses'
  const row = { id: model, supported_endpoint_types: mixed }
  const options = { provider, model, sessionId: 'local-refresh', messages: [{ role: 'user', content: [{ type: 'text', text: 'Local test' }] }] }
  updateModels(siteCatalog({ data: [row] }))
  try {
    const prepared = await adapter.prepareCall(provider, model)
    const start = requests.length
    updateModels(siteCatalog({ data: [{ ...row, capabilities: { reasoning: false } }] }))
    assert.equal((await adapter.resolveModel(provider, model)).reasoning, undefined)
    assert.throws(() => adapter.stream({ ...options, reasoningEffort: 'enabled' }), /思考强度/)
    assert.throws(() => prepared.stream({ ...options, reasoningEffort: 'max' }), /思考强度/)
    await Promise.all([{}, { reasoningEffort: 'enabled' }, { reasoningEffort: 'disabled' }].map(async choice => {
      const chunks = await Array.fromAsync(prepared.stream({ ...options, ...choice }))
      assert.equal(chunks.at(-1).reason.kind, 'stop')
    }))
    assert.deepEqual(requests.slice(start).map(responseEffort).sort(), ['high', 'none', undefined])
  } finally { updateModels(content) }
})

for (const [id,protocol,level] of [['gemini-3.1-pro-preview@count','gemini','medium'],['gpt-5.4','openai-response','xhigh'],['gemini-3-flash-preview','gemini','minimal'],['gemini-4-neon-aistudio','gemini','xhigh']]) {
  test(id+' preserves a missing effort on the actual wire before and after manual effort',async()=>{
    const catalog=siteCatalog({data:[{id,supported_endpoint_types:[protocol]}]})
    process.emit('message',{type:'myarthub-config',value:catalog})
    try {
      const provider='myarthub-'+catalog.models[0].protocol
      const log=protocol==='gemini'?geminiRequests:requests
      const prepared=await adapter.prepareCall(provider,id)
      assert.equal(prepared.model.reasoning?.defaultEffort,undefined)
      const start=log.length
      for(const selection of [{},{reasoningEffort:level},{}]){
        const stream=prepared.stream({provider,model:id,...selection,sessionId:'fixture-effort',messages:[{role:'user',content:[{type:'text',text:'Local only'}]}],tools:[]})
        for await(const c of stream)if(c.type==='finish')assert.equal(c.reason.kind,'stop')
      }
      const got=log.slice(start).map(r=>protocol==='gemini'?r.body.generationConfig?.thinkingConfig?.thinkingLevel?.toLowerCase():r.reasoning?.effort)
      assert.deepEqual(got,[undefined,level,undefined])
    } finally { process.emit('message',{type:'myarthub-config',value:content}) }
  })
}
