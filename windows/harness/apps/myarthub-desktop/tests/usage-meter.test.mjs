import test from 'node:test'
import assert from 'node:assert/strict'
import { createUsageMeter, mediaUsage } from '../src/usage-meter.mjs'
import { observeText } from '../src/usage-observer.mjs'

const responses = '/v1/responses'
const chat = '/v1/chat/completions'
const messages = '/v1/messages'
const gemini = '/v1beta/models/synthetic:streamGenerateContent'
const start = 1000
const emptyCounts = { input: null, output: null, cached: null, write: null, total: null }
const empty = { ...emptyCounts, firstMs: null, terminal: null }
const encoder = new TextEncoder()
const bytes = text => encoder.encode(text)
const sse = frame => 'data: ' + JSON.stringify(frame) + '\n\n'
const choice = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] })
const candidate = (part, finishReason) => ({ candidates: [{ content: { parts: [part] }, finishReason }] })

function measure(path, ...chunks) {
  const meter = createUsageMeter(path, start)
  chunks.forEach((chunk, i) => meter.push(bytes(chunk), start + 10 * (i + 1)))
  return meter.finish(start + 999)
}

function expectUsage(actual, fields) {
  assert.deepEqual(actual, { ...empty, ...fields })
}

test('mediaUsage returns only five nullable counts for absent, invalid or unrelated receipt fields', () => {
  assert.deepEqual(mediaUsage(), emptyCounts)
  for (const usage of [undefined, null, {}, [], false, '2', { usage: { input_tokens: 8 } },
    { input_tokens: -2, output_tokens: '9', total_tokens: Infinity, cached_tokens: 0.1 },
    { images: 1, seconds: 5, cost: 3, status: 'completed', firstMs: 8, terminal: 'failed' }]) {
    assert.deepEqual(mediaUsage(usage), emptyCounts)
  }
})

test('mediaUsage reads an image receipt without recounting modality details or returning metadata', () => {
  const usage = Object.freeze({
    input_tokens: 90, output_tokens: 600, total_tokens: 690,
    input_tokens_details: Object.freeze({ text_tokens: 10, image_tokens: 80, cached_tokens: 14, cache_write_tokens: 6 }),
    output_tokens_details: { image_tokens: 600, reasoning_tokens: 32 },
    status: 'completed', model: 'synthetic', extra: { data: 'opaque' },
  })
  const counts = { input: 70, output: 600, cached: 14, write: 6, total: 690 }
  assert.deepEqual(mediaUsage(usage), counts)
  expectUsage(measure(responses, JSON.stringify({ usage })), counts)
})

test('mediaUsage handles video receipt aliases, partial counters and measured zero independently', () => {
  const usage = { prompt_tokens: 25, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 8 } }
  assert.deepEqual(mediaUsage(usage), { input: 17, output: 45, cached: 8, write: null, total: 70 })
  assert.deepEqual(mediaUsage({ completion_tokens: 45, total_tokens: 50 }), { ...emptyCounts, output: 45, total: 50 })
  assert.deepEqual(mediaUsage({ total_tokens: 0 }), { ...emptyCounts, total: 0 })
  assert.deepEqual(mediaUsage({ input_tokens: 0, output_tokens: 0, cached_tokens: 0 }),
    { input: 0, output: 0, cached: 0, write: null, total: 0 })
})

test('Responses ignores setup, blank deltas and done copies and uses the last usage once', () => {
  const usage = {
    input_tokens: 75, input_tokens_details: { cached_tokens: 50 },
    output_tokens: 9, output_tokens_details: { reasoning_tokens: 6 }, total_tokens: 84,
  }
  const done = { type: 'response.completed', response: { status: 'completed', usage } }
  expectUsage(measure(responses,
    sse({ type: 'response.created', response: { status: 'in_progress', usage: null } }),
    sse({ type: 'response.output_item.added', item: { type: 'reasoning', summary: [] } }),
    sse({ type: 'response.output_text.delta', delta: '  \t' }),
    sse({ type: 'response.reasoning_summary_text.delta', delta: '想' }),
    sse({ type: 'response.output_text.done', text: 'synthetic' }) + sse(done) + sse(done)),
  { input: 25, output: 9, cached: 50, total: 84, firstMs: 40, terminal: 'ok' })
})

test('UTF-8, BOM, CRLF, comments, event-only names, multiline data and EOF survive every split', () => {
  const stream = bytes('\ufeff: ping\r\nid: 1\r\n\r\nevent: response.output_text.delta\r\n'
    + 'data: {\r\ndata: "delta": "中文🌌"\r\ndata: }\r\n\r\n'
    + 'event: response.done\r\ndata: {"response":{"usage":{"input_tokens":5,"output_tokens":8}}}')
  const expected = { input: 5, output: 8, total: 13, terminal: 'ok', firstMs: 22 }
  for (let i = 0; i <= stream.length; i++) {
    const meter = createUsageMeter(responses, start)
    meter.push(stream.subarray(0, i), start + 22)
    meter.push(stream.subarray(i), start + 22)
    expectUsage(meter.finish(start + 400), expected)
  }
  const meter = createUsageMeter(responses, start)
  for (const byte of stream) meter.push(Uint8Array.of(byte), start + 22)
  expectUsage(meter.finish(), expected)
})

test('Chat reads late usage snapshots, keeps missing fields and honors explicit zero corrections', () => {
  const early = { prompt_tokens: 300, completion_tokens: 5, total_tokens: 305, prompt_cache_hit_tokens: 40 }
  const final = { completion_tokens: 14, completion_tokens_details: { reasoning_tokens: 11 } }
  const stream = [
    sse(choice({ role: 'assistant', content: '', tool_calls: [] })),
    sse(choice({ reasoning_content: 'draft' })),
    sse({ choices: [], usage: early }) + sse(choice({ content: 'later' }, 'stop')),
    sse({ choices: [], usage: final }) + sse({ choices: [], usage: final }) + sse({ usage: {} }),
  ]
  expectUsage(measure(chat, ...stream, 'data: [DONE]'),
    { input: 260, output: 14, cached: 40, total: 314, firstMs: 20, terminal: 'ok' })
  expectUsage(measure(chat, ...stream, sse({ usage: { completion_tokens: 0,
    prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 40 } })),
  { input: 300, output: 0, cached: 0, total: 300, firstMs: 20, terminal: 'ok' })
})

test('DeepSeek hit and miss fields work with or without the inclusive prompt count', () => {
  for (const prompt_tokens of [25, undefined]) {
    const usage = { prompt_tokens, prompt_cache_miss_tokens: 4, prompt_cache_hit_tokens: 21, completion_tokens: 2 }
    expectUsage(measure(chat, JSON.stringify({ ...choice({}, 'stop'), usage })),
      { input: 4, output: 2, cached: 21, total: 27, terminal: 'ok' })
  }
  expectUsage(measure(chat, sse({ usage: { prompt_cache_miss_tokens: 3 } }) + 'data: [DONE]'),
    { input: 3, terminal: 'ok' })
  expectUsage(measure(chat, sse({ usage: { prompt_tokens: 25, prompt_cache_miss_tokens: 4 } }) + 'data: [DONE]'),
    { input: 4, cached: 21, terminal: 'ok' })
})

test('Chat excludes writes from cache misses even if the hit count is missing', () => {
  const usage = { prompt_cache_miss_tokens: 10, prompt_tokens_details: { cache_write_tokens: 4 }, completion_tokens: 1 }
  expectUsage(measure(chat, sse({ usage })), { input: 6, write: 4, output: 1 })
  expectUsage(measure(chat, sse({ usage: { ...usage, prompt_cache_hit_tokens: 20 } })),
    { input: 6, cached: 20, write: 4, output: 1, total: 31 })
})

test('partial snapshots preserve a reported total until a known component changes', () => {
  expectUsage(measure(responses, sse({ usage: { total_tokens: 50 } }), sse({ usage: { output_tokens: 5 } })),
    { total: 50, output: 5 })
  expectUsage(measure(responses, sse({ usage: { total_tokens: 0 } }), sse({ usage: { output_tokens: 5 } })),
    { output: 5 })
  const usage = { prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 10, completion_tokens: 5, total_tokens: 35 }
  expectUsage(measure(chat, sse({ usage }), sse({ usage: { prompt_cache_miss_tokens: 4 } })),
    { input: 4, cached: 20, output: 5, total: 29 })
  expectUsage(measure(chat, sse({ usage }), sse({ usage: { prompt_cache_hit_tokens: 0 } })),
    { input: 10, cached: 0, output: 5, total: 15 })
})

test('cache details for a different inclusive count cannot change the native request metrics', () => {
  const counts = { prompt_tokens: 100, input_tokens: 25, output_tokens: 10 }
  const usage = { ...counts, prompt_tokens_details: { cached_tokens: 75, cache_write_tokens: 5 } }
  expectUsage(measure(responses, sse({ usage })), { input: 25, output: 10, total: 35 })
  assert.deepEqual(mediaUsage(usage), { ...emptyCounts, input: 25, output: 10, total: 35 })
  expectUsage(measure(chat, sse({ usage: { ...counts, input_tokens_details: { cached_tokens: 20 } } })),
    { input: 100, output: 10, total: 110 })
  expectUsage(measure(responses, sse({ usage: { ...usage, input_tokens: 100 } })),
    { input: 20, cached: 75, write: 5, output: 10, total: 110 })
})

test('split cache write snapshots retain omitted lifetimes and replace repeated counts', () => {
  const start = { input_tokens: 7, cache_creation: { ephemeral_5m_input_tokens: 12 } }
  const delta = { output_tokens: 2, cache_creation: { ephemeral_1h_input_tokens: 8 } }
  expectUsage(measure(messages, sse({ type: 'message_start', message: { usage: start } }),
    sse({ type: 'message_delta', usage: delta }), sse({ type: 'message_delta', usage: delta }), sse({ type: 'message_stop' })),
  { input: 7, write: 20, output: 2, total: 29, terminal: 'ok' })
  const frame = details => sse({ usage: { prompt_tokens: 50, prompt_tokens_details: { cache_write_tokens_details: details } } })
  expectUsage(measure(chat, frame({ ttl_30m_tokens: 12 }), frame({ ttl_12h_tokens: 8 }), frame({ ttl_30m_tokens: 0 })),
    { input: 42, write: 8 })
})

test('a repeated aggregate does not erase the other cache lifetime on a later correction', () => {
  const usage = { input_tokens: 7, cache_read_input_tokens: 10, cache_creation_input_tokens: 20,
    cache_creation: { ephemeral_5m_input_tokens: 12, ephemeral_1h_input_tokens: 8 } }
  expectUsage(measure(messages, sse({ type: 'message_start', message: { usage } }),
    sse({ type: 'message_delta', usage: { cache_creation_input_tokens: 20 } }),
    sse({ type: 'message_delta', usage: { output_tokens: 2, cache_creation: { ephemeral_5m_input_tokens: 0 } } }),
    sse({ type: 'message_stop' })),
  { input: 7, cached: 10, write: 8, output: 2, total: 27, terminal: 'ok' })
  for (const path of [chat, responses]) {
    const frame = details => sse({ usage: { input_tokens: 50, input_tokens_details: details } })
    expectUsage(measure(path, frame({ cache_write_tokens_details: { ttl_30m_tokens: 12, ttl_12h_tokens: 8 } }),
      frame({ cache_write_tokens: 20 }), frame({ cache_write_tokens_details: { ttl_30m_tokens: 0 } })),
    { input: 42, write: 8 })
  }
})

test('partial lifetime details do not replace a larger reported aggregate', () => {
  const first = { input_tokens: 7, cache_creation_input_tokens: 20 }
  const partial = { cache_creation: { ephemeral_1h_input_tokens: 8 } }
  expectUsage(measure(messages, sse({ type: 'message_start', message: { usage: first } }),
    sse({ type: 'message_delta', usage: partial }), sse({ type: 'message_delta', usage: partial }),
    sse({ type: 'message_delta', usage: { output_tokens: 2 } }), sse({ type: 'message_stop' })),
  { input: 7, write: 20, output: 2, total: 29, terminal: 'ok' })
})

test('OpenAI cache writes and lifetime details are included in prompt once', () => {
  const details = { cached_tokens: 10, cache_write_tokens: 7, cached_creation_tokens: 7,
    cache_write_tokens_details: { ttl_30m_tokens: 5, ttl_12h_tokens: 2 } }
  const usage = { input_tokens: 30, input_tokens_details: details, output_tokens: 4 }
  expectUsage(measure(responses, JSON.stringify({ status: 'completed', usage })),
    { input: 13, output: 4, cached: 10, write: 7, total: 34, terminal: 'ok' })
  const prompt_tokens_details = { cache_write_tokens_details: details.cache_write_tokens_details }
  expectUsage(measure(chat, sse({ usage: { prompt_tokens: 20, prompt_tokens_details } }), 'data: [DONE]'),
    { input: 13, write: 7, terminal: 'ok' })
})

test('Messages merges input at start with cumulative output at stop and keeps the cache buckets disjoint', () => {
  const usage = {
    input_tokens: 7, output_tokens: 1, cache_read_input_tokens: 19, cache_creation_input_tokens: 5,
    cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 2 },
  }
  const last = { type: 'message_delta', delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 12, output_tokens_details: { thinking_tokens: 9 } } }
  expectUsage(measure(messages,
    sse({ type: 'message_start', message: { usage } }),
    sse({ type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } }),
    sse({ type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'opaque' } }),
    sse({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } }),
    sse(last) + sse(last) + 'event: message_stop\ndata: {}'),
  { input: 7, output: 12, cached: 19, write: 5, total: 43, firstMs: 40, terminal: 'ok' })
})

test('Gemini adds tool prompts to input and counts thoughts exactly once with and without a reported total', () => {
  for (const [candidatesTokenCount, totalTokenCount] of [[7, 35], [7, undefined], [10, 35], [undefined, 35]]) {
    const usageMetadata = { promptTokenCount: 20, toolUsePromptTokenCount: 5, cachedContentTokenCount: 12,
      candidatesTokenCount, thoughtsTokenCount: 3, totalTokenCount }
    expectUsage(measure(gemini,
      sse(candidate({ thought: true, thoughtSignature: 'opaque' })),
      sse(candidate({ thought: true, text: 'draft' })),
      sse({ ...candidate({ text: 'later' }, 'STOP'), usageMetadata }) + sse({ usageMetadata })),
    { input: 13, output: 10, cached: 12, total: 35, firstMs: 20, terminal: 'ok' })
  }
})

test('Gemini streaming arrays time complete elements and retain them across a cut or cancellation', () => {
  const first = { ...candidate({ text: '中"}{\\文' }),
    usageMetadata: { promptTokenCount: 10, cachedContentTokenCount: 3 } }
  const last = { ...candidate({ text: 'end' }, 'STOP'),
    usageMetadata: { candidatesTokenCount: 5, thoughtsTokenCount: 2, totalTokenCount: 17 } }
  const prefix = '[\n' + JSON.stringify(candidate({ thoughtSignature: 'opaque' })) + ',\n'
  const partial = { input: 7, cached: 3, firstMs: 20 }
  for (const interrupted of [true, false]) {
    const meter = createUsageMeter(gemini, start)
    meter.push(bytes(prefix), start + 10)
    for (const byte of bytes(JSON.stringify(first))) meter.push(Uint8Array.of(byte), start + 20)
    meter.push(bytes(',\n{"candidates":['), start + 30)
    expectUsage(meter.finish(start + 100, interrupted), { ...partial, terminal: interrupted ? null : 'incomplete' })
  }
  expectUsage(measure(gemini, prefix, JSON.stringify(first), ',\n' + JSON.stringify(last), '\n]'),
    { ...partial, output: 7, total: 17, terminal: 'ok' })
})

test('Gemini rejects an obsolete total when later candidate counts exceed it', () => {
  const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 2, totalTokenCount: 10 }
  expectUsage(measure(gemini, sse({ ...candidate({ text: 'x' }, 'STOP'), usageMetadata })),
    { input: 10, output: 6, total: 16, firstMs: 10, terminal: 'ok' })
  expectUsage(measure(gemini, sse({ usageMetadata }), sse({ ...candidate({ text: 'y' }, 'STOP'),
    usageMetadata: { candidatesTokenCount: 8 } })),
  { input: 10, output: 10, total: 20, firstMs: 20, terminal: 'ok' })
})

test('firstMs starts with a real tool name or argument fragment and ignores identifiers and empty shells', () => {
  const item = args => ({ type: 'response.output_item.added', item: { type: 'function_call', ...args } })
  const call = fn => choice({ tool_calls: [{ index: 0, id: 'synthetic', type: 'function', function: fn }] })
  const block = args => ({ type: 'content_block_start', content_block: { type: 'tool_use', ...args } })
  for (const [path, setup, first] of [
    [responses, item({}), item({ name: 'lookup' })],
    [responses, item({}), { type: 'response.function_call_arguments.delta', delta: '{' }],
    [responses, item({}), { type: 'response.custom_tool_call_input.delta', delta: 'x' }],
    [chat, call({ name: '', arguments: '' }), call({ arguments: '{' })],
    [chat, call({}), choice({ function_call: { name: 'lookup' } })],
    [messages, block({ input: {} }), block({ name: 'lookup' })],
    [messages, block({}), { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } }],
    [gemini, candidate({ functionCall: { args: {} } }), candidate({ functionCall: { name: 'lookup' } })],
    [gemini, candidate({ functionCall: {} }), candidate({ functionCall: { args: { x: 0 } } })],
    [gemini, candidate({ functionCall: {} }), candidate({ functionCall: { partialArgs: [{ boolValue: false }] } })],
  ]) {
    expectUsage(measure(path, sse(setup), sse(first), sse(first)), { firstMs: 20, terminal: 'incomplete' })
  }
})

test('non-streaming JSON across byte boundaries never sets firstMs', () => {
  for (const [path, body, expected] of [
    [responses, { status: 'completed', output: [{ text: '🌌' }], usage: { input_tokens: 10, output_tokens: 2 } },
      { input: 10, output: 2, total: 12 }],
    [chat, { choices: [{ message: { content: '🌌' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2 } } },
    { input: 8, output: 3, cached: 2, total: 13 }],
    [messages, { type: 'message', content: [{ text: '🌌' }], stop_reason: 'tool_use',
      usage: { input_tokens: 3, output_tokens: 4, cache_creation: { ephemeral_5m_input_tokens: 9, ephemeral_1h_input_tokens: 2 } } },
    { input: 3, output: 4, write: 11, total: 18 }],
    [gemini.replace('streamGenerateContent', 'generateContent'), {
      ...candidate({ text: '🌌' }, 'STOP'), usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } },
    { input: 2, output: 1, total: 3 }],
  ]) {
    const meter = createUsageMeter(path, start)
    for (const byte of bytes('\ufeff \r\n' + JSON.stringify(body, null, 2))) meter.push(Uint8Array.of(byte), start + 2)
    expectUsage(meter.finish(), { ...expected, terminal: 'ok' })
  }
})

test('length stops survive later success markers and keep reported usage', () => {
  for (const [path, body, tail] of [
    [responses, { type: 'response.incomplete', response: { usage: { output_tokens: 5 } } }, sse({ type: 'response.done' })],
    [responses, { type: 'response.completed', response: { status: 'incomplete', usage: { output_tokens: 5 } } }, ''],
    [chat, { ...choice({}, 'length'), usage: { completion_tokens: 5 } }, 'data: [DONE]'],
    [messages, { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 5 } }, sse({ type: 'message_stop' })],
    [gemini, { candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: { candidatesTokenCount: 5 } }, ''],
    [gemini, { candidates: [{ finishReason: 'CONTINUATION' }], usageMetadata: { candidatesTokenCount: 5 } }, ''],
  ]) {
    expectUsage(measure(path, sse(body), tail), { output: 5, terminal: 'incomplete' })
    expectUsage(measure(path, JSON.stringify(body)), { output: 5, terminal: 'incomplete' })
  }
})

test('embedded errors win over success, length and DONE without returning diagnostics', () => {
  for (const [path, body] of [
    [responses, { type: 'response.failed', response: { status: 'failed' } }],
    [responses, { type: 'response.completed', response: { error: { message: 'opaque' } } }],
    [chat, { choices: [{ finish_reason: 'length' }, { finish_reason: 'error' }] }],
    [chat, { error: { message: 'opaque', usage: { prompt_tokens: 77 } } }],
    [messages, { type: 'error', error: { type: 'overloaded_error' } }],
    [gemini, { promptFeedback: { blockReason: 'SAFETY' } }],
    [gemini, { candidates: [{ finishReason: 'STOP' }, { finishReason: 'MALFORMED_FUNCTION_CALL' }] }],
  ]) {
    expectUsage(measure(path, sse(body), 'data: [DONE]'), { terminal: 'failed' })
    expectUsage(measure(path, JSON.stringify(body)), { terminal: 'failed' })
  }
  expectUsage(measure(chat, sse(choice({}, 'stop')), 'event: error\r\ndata: opaque'), { terminal: 'failed' })
})

test('a cut stream keeps partial measurements without fabricating a normal stop or a first byte', () => {
  expectUsage(measure(responses, 'data: {"type":"response.output_text.delta","delta":"中文"}'),
    { firstMs: 10, terminal: 'incomplete' })
  expectUsage(measure(chat, sse(choice({ content: 'x' })), 'data: {"choices":['), { firstMs: 10, terminal: 'incomplete' })
  expectUsage(measure(messages, sse({ type: 'message_start', message: { usage: { input_tokens: 7 } } })),
    { input: 7, terminal: 'incomplete' })
  expectUsage(measure(gemini, sse(candidate({ text: 'x' }))), { firstMs: 10, terminal: 'incomplete' })
  expectUsage(measure(chat, '{"choices":['), { terminal: 'incomplete' })
  expectUsage(measure(chat, ': heartbeat\n\n', 'data: malformed\n\n', 'data: {}\n\n'), {})
})

test('timing uses the final payload byte even when the line ending arrives later', () => {
  const prefix = 'event: content_block_delta\rdata: {"delta":{"type":"text_delta","text":"'
  expectUsage(measure(messages, prefix, '文"}}', '\r', '\revent: message_stop\rdata: {}\r\r'),
    { firstMs: 20, terminal: 'ok' })
  const meter = createUsageMeter(chat, start)
  meter.push(bytes(sse(choice({ content: 'first' }))), NaN)
  meter.push(bytes(sse(choice({ content: 'later' }, 'stop'))), start + 200)
  expectUsage(meter.finish(), { terminal: 'ok' })
})

test('a comment or a second whole data line cannot delay the first payload timestamp', () => {
  const first = sse(choice({ content: 'first' })).trimEnd() + '\r\n'
  for (const suffix of [': ping\r\n\r\n', 'data: {"choices":[]}\r\n']) {
    expectUsage(measure(chat, first, suffix, 'data: [DONE]\r\n\r\n'), { firstMs: 10, terminal: 'ok' })
  }
  expectUsage(measure(chat, 'data: {"choices":[]}\n', first, 'data: [DONE]\n\n'), { firstMs: 20, terminal: 'ok' })
})

test('adjacent meters keep separate request state and expose only numeric measurements and terminal', () => {
  const a = createUsageMeter(responses, start)
  const b = createUsageMeter(messages, start + 5)
  a.push(bytes('event: response.reasoning_text.delta\ndata: {"delta":"synthetic'), start + 15)
  b.push(bytes(sse({ type: 'message_start', message: { usage: { input_tokens: 15 } } })), start + 35)
  a.push(bytes('"}\n\n' + sse({ type: 'response.cancelled', response: { usage: { output_tokens: 3 } } })), start + 70)
  b.push(bytes(sse({ type: 'message_delta', usage: { output_tokens: 0 } }) + sse({ type: 'message_stop' })))
  expectUsage(b.finish(), { input: 15, output: 0, total: 15, terminal: 'ok' })
  expectUsage(a.finish(), { output: 3, firstMs: 70, terminal: 'failed' })
})

test('invalid counters, numeric strings, impossible subtraction and overflow never turn into zero', () => {
  const invalid = [null, false, '4', [], {}, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]
  for (const n of invalid) {
    expectUsage(measure(chat, sse({ usage: { prompt_tokens: n, completion_tokens: n, total_tokens: n,
      prompt_tokens_details: { cached_tokens: n, cache_write_tokens: n } } }), 'data: [DONE]'), { terminal: 'ok' })
  }
  expectUsage(measure(chat, '{"usage":{"prompt_tokens":1e999,"completion_tokens":-1}}'), {})
  expectUsage(measure(chat, sse({ usage: { prompt_tokens: 2, prompt_cache_hit_tokens: 7 } })), { cached: 7 })
  expectUsage(measure(chat, sse({ usage: { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 } })),
    { input: Number.MAX_SAFE_INTEGER, output: 1 })
  expectUsage(measure(messages, sse({ usage: { input_tokens: 0, output_tokens: 0,
    cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }), sse({ type: 'message_stop' })),
  { input: 0, output: 0, cached: 0, write: 0, total: 0, terminal: 'ok' })
})

test('oversize records are dropped independently and invalid UTF-8 does not poison later frames', () => {
  const large = 'x'.repeat(2 * 1024 * 1024)
  const huge = { ...choice({ content: large }), usage: { prompt_tokens: 42 } }
  expectUsage(measure(chat, JSON.stringify(huge)), {})
  const meter = createUsageMeter(chat, start)
  meter.push(bytes('data: {"choices":[{"delta":{"content":"'), start + 1)
  meter.push(Uint8Array.of(0xff), start + 2)
  meter.push(bytes('"}}]}\r\n\r\n'), start + 3)
  meter.push(bytes(sse(huge) + 'data: ' + large + '\r\n' + sse({ error: 'inside skipped record' })
    + sse(choice({ content: 'small' }, 'stop')) + sse({ usage: { completion_tokens: 8 } })), start + 7)
  expectUsage(meter.finish(), { output: 8, firstMs: 7, terminal: 'ok' })
})

test('buffering is independent of stream length, packet size and caller memory reuse', () => {
  const meter = createUsageMeter(chat, start)
  const chunk = Buffer.from(sse(choice({ content: 'abc' })).repeat(25000))
  meter.push(chunk, start + 3)
  const tail = bytes('data: {"usage":{"prompt_tokens":11,"completion_tokens":4}}\ndata: [DONE]')
  const before = tail.slice()
  meter.push(tail, start + 55)
  assert.deepEqual(tail, before)
  tail.fill(0)
  const expected = { input: 11, output: 4, total: 15, firstMs: 3, terminal: 'ok' }
  const snapshot = meter.finish()
  expectUsage(snapshot, expected)
  snapshot.input = 999
  meter.push(bytes(sse({ error: 'late' })))
  expectUsage(meter.finish(), expected)
})

test('empty and unsupported requests stay unknown, clocks never yield unsafe latency', () => {
  expectUsage(createUsageMeter(chat, start).finish(), {})
  expectUsage(measure('/unknown', sse(choice({ content: 'x' }, 'stop'))), {})
  for (const now of [start, start - 1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const meter = createUsageMeter(chat, start)
    meter.push(bytes(sse(choice({ content: 'x' }, 'stop'))), now)
    expectUsage(meter.finish(), { firstMs: Number.isSafeInteger(now) ? 0 : null, terminal: 'ok' })
  }
})

async function observedChat(finishReason, cancel) {
  const stop = new AbortController()
  const records = []
  const recorded = Promise.withResolvers()
  let source
  const stream = new ReadableStream({ start(controller) { source = controller }, cancel })
  const response = await observeText({
    path: chat, headers: {}, body: JSON.stringify({ model: 'synthetic' }), signal: stop.signal,
    record(entry) { records.push(entry); recorded.resolve(entry) },
  }, async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }))
  const reader = response.body.getReader()
  const chunk = bytes(sse({ ...choice({ content: 'hi' }, finishReason), usage: { prompt_tokens: 15 } }))
  source.enqueue(chunk)
  assert.deepEqual(await reader.read(), { value: chunk, done: false })
  return { reader, source, stop, records, recorded: recorded.promise }
}

test('downstream cancellation records one partial request and preserves explicit protocol stops', async () => {
  for (const [reason, status] of [[null, 'cancelled'], ['stop', 'ok'], ['length', 'incomplete'], ['error', 'failed']]) {
    const cancelled = Promise.withResolvers()
    const { reader, stop, records, recorded } = await observedChat(reason, cancelled.resolve)
    await reader.cancel('downstream')
    assert.equal(await cancelled.promise, 'downstream')
    const entry = await recorded
    stop.abort()
    assert.equal(entry.status, status)
    assert.equal(entry.input, 15)
    assert.equal(records.length, 1)
  }
})

test('upstream failure, signal abort and early EOF stay distinct and forward the original outcome', async () => {
  for (const status of ['failed', 'cancelled', 'incomplete']) {
    const { reader, source, stop, records, recorded } = await observedChat()
    const error = new Error('synthetic')
    const pending = reader.read()
    if (status === 'incomplete') {
      source.close()
      assert.equal((await pending).done, true)
    } else {
      if (status === 'failed') source.error(error)
      else stop.abort(error)
      await assert.rejects(pending, cause => cause === error)
    }
    const entry = await recorded
    assert.equal(entry.status, status)
    assert.equal(entry.input, 15)
    assert.equal(records.length, 1)
  }
})

test('a signal interrupts a backpressured reader and cancels its source with the same reason', { timeout: 2000 }, async () => {
  const stop = new AbortController()
  const pulled = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  const release = Promise.withResolvers()
  const records = []
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(bytes(sse(choice({ content: 'pending' })))) },
    pull() { pulled.resolve(); return release.promise },
    cancel(reason) { cancelled.resolve(reason); return release.promise },
  })
  const response = await observeText({
    path: chat, headers: {}, body: JSON.stringify({ model: 'synthetic' }), signal: stop.signal,
    record(entry) { records.push(entry) },
  }, async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }))
  await pulled.promise
  stop.abort()
  try {
    await assert.rejects(response.text(), cause => cause === stop.signal.reason)
    assert.equal(await cancelled.promise, stop.signal.reason)
    assert.deepEqual(records.map(entry => entry.status), ['cancelled'])
  } finally {
    release.resolve()
  }
})

test('a JSON body cut after a nested closing bracket is not a successful request', async () => {
  for (const [path, frame] of [
    [messages, { type: 'message', usage: { input_tokens: 3 } }],
    [gemini.replace('streamGenerateContent', 'generateContent'), candidate({ text: 'x' }, 'STOP')],
    [responses, { status: 'completed', usage: { input_tokens: 3 } }],
    [chat, choice({ content: 'x' }, 'stop')],
  ]) {
    const records = []
    const response = await observeText({
      path, headers: {}, body: JSON.stringify({ model: 'synthetic' }), signal: new AbortController().signal,
      record(entry) { records.push(entry) },
    }, async () => new Response(JSON.stringify(frame).slice(0, -1), { headers: { 'content-type': 'application/json' } }))
    await assert.rejects(response.json(), SyntaxError)
    assert.deepEqual(records.map(entry => entry.status), ['incomplete'])
  }
})
