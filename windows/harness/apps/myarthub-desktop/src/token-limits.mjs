/** Token units only. Transport bytes and upload sizes have separate limits. */
export const maximumTokens = 10_000_000
export const tokenFields = ['contextWindow', 'maxInputTokens', 'maxOutputTokens']

/** Parse a whole token count or decimal K/M shorthand, never a partial number. */
export function parseTokenCount(text) {
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)[ \t]*([km]?)$/i.exec(text.trim())
  if (!match) return
  const unit = match[2].toLowerCase()
  const count = Number(match[1].replaceAll(',', '')) * (unit === 'm' ? 1_000_000 : unit === 'k' ? 1_000 : 1)
  if (Number.isSafeInteger(count) && count > 0) return count
}

/**
 * Calculate the next request's budget without changing the saved preference.
 * @param caps Independent limits for this route, not the current request.
 * @param preferred Explicit choices for the account and full route ID.
 * @returns The active window and the independent input and output ceilings.
 */
export function effectiveLimits(caps, preferred = {}) {
  const contextWindow = Math.min(caps.contextWindow, preferred.contextWindow ?? caps.defaultContextWindow ?? caps.contextWindow)
  // A model can support a whole window of input OR output. Do not pre-reserve
  // its entire output capacity on every prompt. The adapter and final wire
  // guard reduce automatic output to the space remaining for this call.
  const input = Math.min(contextWindow, caps.maxInputTokens, preferred.maxInputTokens ?? caps.maxInputTokens)
  const output = Math.min(contextWindow, caps.maxOutputTokens, preferred.maxOutputTokens ?? caps.maxOutputTokens)
  // A narrower default can make an older reservation as large as the whole
  // window. Treat it as a ceiling, not a reservation of all but one token.
  if ((preferred.maxInputTokens == null && preferred.maxOutputTokens == null)
    || (preferred.maxInputTokens != null && input === contextWindow)
    || (preferred.maxOutputTokens != null && output === contextWindow)) {
    return { contextWindow, maxInputTokens: input, maxOutputTokens: output }
  }
  const reserved = preferred.maxOutputTokens == null ? 1 : output
  const maxInputTokens = Math.max(1, Math.min(input, contextWindow - reserved))
  const maxOutputTokens = preferred.maxInputTokens == null ? output : Math.min(output, contextWindow - maxInputTokens)
  return { contextWindow, maxInputTokens, maxOutputTokens }
}

/**
 * Validate an editor submission against the latest route, not an earlier projection.
 * @param caps Current capacity metadata.
 * @param preferred Partial preference object; an empty object restores automatic limits.
 * @returns A detached preference with only positive integer fields.
 */
export function validateLimits(caps, preferred) {
  if (!preferred || typeof preferred !== 'object' || Array.isArray(preferred) ||
      Object.keys(preferred).some(key => !tokenFields.includes(key))) throw new Error('模型限制格式不正确')
  const result = {}
  for (const key of tokenFields) {
    if (!Object.hasOwn(preferred, key)) continue
    const n = preferred[key]
    if (!Number.isSafeInteger(n) || n < 1 || n > caps[key]) throw new Error('请输入不超过当前线路上限的正整数')
    result[key] = n
  }
  const { contextWindow } = effectiveLimits(caps, result)
  if ((result.maxInputTokens ?? 1) + (result.maxOutputTokens ?? 1) > contextWindow) {
    throw new Error('最大输入加最大输出不能超过上下文长度，请为输入和输出各保留至少 1 个 Token')
  }
  return result
}
