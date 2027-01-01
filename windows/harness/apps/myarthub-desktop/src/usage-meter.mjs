/** Per-request counters and timing for the desktop inference relay. */
const maxRecordBytes = 1024 * 1024

function protocolFor(path) {
  switch (path) {
    case '/v1/responses': return 'responses'
    case '/v1/chat/completions': return 'chat'
    case '/v1/messages': return 'messages'
    default:
      if (typeof path === 'string' && path.startsWith('/v1beta/models/')) return 'gemini'
      return null
  }
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) return null
  return value || 0
}

function sum(a, b) {
  if (a == null || b == null) return null
  return count(a + b)
}

function combined(a, b) {
  if (a == null) return b ?? null
  if (b == null) return a
  return sum(a, b)
}

function emptyCounters() {
  return {
    prompt: null, completion: null, cached: null, write: null,
    shortWrite: null, longWrite: null,
    miss: null, tools: null, thoughts: null, total: null,
  }
}

function writeSnapshot(state, total, short, long) {
  if (total == null && short == null && long == null) return null
  const nextShort = short ?? state.shortWrite
  const nextLong = long ?? state.longWrite
  const split = combined(nextShort, nextLong)
  // Only a conflicting aggregate invalidates the previous lifetime breakdown.
  if (total != null && total !== split) {
    state.shortWrite = short
    state.longWrite = long
    return total
  }
  const changed = corrected(state.shortWrite, short) || corrected(state.longWrite, long)
  state.shortWrite = nextShort
  state.longWrite = nextLong
  // Learning one lifetime is not a correction to a larger reported total.
  const partial = nextShort == null || nextLong == null
  if (total == null && partial && !changed && state.write > split) return state.write
  return split
}

function corrected(previous, next) {
  return previous != null && next != null && previous !== next
}

// Only scalar counters survive a frame. A later snapshot can correct a reading
// to zero or omit a field. Never add successive usage objects.
function observeUsage(state, protocol, usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return
  let prompt, completion, cached, write, total, tools, thoughts, miss
  if (protocol === 'messages') {
    prompt = count(usage.input_tokens)
    completion = count(usage.output_tokens)
    cached = count(usage.cache_read_input_tokens)
    const split = usage.cache_creation
    write = writeSnapshot(state, count(usage.cache_creation_input_tokens),
      count(split?.ephemeral_5m_input_tokens) ?? count(usage.claude_cache_creation_5_m_tokens),
      count(split?.ephemeral_1h_input_tokens) ?? count(usage.claude_cache_creation_1_h_tokens))
  } else if (protocol === 'gemini') {
    prompt = count(usage.promptTokenCount)
    tools = count(usage.toolUsePromptTokenCount)
    cached = count(usage.cachedContentTokenCount)
    completion = count(usage.candidatesTokenCount)
    thoughts = count(usage.thoughtsTokenCount)
    total = count(usage.totalTokenCount)
  } else {
    const chat = protocol === 'chat'
    const primary = chat ? usage.prompt_tokens_details : usage.input_tokens_details
    const chatInput = count(usage.prompt_tokens)
    const responseInput = count(usage.input_tokens)
    // Alias details describe the same prompt only when the two totals agree or one is absent.
    const compatible = chatInput == null || responseInput == null || chatInput === responseInput
    let alternate
    if (compatible) alternate = chat ? usage.input_tokens_details : usage.prompt_tokens_details
    if (chat) {
      prompt = chatInput ?? responseInput
      completion = count(usage.completion_tokens) ?? count(usage.output_tokens)
    } else {
      prompt = responseInput ?? chatInput
      completion = count(usage.output_tokens) ?? count(usage.completion_tokens)
    }
    cached = count(primary?.cached_tokens) ?? count(alternate?.cached_tokens) ?? count(usage.cached_tokens)
    if (chat || compatible) {
      cached ??= count(usage.prompt_cache_hit_tokens)
      miss = count(usage.prompt_cache_miss_tokens)
    }
    write = cacheWrites(state, primary) ?? cacheWrites(state, alternate)
    total = count(usage.total_tokens)
  }

  // Filling a missing field does not invalidate an earlier reported total.
  // Without an inclusive prompt, DeepSeek's hits and misses supply that total.
  if (state.total != null && (corrected(state.prompt, prompt) || corrected(state.completion, completion)
    || corrected(state.tools, tools) || corrected(state.thoughts, thoughts)
    || (state.prompt == null && (corrected(state.cached, cached) || corrected(state.miss, miss))))) {
    state.total = null
  }
  state.prompt = prompt ?? state.prompt
  state.completion = completion ?? state.completion
  state.cached = cached ?? state.cached
  state.write = write ?? state.write
  state.tools = tools ?? state.tools
  state.thoughts = thoughts ?? state.thoughts
  state.miss = miss ?? state.miss
  state.total = total ?? state.total
}

function cacheWrites(state, details) {
  if (!details) return null
  const split = details.cache_write_tokens_details
  const total = count(details.cache_write_tokens) ?? count(details.cached_creation_tokens)
    ?? count(details.cache_creation_input_tokens)
  return writeSnapshot(state, total, count(split?.ttl_30m_tokens), count(split?.ttl_12h_tokens))
}

function tokenCounts(state, protocol) {
  let { prompt, cached, write, total } = state
  let output = state.completion
  let input = prompt
  if (protocol === 'messages') {
    // Messages reports three disjoint input categories.
    prompt = sum(input, (cached ?? 0) + (write ?? 0))
  } else {
    if (protocol === 'gemini') {
      prompt = sum(prompt, state.tools ?? 0)
      output = combined(output, state.thoughts)
      // Some adapters include thoughts in candidates. A reported remainder
      // can disambiguate them only if it covers both observed counts.
      if (prompt != null && total != null) {
        const remainder = total - prompt
        if (remainder >= (state.completion ?? 0) && remainder >= (state.thoughts ?? 0)) output = remainder
      }
    } else if (prompt == null && state.miss != null) {
      prompt = sum(state.miss, cached)
    } else if (cached == null && prompt != null && state.miss != null) {
      cached = count(prompt - state.miss)
    }
    const uncached = prompt == null ? state.miss : prompt - (cached ?? 0)
    input = uncached == null ? null : count(uncached - (write ?? 0))
  }
  const measured = sum(prompt, output)
  if (total == null || total < (measured ?? prompt ?? output ?? 0)) total = measured
  return { input, output, cached, write, total }
}

/**
 * Read token counts from a single image generation or video receipt. Prefer
 * OpenAI input/output fields and accept prompt/completion aliases. Missing
 * usage yields five nulls. No response metadata or text timing is returned.
 *
 * @param {unknown} [usage] The top-level usage value of the decoded response.
 * @returns {{input: number|null, output: number|null, cached: number|null,
 *   write: number|null, total: number|null}} Disjoint token counts and their total.
 */
export function mediaUsage(usage) {
  const counters = emptyCounters()
  observeUsage(counters, 'responses', usage)
  return tokenCounts(counters, 'responses')
}

function nonempty(value) {
  return typeof value === 'string' && /\S/u.test(value)
}

function hasArguments(value) {
  if (nonempty(value)) return true
  if (value && typeof value === 'object') {
    for (const key in value) if (Object.hasOwn(value, key)) return true
  }
  return false
}

function tool(call) {
  return nonempty(call?.name) || hasArguments(call?.arguments) || hasArguments(call?.args)
    || hasArguments(call?.input) || hasArguments(call?.partialArgs)
}

function textPart(part) {
  return nonempty(part?.text) || nonempty(part?.thinking) || nonempty(part?.refusal)
}

function chatDelta(delta) {
  if (!delta) return false
  return nonempty(delta.content) || nonempty(delta.reasoning_content) || nonempty(delta.reasoning)
    || nonempty(delta.reasoning_text) || nonempty(delta.refusal) || tool(delta.function_call)
    || (Array.isArray(delta.content) && delta.content.some(textPart))
    || (Array.isArray(delta.tool_calls) && delta.tool_calls.some(call => tool(call?.function) || tool(call?.custom)))
}

function responseDelta(kind, frame) {
  switch (kind) {
    case 'response.output_text.delta':
    case 'response.refusal.delta':
    case 'response.reasoning.delta':
    case 'response.reasoning_text.delta':
    case 'response.reasoning_summary_text.delta':
    case 'response.function_call_arguments.delta':
    case 'response.custom_tool_call_input.delta':
    case 'response.mcp_call_arguments.delta':
    case 'response.code_interpreter_call_code.delta':
      return nonempty(frame.delta)
    case 'response.content_part.added':
    case 'response.reasoning_summary_part.added':
      return textPart(frame.part)
    case 'response.output_item.added': {
      const item = frame.item
      if (typeof item?.type === 'string' && item.type.endsWith('_call')) return tool(item)
      return Array.isArray(item?.content) && item.content.some(textPart)
    }
    default: return false
  }
}

function messageDelta(kind, frame) {
  if (kind === 'content_block_start') {
    const block = frame.content_block
    return textPart(block) || ((block?.type === 'tool_use' || block?.type === 'server_tool_use') && tool(block))
  }
  if (kind !== 'content_block_delta') return false
  return textPart(frame.delta) || nonempty(frame.delta?.partial_json)
}

function geminiPart(part) {
  return nonempty(part?.text) || tool(part?.functionCall) || nonempty(part?.executableCode?.code)
}

function end(state, terminal) {
  if (state.terminal === 'failed' || terminal == null) return
  if (terminal === 'ok' && state.terminal === 'incomplete') return
  state.terminal = terminal
}

function reason(value) {
  switch (value) {
    case 'stop': case 'tool_calls': case 'function_call': case 'end_turn':
    case 'stop_sequence': case 'tool_use': case 'STOP': case 'completed':
      return 'ok'
    case 'length': case 'max_tokens': case 'max_output_tokens': case 'model_context_window_exceeded':
    case 'incomplete': case 'pause_turn': case 'MAX_TOKENS': case 'CONTINUATION':
      return 'incomplete'
    case 'error': case 'failed': case 'cancelled': case 'canceled': case 'refusal':
    case 'content_filter': case 'insufficient_system_resource': case 'SAFETY': case 'RECITATION':
    case 'BLOCKLIST': case 'PROHIBITED_CONTENT': case 'SPII': case 'MALFORMED_FUNCTION_CALL':
    case 'UNEXPECTED_TOOL_CALL': case 'IMAGE_SAFETY': case 'OTHER': case 'LANGUAGE':
    case 'IMAGE_PROHIBITED_CONTENT': case 'IMAGE_RECITATION': case 'NO_IMAGE': case 'IMAGE_OTHER':
    case 'TOO_MANY_TOOL_CALLS':
      return 'failed'
    default: return null
  }
}

function observeFrame(state, protocol, frame, event, streamed, now) {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return
  const kind = frame.type || event
  if (frame.error || kind === 'error' || kind === 'response.failed' || kind === 'response.error'
    || kind === 'response.cancelled') end(state, 'failed')
  let content = false
  const timing = streamed && state.firstMs === undefined
  switch (protocol) {
    case 'responses': {
      const response = frame.response ?? frame
      if (response.error) end(state, 'failed')
      if (kind === 'response.incomplete' || response.incomplete_details) end(state, 'incomplete')
      if (kind === 'response.completed' || kind === 'response.done') end(state, 'ok')
      end(state, reason(response.status))
      observeUsage(state, protocol, response.usage ?? frame.usage)
      if (timing) content = responseDelta(kind, frame)
      if (typeof kind === 'string' && kind.startsWith('response.')) state.unfinished = true
      break
    }
    case 'chat':
      observeUsage(state, protocol, frame.usage)
      if (!Array.isArray(frame.choices)) break
      for (const choice of frame.choices) {
        if (choice?.error || choice?.delta?.error || choice?.message?.error) end(state, 'failed')
        end(state, reason(choice?.finish_reason))
        if (choice?.delta) state.unfinished = true
        if (timing && chatDelta(choice?.delta)) content = true
      }
      break
    case 'messages': {
      if (kind === 'message_start' || kind === 'content_block_start' || kind === 'content_block_delta'
        || kind === 'message_delta') state.unfinished = true
      if (kind === 'message_stop') end(state, 'ok')
      const stop = reason(frame.delta?.stop_reason ?? frame.stop_reason)
      if (!streamed || stop !== 'ok') end(state, stop)
      observeUsage(state, protocol, frame.message?.usage)
      observeUsage(state, protocol, frame.usage)
      if (timing) content = messageDelta(kind, frame)
      break
    }
    case 'gemini':
      observeUsage(state, protocol, frame.usageMetadata)
      if (frame.promptFeedback?.blockReason && frame.promptFeedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
        end(state, 'failed')
      }
      if (!Array.isArray(frame.candidates)) break
      for (const candidate of frame.candidates) {
        end(state, reason(candidate?.finishReason))
        const parts = candidate?.content?.parts
        if (!Array.isArray(parts)) continue
        if (streamed) state.unfinished = true
        if (timing && parts.some(geminiPart)) content = true
      }
      break
  }
  if (content) {
    state.firstMs = null
    if (count(now) != null && state.startedAt != null) state.firstMs = Math.max(0, now - state.startedAt)
  }
}

function readPayload(state, protocol, data, event, streamed, now) {
  if (data === '[DONE]') {
    if (protocol === 'chat' && streamed) end(state, 'ok')
    return
  }
  if (!data.startsWith('{') && !data.startsWith('[')) return
  let value
  try {
    value = JSON.parse(data)
  } catch (error) {
    // JSON errors may contain model output. Discard the entire invalid record.
    if (!streamed || (!data.endsWith('}') && !data.endsWith(']'))) state.unfinished = true
    return
  }
  if (protocol === 'gemini' && Array.isArray(value)) {
    for (const frame of value) observeFrame(state, protocol, frame, event, streamed, now)
  } else {
    observeFrame(state, protocol, value, event, streamed, now)
  }
}

function readEvent(state, protocol, text, now, lineTimes) {
  if (text.startsWith('data:') && !/[\r\n]/.test(text)) {
    readPayload(state, protocol, text.slice(5).trim(), '', true, now)
    return
  }
  let event = ''
  const lines = []
  const times = []
  for (const [i, line] of text.split(/\r\n?|\n/).entries()) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    if (line.startsWith('data:')) {
      lines.push(line.slice(5).trim())
      times.push(lineTimes[i] ?? now)
    }
  }
  if (event === 'error' || event === 'response.failed') end(state, 'failed')
  if (event === 'response.incomplete') end(state, 'incomplete')
  if (!lines.length) return
  // Some compatible relays separate whole JSON objects with just one newline.
  if (lines.length > 1 && lines.every(line => line === '[DONE]' || (line.startsWith('{') && line.endsWith('}')))) {
    for (const [i, data] of lines.entries()) readPayload(state, protocol, data, event, true, times[i])
  } else {
    readPayload(state, protocol, lines.join('\n').trim(), event, true, times.at(-1))
  }
}

/**
 * Observe one inference response without mutating or retaining caller buffers.
 * Each push consumes a Uint8Array and its arrival time in epoch milliseconds.
 * finish flushes an unterminated SSE event or one JSON body, then ignores pushes.
 * Both clocks default to Date.now(). Repeated finishes return independent snapshots.
 *
 * input excludes reported reads (cached) and writes (write). output includes
 * reasoning once. total uses the reported total unless absent or smaller than
 * the measured sum. Unknown counters are null, including absent cache fields.
 * firstMs times the first nonblank text, reasoning or tool fragment in SSE or
 * a Gemini streaming array, never a non-streaming body. A failure takes precedence
 * over an incomplete or normal stop. Transport interruptions take precedence over
 * an inferred early EOF, but never over an explicit protocol stop. Unrecognized
 * responses have a null terminal. Only an unfinished record is buffered (up to
 * 1 MiB). Oversize events and array elements are skipped individually.
 *
 * @param {string} path /v1/responses, /v1/chat/completions, /v1/messages or /v1beta/models/...
 * @param {number} startedAt Request start in epoch milliseconds.
 * @returns {{push: (chunk: Uint8Array, now?: number) => void,
 *   finish: (now?: number, interrupted?: boolean) => {input: number|null, output: number|null, cached: number|null,
 *     write: number|null, total: number|null, firstMs: number|null, terminal: 'ok'|'incomplete'|'failed'|null}}}
 */
export function createUsageMeter(path, startedAt) {
  const protocol = protocolFor(path)
  const state = {
    ...emptyCounters(), startedAt: count(startedAt), firstMs: undefined, terminal: null, unfinished: false,
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = new Uint8Array(0)
  let size = 0
  let skipping = false
  let json = null
  let array = null
  const lineTimes = []
  let hasLine = false
  let afterCR = false
  let arrivedAt = null
  let finished = false

  function append(chunk, from, to) {
    if (skipping || from === to) return
    const required = size + to - from
    if (required > maxRecordBytes) {
      skipping = true
      buffer.fill(0, 0, size)
      size = 0
      return
    }
    if (required > buffer.length) {
      const capacity = Math.min(maxRecordBytes, Math.max(1024, 2 * buffer.length, required))
      const next = new Uint8Array(capacity)
      next.set(buffer.subarray(0, size))
      buffer.fill(0, 0, size)
      buffer = next
    }
    buffer.set(chunk.subarray(from, to), size)
    size = required
  }

  function flush(now, chunk, from = 0, to = 0) {
    try {
      if (skipping || size + to - from > maxRecordBytes) return
      // Most events fit in one network read. Only fragmented records need a copy.
      let record
      if (size === 0) {
        if (from === to) return
        record = chunk.subarray(from, to)
      } else {
        append(chunk, from, to)
        record = buffer.subarray(0, size)
      }
      const text = decoder.decode(record).trim()
      if (json) readPayload(state, protocol, text, '', array != null, now)
      else readEvent(state, protocol, text, now, lineTimes)
    } catch (error) {
      // A bad record cannot interrupt the relay or expose a decoder diagnostic.
      state.unfinished = true
    } finally {
      if (size) buffer.fill(0, 0, size)
      size = 0
      lineTimes.length = 0
      skipping = false
    }
  }

  // streamGenerateContent may send an array instead of SSE. Find the end of
  // each object in bytes; JSON.parse still validates each complete element.
  function pushArray(chunk, from, now) {
    if (array.ended) return
    for (let i = from; i < chunk.length; i++) {
      const byte = chunk[i]
      if (array.depth === 0) {
        if (byte === 44 || byte === 32 || byte === 9 || byte === 10 || byte === 13) continue
        if (byte !== 123) {
          array.ended = true
          return
        }
        from = i
      }
      if (array.escaped) array.escaped = false
      else if (array.quoted && byte === 92) array.escaped = true
      else if (byte === 34) array.quoted = !array.quoted
      else if (!array.quoted && byte === 123) array.depth++
      else if (!array.quoted && byte === 125) {
        array.depth--
        if (array.depth === 0) flush(now, chunk, from, i + 1)
      }
    }
    if (array.depth) append(chunk, from, chunk.length)
  }

  function push(chunk, now = Date.now()) {
    if (finished || !protocol || !(chunk instanceof Uint8Array) || !chunk.length) return
    if (typeof now !== 'number') now = NaN
    let from = 0
    if (json == null) {
      // Ignore leading JSON whitespace and an optional split UTF-8 BOM.
      while (from < chunk.length) {
        const byte = chunk[from]
        if (byte !== 32 && byte !== 9 && byte !== 10 && byte !== 13
          && byte !== 0xef && byte !== 0xbb && byte !== 0xbf) break
        from++
      }
      if (from === chunk.length) return
      json = chunk[from] === 123 || chunk[from] === 91
      if (chunk[from] === 91 && protocol === 'gemini' && path.split('?')[0].endsWith(':streamGenerateContent')) {
        array = { depth: 0, quoted: false, escaped: false, ended: false }
        state.unfinished = true
        from++
      }
    }
    if (array) return pushArray(chunk, from, now)
    if (json) {
      append(chunk, from, chunk.length)
      return
    }

    // ASCII line breaks cannot split a UTF-8 code point. Decode once per
    // complete event, even if each byte arrived in a separate packet.
    for (let i = from; i < chunk.length; i++) {
      const byte = chunk[i]
      if (byte !== 10 && byte !== 13) {
        hasLine = true
        afterCR = false
        arrivedAt = now
        continue
      }
      if (byte === 10 && afterCR) {
        afterCR = false
        if (!size && from === i) from++
        continue
      }
      afterCR = byte === 13
      if (hasLine) {
        if (state.firstMs === undefined && !skipping && size + i - from <= maxRecordBytes) lineTimes.push(arrivedAt)
        hasLine = false
        continue
      }
      flush(arrivedAt ?? now, chunk, from, i)
      from = i + 1
    }
    append(chunk, from, chunk.length)
  }

  function finish(now = Date.now(), interrupted = false) {
    if (!finished) {
      finished = true
      flush(arrivedAt ?? now, buffer)
      buffer = null
    }
    const { firstMs = null } = state
    let { terminal } = state
    if (terminal == null && state.unfinished && !interrupted) terminal = 'incomplete'
    return { ...tokenCounts(state, protocol), firstMs, terminal }
  }

  return { push, finish }
}
