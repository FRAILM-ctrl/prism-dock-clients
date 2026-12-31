import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../lib/plugin.mjs'
import { createBroker } from '../src/broker.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'

const content = { defaults: { text: 'fixture-text', image: 'fixture-image' }, models: [
  { publicId: 'fixture-text', name: 'Text', kind: 'text', protocol: 'responses', capabilities: { tools: true, vision: false },
    adapter: { contextWindow: 8192, maxOutputTokens: 256 } },
  { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { sizes: ['1024x1024'], qualities: ['auto'] } },
] }
const requests = [], geminiRequests = []
const broker = await createBroker('https://myarthub.test', { credential: 'mahd_' + 'a'.repeat(43) }, async (url, init) => {
  assert.equal(new Headers(init.headers).has('x-prism-model-default'), false)
  if (url.pathname.startsWith('/v1beta/')) {
    geminiRequests.push({ url: url.pathname + url.search, body: JSON.parse(init.body) })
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
      assert.deepEqual(view.reasoning.efforts.map(level => level.id), ['high', 'max', 'persistent'])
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
    const [allowed] = await Array.fromAsync(adapter.dispatch(options,model,observe))
    assert.deepEqual(allowed.input.tools,options.tools)
    assert.deepEqual(allowed.input.toolHistory,options.toolHistory)
    assert.equal(model.capabilities.audio,true)
    const [denied] = siteCatalog({data:[row,{...row,capabilities:{tools:false}}]}).models
    const [filtered] = await Array.fromAsync(adapter.dispatch(options,denied,observe))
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
    assert.deepEqual(view.reasoning.efforts.map(item => item.id), ['low','medium','high','xhigh','max','persistent'])
    const start = requests.length
    for (const selection of [{}, { reasoningEffort: 'high' }, {}]) {
      const stream = adapter.stream({ provider, model, ...selection, sessionId: 'fixture-autonomy',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Local test' }] }], tools: [] })
      for await (const chunk of stream) if (chunk.type === 'finish') assert.equal(chunk.reason.kind, 'stop')
    }
    assert.deepEqual(requests.slice(start).map(row => row.reasoning?.effort), [undefined, 'high', undefined])
  } finally { process.emit('message', { type: 'myarthub-config', value: content }) }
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
