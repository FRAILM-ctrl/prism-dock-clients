import SessionStore from '../../../packages/core/session-store/lib/index.js'
import SessionData from '../../../packages/session/session-data-persisted/lib/index.js'
import * as NativeToolExecutor from '../../../packages/core/tool-registry-native/lib/index.js'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { createBroker } from '../src/broker.mjs'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SessionProjectionRegistry from '../../../packages/session/session-projection/lib/index.js'
import SystemPrompt from '../../../packages/core/system-prompt/lib/index.js'

const { apply, providerProfiles } = await import(process.env.MYARTHUB_TEST_PLUGIN
  ? pathToFileURL(process.env.MYARTHUB_TEST_PLUGIN).href : new URL('../lib/plugin.mjs', import.meta.url).href)
const content = { defaults: { text: 'gpt-6.1-sol', image: 'fixture-image' }, models: [
  { publicId: 'gpt-6.1-sol', name: 'Text', kind: 'text', protocol: 'responses', capabilities: { tools: true, vision: false },
    adapter: { contextWindow: 272000, maxOutputTokens: 4096, reasoningEfforts: { low: 'low' } } },
  { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['auto', 'high'] } },
  { publicId: 'fixture-alternate', name: 'Alternate', kind: 'image', adapter: { imageEdit: true, sizes: ['1024x1024'], qualities: ['low'] } },
] }
const native = [], tools = new Map(), disposers = []
let readImage = async ref => ({ ref, data: Buffer.from('png') })
const oldSend = process.send, oldConnected = Object.getOwnPropertyDescriptor(process, 'connected')
Object.defineProperty(process, 'connected', { configurable: true, value: true })
process.send = message => {
  native.push(message)
  queueMicrotask(() => process.emit('message', { type: 'myarthub-reply', requestId: message.requestId,
    value: message.action === 'initialize' ? { content, origin: 'http://127.0.0.1:1', epoch: 'fixture', access: 'fixture' } : { state: 'succeeded' } }))
}
await apply({
  get(name) { if (name === 'attachments') return { readImage: (...args) => readImage(...args) } },
  on() {},
  effect(factory) { disposers.push(factory()) },
  llm: { registerAdapter: () => ({ replace() {} }) },
  tools: { register(tool) { assert.equal(tools.has(tool.name), false); tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
})
after(() => {
  for (const dispose of disposers) dispose?.()
  process.send = oldSend
  if (oldConnected) Object.defineProperty(process, 'connected', oldConnected)
  else delete process.connected
})
const human = { id: 'fixture-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Generate a blue fish image' }] }
const execution = { agent: { session: { id: 'fixture-session', seq: 1, deriveMessages: () => [human] } }, callId: 'fixture-call' }

test('Responses wire explicitly preserves optional image selectors instead of endpoint strict defaults', async () => {
  let body
  const broker = await createBroker('https://fixture.invalid', { credential: 'mahd_' + 'a'.repeat(43) }, async (_url, init) => {
    body = JSON.parse(init.body)
    const response = { id: 'resp_fixture', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    return new Response('event: response.completed\ndata: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
  })
  try {
    const profile = providerProfiles({ origin: broker.origin, epoch: broker.epoch }, content).get('myarthub-responses')
    const model = (await profile.piProvider.getModels())[0]
    const tool = tools.get('myarthub_generate_image')
    const events = profile.piProvider.streamSimple(model, { messages: [
      { role: 'system', content: '', timestamp: 0, toolsAdded: [{ name: tool.name, description: tool.description, parameters: tool.parameters }] },
      { role: 'user', content: [{ type: 'text', text: 'Generate a blue fish image' }], timestamp: 1 },
    ] }, { apiKey: broker.access, headers: profile.headers, maxTokens: 1024, maxRetries: 0 })
    const received = []
    for await (const event of events) received.push(event.type)
    assert.ok(received.includes('done'), JSON.stringify(received))
    assert.equal(body.tools[0].strict, false)
    assert.deepEqual(body.tools[0].parameters.required ?? [], [])
    assert.deepEqual(body.tools[0].parameters.properties.items.items.required, ['prompt'])
    assert.equal(body.tools[0].parameters.properties.items.items.additionalProperties, false)
    assert.ok(body.tools[0].parameters.properties.requestedCount)
  } finally { await broker.close() }
})

test('the official Cordis registry exposes the compiled batch schema and disposes the contribution', async () => {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionData)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  try {
    const tool = tools.get('myarthub_generate_image')
    const dispose = ctx.tools.register(tool)
    assert.equal(ctx.tools.get(tool.name), tool)
    const projected = (await ctx.systemPrompt.assemble()).tools
    assert.equal(projected.length, 1)
    assert.deepEqual(projected[0].parameters.properties.items.items.required, ['prompt'])
    assert.deepEqual(projected[0].parameters.required ?? [], [])
    dispose()
    assert.equal(ctx.tools.get(tool.name), undefined)
    assert.deepEqual((await ctx.systemPrompt.assemble()).tools, [])
  } finally { await ctx.fiber.dispose() }
})

test('image quality outside the official model rejects before native IPC', async () => {
  const before = native.length
  await assert.rejects(tools.get('myarthub_generate_image').execute({ prompt: 'blue fish', quality: 'standard' }, execution),
    error => error.code === 'INVALID_ARGS')
  assert.equal(native.length, before)
})

test('ratio and resolution requests reach native IPC with the selected image model', async () => {
  await tools.get('myarthub_generate_image').execute({ prompt: 'blue fish', model: 'fixture-alternate', size: '16:9', resolution: '2k', quality: 'low' }, execution)
  const request = native.at(-1).value
  assert.equal(request.model, 'fixture-alternate')
  assert.equal(request.size, '16:9')
  assert.equal(request.resolution, '2k')
  const before = native.length
  await assert.rejects(tools.get('myarthub_generate_image').execute({ prompt: 'blue fish', model: 'foreign-image' }, execution), error => error.code === 'INVALID_ARGS')
  assert.equal(native.length, before)
})

test('prompt-only generation reaches native IPC without synthetic editing selectors', async () => {
  assert.deepEqual(await tools.get('myarthub_generate_image').execute({ prompt: 'blue fish' }, execution), { state: 'succeeded' })
  const request = native.at(-1)
  assert.equal(request.action, 'generate-image')
  assert.equal(request.value.operation, undefined)
  assert.equal(request.value.assetId, undefined)
  assert.equal(request.value.imageIndex, undefined)
  assert.deepEqual(request.value.references, [])
})

test('reference-guided generation sends current attachment bytes over native IPC when the model omits selectors', async () => {
  const image = { type: 'image', attachment: { attachmentId: 'a'.repeat(64), mediaType: 'image/png', bytes: 3, width: 2, height: 2 } }
  const attached = { ...human, content: [{ type: 'text', text: '以这张参考图为原型绘制一张新图，不修改原图' }, image] }
  await tools.get('myarthub_generate_image').execute({ operation: 'generate', prompt: 'a new fish illustration' },
    { ...execution, agent: { session: { ...execution.agent.session, deriveMessages: () => [attached] } } })
  const request = native.at(-1)
  assert.equal(request.action, 'generate-image')
  assert.equal(request.value.operation, 'generate')
  assert.equal(request.value.references.length, 1)
  assert.equal(request.value.references[0].messageId, attached.id)
  assert.equal(request.value.references[0].attachmentId, image.attachment.attachmentId)
  assert.deepEqual(request.value.references[0].data, Buffer.from('png'))
})

test('attachment-read failure prevents native image generation dispatch', async () => {
  const image = { type: 'image', attachment: { attachmentId: 'a'.repeat(64), mediaType: 'image/png', bytes: 3, width: 2, height: 2 } }
  const history = [{ ...human, id: 'older-images', content: [image] }, human]
  const before = native.length
  readImage = async () => { throw new Error('fixture attachment read failed') }
  try {
    await assert.rejects(tools.get('myarthub_generate_image').execute({ prompt: 'edit fish', operation: 'edit',
      references: [{ messageIndex: 1, imageIndex: 1 }] }, { ...execution, agent: { session: { ...execution.agent.session, deriveMessages: () => history } } }), /fixture attachment read failed/)
  } finally { readImage = async ref => ({ ref, data: Buffer.from('png') }) }
  assert.equal(native.slice(before).some(request => request.action === 'generate-image'), false)
})

test('multiple reference attachments and a mask are read from the original conversation before IPC', async () => {
  const image = id => ({ type: 'image', attachment: { attachmentId: id.repeat(64), mediaType: 'image/png', bytes: 3, width: 2, height: 2 } })
  const history = [{ ...human, id: 'older-images', content: [image('a'), image('b')] }, human]
  await tools.get('myarthub_generate_image').execute({ prompt: 'edit fish', operation: 'edit',
    references: [{ messageIndex: 1, imageIndex: 2, purpose: 'subject' }, { assetId: 'generated', purpose: 'style' }],
    mask: { messageIndex: 1, imageIndex: 1 },
  }, { ...execution, agent: { session: { ...execution.agent.session, deriveMessages: () => history } } })
  const request = native.at(-1).value
  assert.equal(request.references.length, 2)
  assert.equal(request.references[0].messageId, 'older-images')
  assert.equal(request.references[0].imageIndex, 2)
  assert.equal(request.references[0].purpose, 'subject')
  assert.deepEqual(request.references[0].data, Buffer.from('png'))
  assert.deepEqual(request.references[1], { kind: 'asset', assetId: 'generated', purpose: 'style' })
  assert.equal(request.mask.attachmentId, 'a'.repeat(64))
  assert.equal(request.source, undefined)
})

test('complete batch items reach native IPC once in order with independent model choices', async () => {
  const batchHuman = { ...human, content: [{ type: 'text', text: 'Generate two separate images' }] }
  const batchExecution = { ...execution, agent: { session: { ...execution.agent.session, deriveMessages: () => [batchHuman] } } }
  const before = native.length
  await tools.get('myarthub_generate_image').execute({ requestedCount: 2, items: [
    { prompt: 'Blue square', model: 'fixture-image', quality: 'high' },
    { prompt: 'Red circle', model: 'fixture-alternate', quality: 'low' },
  ] }, batchExecution)
  const submitted = native.slice(before).filter(request => request.action === 'generate-image')
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].value.requestedCount, 2)
  assert.deepEqual(submitted[0].value.items.map(item => [item.prompt, item.model, item.quality]), [
    ['Blue square', 'fixture-image', 'high'], ['Red circle', 'fixture-alternate', 'low'],
  ])
  assert.equal(submitted[0].value.userMessageId, human.id)
  assert.ok(submitted[0].value.deadlineAt > Date.now())
  for (const item of submitted[0].value.items) assert.deepEqual(item.references, [])
  const untouched = native.length
  await assert.rejects(tools.get('myarthub_generate_image').execute({ items: [{ model: 'fixture-image' }] }, batchExecution), error => error.code === 'INVALID_ARGS')
  await assert.rejects(tools.get('myarthub_generate_image').execute({ items: [{ prompt: 'Only one supplied' }] }, batchExecution), /完整|2/)
  assert.equal(native.length, untouched)
})

test('the plugin truncates eleven human-requested outputs before IPC and preserves the original count notice', async () => {
  const batchHuman = { ...human, content: [{ type: 'text', text: 'Generate eleven separate images' }] }
  await tools.get('myarthub_generate_image').execute({ items: Array.from({ length: 11 }, (_, index) => ({ prompt: 'Distinct image ' + index })) },
    { ...execution, agent: { session: { ...execution.agent.session, deriveMessages: () => [batchHuman] } } })
  const request = native.at(-1)
  assert.equal(request.action, 'generate-image')
  assert.equal(request.value.items.length, 10)
  assert.equal(request.value.requestedCount, 11)
  assert.equal(request.value.batchTruncated, true)
})

test('official configuration updates replace the image parameter choices', async () => {
  const next = structuredClone(content)
  next.models[1].adapter.sizes = ['1536x1024']
  next.models[1].adapter.qualities = ['medium']
  process.emit('message', { type: 'myarthub-config', value: next })
  const tool = tools.get('myarthub_generate_image')
  await assert.rejects(tool.execute({ prompt: 'blue fish', quality: 'high' }, execution), error => error.code === 'INVALID_ARGS')
  assert.deepEqual(await tool.execute({ prompt: 'blue fish', size: '1536x1024', quality: 'medium' }, execution), { state: 'succeeded' })
})
