/** Offline model references. These are not assertions about a hosted channel. */
import { endpointProtocols, geminiBaseName, normalizedModelId } from './model-efforts.mjs'
import { maximumTokens, tokenFields } from './token-limits.mjs'

const names = {
  contextWindow: ['context_window', 'context_length', 'contextWindow', 'contextLength', 'max_context_tokens', 'max_context_length'],
  maxInputTokens: ['max_input_tokens', 'maxInputTokens', 'inputTokenLimit', 'input_token_limit', 'max_prompt_tokens', 'maxPromptTokens', 'input_limit'],
  maxOutputTokens: ['max_output_tokens', 'maxOutputTokens', 'outputTokenLimit', 'output_token_limit', 'max_completion_tokens', 'maxCompletionTokens', 'output_limit'],
}

// Context, output, then independent input if published. OpenAI model cards
// distinguish maximum input from the 272K default. Other references use
// provider model cards or the pinned pi-ai data, never price or upload size.
function reference(id) {
  const name = normalizedModelId(id)
  if (/^gpt-(?:6\.3-astra(?:-sale)?|6\.2-(?:astra|sol)|6\.1-(?:terra|sol)|6-(?:astra|sol|luna)|5\.6-sol)$/.test(name)) {
    return [1_050_000, 128_000, 922_000]
  }
  if (/^gpt-5(?:-mini|-nano|-pro|\.1|\.2(?:-pro)?|\.3-codex|\.4-(?:mini|nano))?$/.test(name)) return [400_000, 128_000]
  if (/^minimax-(?:m3|m3\.1-flash)$/.test(name)) return [1_000_000, 524_288]
  if (name === 'minimax-m4') return [1_000_000, 262_144]
  if (/^deepseek-(?:flash|v4-pro|v4[.-]1-flash(?:-1214)?)$/.test(name)) return [1_048_576, 393_216]
  if (/^deepseek-v4[.-]1-flash-(?:260910|261017)$/.test(name)) return [1_000_000, 384_000]
  if (name === 'step-5-preview') return [1_000_000, 64_000, 1_000_000]
  if (/^glm-5\.(?:2(?:-highspeed)?|3(?:-flash|-highspeed)?|4)$/.test(name)) return [1_000_000, 131_072]
  if (/^mimo-v2\.6-(?:pro(?:-ultraspeed)?|flash)$/.test(name)) return [1_048_576, 131_072]
  if (/^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/.test(name)) return [1_048_576, 1_048_576]
  if (/^grok-4\.[567]$/.test(name)) return [500_000, 500_000]
  const claude = name.replaceAll('.', '-')
  if (/^claude-(?:haiku|opus|sonnet)-4-5$/.test(claude)) return [200_000, 64_000]
  if (/^claude-(?:opus-4-[678]|sonnet-4-6|(?:sonnet|opus)-5(?:-[56])?|haiku-5-5|fable-5(?:-[12])?)$/.test(claude)) return [1_000_000, 128_000]
  const gemini = geminiBaseName(name)
  if (/^gemini-(?:4-)?helium$/.test(gemini)) return [1_048_576, 65_536]
  // These desktop calls stream. The non-streaming 32,768 limit is lower.
  if (/^gemini-4-(?:argon|carbon)$/.test(gemini)) return [1_048_576, 65_536]
  if (/^gemini-(?:4-(?:neon|hydrogen)|3\.1-(?:pro|flash-lite)(?:-preview)?|3\.[5-8]-flash(?:-lite)?|3-flash-preview)$/.test(gemini)) return [1_048_576, 65_536]
  return []
}

function limitsFrom(rows, protocol) {
  const limits = {}
  let legacyOutput
  const accept = (field, value) => {
    if (!Number.isSafeInteger(value) || value < (field === 'contextWindow' ? 2 : 1)) return
    limits[field] = Math.min(value, limits[field] ?? value)
  }
  for (const row of rows) {
    const types = row.supported_endpoint_types
    if (types?.length && !endpointProtocols(new Set(types)).has(protocol)) continue
    const sources = [row, row.capabilities, row.top_provider]
    for (const [endpoint, details] of Object.entries(row.endpoint_limits ?? {})) {
      if (endpoint === protocol || endpointProtocols(new Set([endpoint])).has(protocol)) sources.push(details)
    }
    for (const item of sources) {
      if (!item || typeof item !== 'object') continue
      // Only interpret bare context/input/output inside a limits block.
      for (const block of [item.limits, item.limit]) {
        accept('contextWindow', block?.context)
        accept('maxInputTokens', block?.input)
        accept('maxOutputTokens', block?.output)
      }
      for (const source of [item, item.limits, item.limit]) {
        if (!source) continue
        for (const field of tokenFields) for (const key of names[field]) accept(field, source[key])
        for (const n of [source.max_tokens, source.maxTokens]) {
          if (Number.isSafeInteger(n) && n > 0) legacyOutput = Math.min(n, legacyOutput ?? n)
        }
      }
    }
  }
  // Legacy max_tokens can mean the whole window. Never let it override a
  // specifically declared completion/output ceiling on another matching row.
  if (legacyOutput && !limits.maxOutputTokens) limits.maxOutputTokens = legacyOutput
  return limits
}

/**
 * Merge duplicate declarations for one selected endpoint, field by field.
 * @param rows Raw entries for the exact public ID.
 * @param protocol Selected inference protocol.
 * @param id Unmodified model name including its billing group.
 * @returns Serializable capacities and their origin, with conservative local fallbacks.
 */
export function catalogLimits(rows, protocol, id) {
  const declared = limitsFrom(rows, protocol)
  const [context, output, input] = reference(id)
  const origin = (key, suggested) => declared[key] ? 'catalog' : suggested ? 'profile' : 'fallback'
  const unknownWindow = Math.max(272_000, declared.maxInputTokens ?? 0, declared.maxOutputTokens ?? 0)
  const contextWindow = Math.min(maximumTokens, declared.contextWindow ?? context ?? unknownWindow)
  const maxInputTokens = Math.min(contextWindow, declared.maxInputTokens ?? input ?? contextWindow)
  const maxOutputTokens = Math.min(contextWindow, declared.maxOutputTokens ?? output ?? 8_192)
  return { contextWindow, maxInputTokens, maxOutputTokens, limitSources: {
    contextWindow: origin('contextWindow', context),
    maxInputTokens: !declared.maxInputTokens && !input ? 'context' : origin('maxInputTokens', input),
    maxOutputTokens: origin('maxOutputTokens', output),
  } }
}
