import { maximumTokens } from './token-limits.mjs'

/** Local guard for the final serialized endpoint request, including internal follow-up rounds. */
export class InputLimitError extends Error {
  constructor(estimated, limit) {
    super('本次输入预计约 ' + estimated + ' 个 Token，超过当前最大输入 ' + limit +
      '（含历史、系统提示和工具）。请缩短内容、压缩对话或调整模型限制。')
  }
}

/** A local setting cannot accommodate the selected manual thinking mode. */
export class OutputLimitError extends Error {
  constructor() {
    super('当前剩余输出空间不足以开启手动思考。请将最大输出调至 1024 个 Token 以上，缩短输入或取消手动思考。')
  }
}

/** Decode the private immutable adapter budget, never a site or user header. */
export function tokenBudget(header) {
  if (header == null) return
  const match = /^([1-9]\d{0,7}):([1-9]\d{0,7}):([1-9]\d{0,7})$/.exec(header)
  if (!match) throw new Error('Invalid local token limits')
  const [input, output, contextWindow] = match.slice(1).map(Number)
  if (contextWindow < 2 || contextWindow > maximumTokens || input > contextWindow || output > contextWindow) throw new Error('Invalid local token limits')
  return { input, output, contextWindow }
}

// The provider's tokenizer is not available locally. Price ASCII at about
// 4 characters/token, CJK at about one, and keep base64 bytes out of text.
// The SDK's image and media admission checks remain separate.
function estimate(data) {
  let media = 0
  const prompt = JSON.stringify([data.instructions, data.system, data.systemInstruction,
    data.input, data.messages, data.contents, data.tools, data.tool_choice, data.toolConfig,
    data.response_format, data.text?.format, data.generationConfig?.responseSchema], function (key, value) {
    if (typeof value !== 'string') return value
    const inline = key === 'data' && (this.mimeType || this.mime_type || this.type === 'base64' || this.format)
    const embedded = (key === 'url' || key === 'image_url' || key === 'audio_url' || key === 'video_url' || key === 'file_data') && value.startsWith('data:')
    if (!inline && !embedded && key !== 'fileUri') return value
    media += 1_024
    return ''
  })
  return Math.ceil((3 * Buffer.byteLength(prompt) - prompt.length) / 8) + media
}

/**
 * Apply the route's upper bounds without raising a caller's smaller request.
 * @param body Encoded POST after protocol-specific transformations.
 * @param path Accepted inference route.
 * @param budget Per-call input and output limits; absent for older local clients.
 * @returns The original buffer unless an SDK cap needs correction.
 */
export function enforceTokenBudget(body, path, budget) {
  if (!budget) return body
  const data = JSON.parse(body)
  const input = estimate(data)
  const usableInput = Math.min(budget.input, budget.contextWindow - 1)
  if (input > usableInput) throw new InputLimitError(input, usableInput)
  const gemini = path.startsWith('/v1beta/')
  const options = gemini ? (data.generationConfig ??= {}) : data
  const key = gemini ? 'maxOutputTokens' : path === '/v1/responses' ? 'max_output_tokens'
    : path === '/v1/chat/completions' && Object.hasOwn(data, 'max_completion_tokens') ? 'max_completion_tokens' : 'max_tokens'
  const requested = options[key]
  const remaining = Math.min(budget.output, budget.contextWindow - input)
  const output = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, remaining) : remaining
  let changed = output !== requested
  options[key] = output
  if (path === '/v1/messages' && data.thinking?.budget_tokens >= output) {
    if (output <= 1_024) throw new OutputLimitError()
    data.thinking.budget_tokens = output - 1
    changed = true
  }
  return changed ? Buffer.from(JSON.stringify(data)) : body
}
