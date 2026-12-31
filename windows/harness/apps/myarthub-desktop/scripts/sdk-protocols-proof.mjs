/** Exercise the pinned provider profiles through a real loopback broker and synthetic streams. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { providerProfiles } from '../lib/plugin.mjs'
import { createBroker } from '../src/broker.mjs'

const require = createRequire(import.meta.url)
const upstream = JSON.parse(await readFile(require.resolve('@deepseek-ai/dsh-llm-pi-ai/package.json'), 'utf8'))
const sourceLock = JSON.parse(await readFile(new URL('../source-lock.json', import.meta.url), 'utf8'))
assert.equal(upstream.version, sourceLock.version)
const release = JSON.parse(await readFile(new URL('../resources/official-models.json', import.meta.url), 'utf8'))
const credential = 'mahd_' + 's'.repeat(43)
const tool = { name: 'fixture_tool', description: 'Loopback fixture only', parameters: {
  type: 'object', additionalProperties: false, properties: { value: { type: 'string' }, count: { type: 'integer' } },
  required: ['value', 'count'],
} }
const argumentsValue = { value: 'loopback', count: 7 }
const argumentsJson = JSON.stringify(argumentsValue)
const argumentParts = [argumentsJson.slice(0, 13), argumentsJson.slice(13)]
const requests = [], results = [], serverFailures = []
const paths = {
  chat: '/api/desktop/v1/chat/completions',
  responses: '/api/desktop/v1/responses',
  messages: '/api/desktop/v1/messages?beta=true',
}
const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
const data = value => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`

function responseStream(protocol, model) {
  if (protocol === 'chat') {
    const frame = (delta, finish_reason = null) => data({
      id: 'chatcmpl_loopback', object: 'chat.completion.chunk', created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } } : {}),
    })
    return frame({ role: 'assistant', content: '', tool_calls: [{
      index: 0, id: 'call_loopback', type: 'function', function: { name: tool.name, arguments: argumentParts[0] },
    }] })
      + frame({ tool_calls: [{ index: 0, function: { arguments: argumentParts[1] } }] })
      + frame({}, 'tool_calls') + data('[DONE]')
  }
  if (protocol === 'responses') {
    const item = { type: 'function_call', id: 'fc_loopback', call_id: 'call_loopback', name: tool.name,
      arguments: argumentsJson, status: 'completed' }
    const response = { id: 'resp_loopback', status: 'completed', model, output: [item],
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 } }
    return event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
      + event('response.output_item.added', { output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } })
      + argumentParts.map(delta => event('response.function_call_arguments.delta', {
        item_id: item.id, output_index: 0, delta,
      })).join('')
      + event('response.output_item.done', { output_index: 0, item })
      + event('response.completed', { response })
  }
  return event('message_start', { message: {
    id: 'msg_loopback', type: 'message', role: 'assistant', model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 0 },
  } })
    + event('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_loopback', name: tool.name, input: {} } })
    + argumentParts.map(partial_json => event('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json } })).join('')
    + event('content_block_stop', { index: 0 })
    + event('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } })
    + event('message_stop', {})
}

const synthetic = createServer(async (request, reply) => {
  try {
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, 'Bearer ' + credential)
    const protocol = Object.keys(paths).find(protocol => paths[protocol] === request.url)
    assert.ok(protocol, `Unexpected fixed service path: ${request.url}`)
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const definition = protocol === 'chat' ? body.tools?.[0]?.function : body.tools?.[0]
    assert.equal(definition?.name, tool.name)
    const parameters = protocol === 'messages' ? definition.input_schema : definition.parameters
    assert.equal(parameters?.properties?.value?.type, 'string')
    assert.equal(parameters?.properties?.count?.type, 'integer')
    assert.deepEqual(parameters?.required, ['value', 'count'])
    assert.equal(body.stream, true)
    requests.push({ protocol, path: request.url, model: body.model, stream: body.stream, toolParameters: parameters.properties })
    reply.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    reply.end(responseStream(protocol, body.model))
  } catch (error) {
    serverFailures.push(error.message)
    reply.writeHead(500, { 'content-type': 'application/json' })
    reply.end(JSON.stringify({ error: { message: error.message } }))
  }
})
await new Promise((resolve, reject) => {
  synthetic.once('error', reject)
  synthetic.listen(0, '127.0.0.1', resolve)
})
let broker
try {
  const serviceOrigin = `http://127.0.0.1:${synthetic.address().port}`
  broker = await createBroker(serviceOrigin, { credential })
  const profiles = providerProfiles({ origin: broker.origin, epoch: broker.epoch }, release.content)
  for (const protocol of ['chat', 'responses', 'messages']) {
    const declared = release.content.models.find(model => model.kind === 'text' && model.protocol === protocol)
    assert.ok(declared, `No official ${protocol} model`)
    const profile = profiles.get('myarthub-' + protocol)
    assert.equal(new URL(profile.baseURL).origin, broker.origin)
    const model = (await profile.piProvider.getModels()).find(model => model.id === declared.publicId)
    assert.ok(model, `Official model absent from ${protocol} provider`)
    const events = []
    const stream = profile.piProvider.streamSimple(model, {
      messages: [
        { role: 'system', content: 'Loopback protocol qualification.', timestamp: 0, toolsAdded: [tool] },
        { role: 'user', content: [{ type: 'text', text: 'Return the fixture tool call.' }], timestamp: 1 },
      ],
    }, { apiKey: broker.access, maxTokens: 4096, maxRetries: 0, transport: 'sse',
      headers: profile.headers, timeoutMs: 10000, signal: AbortSignal.timeout(15000) })
    for await (const item of stream) events.push(item)
    assert.equal(serverFailures.length, 0, serverFailures.join('\n'))
    assert.equal(events.some(item => item.type === 'error'), false, JSON.stringify(events))
    const terminals = events.filter(item => item.type === 'done')
    assert.equal(terminals.length, 1, JSON.stringify(events))
    assert.equal(events.at(-1)?.type, 'done', JSON.stringify(events))
    const returned = terminals[0].message.content.filter(block => block.type === 'toolCall')
    assert.equal(returned.length, 1, JSON.stringify(terminals[0]))
    assert.equal(returned[0].name, tool.name)
    assert.deepEqual(returned[0].arguments, argumentsValue)
    assert.ok(events.some(item => item.type === 'toolcall_delta'), 'Tool arguments did not stream')
    const forwarded = requests.filter(request => request.protocol === protocol)
    assert.equal(forwarded.length, 1, JSON.stringify(requests))
    assert.equal(forwarded[0].path, paths[protocol])
    assert.equal(forwarded[0].model, declared.publicId)
    results.push({ protocol, model: declared.publicId, terminal: 'done', sdkAttempts: forwarded.length,
      toolArguments: returned[0].arguments, streamedToolArguments: true })
  }
  assert.equal(requests.length, 3)
  const proof = { upstreamVersion: upstream.version, configVersion: release.version, paidCalls: 0,
    network: 'loopback-only', results, requests }
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(proof, null, 2) + '\n')
  console.log(JSON.stringify(proof, null, 2))
} finally {
  await broker?.close()
  await new Promise(resolve => { synthetic.close(resolve); synthetic.closeAllConnections() })
}
