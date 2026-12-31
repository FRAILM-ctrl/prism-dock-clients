const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const normal = ['low', 'medium', 'high']
const openAiExtended = [...normal, 'xhigh']
const openAiFull = [...openAiExtended, 'max']
const claudeNoXhigh = [...normal, 'max']
const claudeFull = [...normal, 'xhigh', 'max']
const geminiMinimal = ['minimal', ...normal]

const protocolLevels = {
  chat: new Set(levels),
  responses: new Set(levels),
  messages: new Set(['low', 'medium', 'high', 'xhigh', 'max']),
  gemini: new Set([...geminiMinimal, 'xhigh']),
}

function openAiLevels(base) {
  if (/^gpt-6\.3-astra(?:-sale)?$/.test(base)) return openAiFull
  if (/^gpt-6\.2-(?:astra|sol)$/.test(base)) return openAiFull
  if (/^gpt-6\.1-(?:terra|sol)$/.test(base)) return openAiFull
  if (/^gpt-6-(?:astra|sol|luna)$/.test(base)) return openAiFull
  if (/^gpt-5\.5$/.test(base)) return openAiExtended
  if (/^gpt-5\.4(?:-mini)?$/.test(base)) return openAiExtended
  if (/^gpt-5\.3-codex$/.test(base)) return openAiExtended
  if (/^gpt-5\.2$/.test(base)) return openAiExtended
  if (/^gpt-5\.1$/.test(base)) return normal
  if (/^(?:o1(?:-mini)?|o3(?:-mini)?|o4-mini)$/.test(base)) return normal
  return []
}

function claudeLevels(base) {
  const name = base.replaceAll('.', '-')
  if (name === 'claude-opus-4-5') return normal
  if (/^claude-(?:opus|sonnet)-4-6$/.test(name)) return claudeNoXhigh
  if (/^claude-opus-4-(?:7|8)$/.test(name)) return claudeFull
  if (/^claude-(?:opus|sonnet|haiku)-5-5$/.test(name)) return claudeFull
  if (/^claude-(?:fable|mythos)-5-(?:1|2)$/.test(name)) return claudeFull
  if (name === 'claude-mythos-preview') return claudeNoXhigh
  return []
}

function geminiBase(base) {
  // These suffixes identify routed copies of the same public Gemini model.
  return base.replace(/-(?:aistudio|vertex|vertex-express|anti-truncation|canvas|deepsearch|extended|enterprise|cursor)$/, '')
}

function geminiLevels(base) {
  const name = geminiBase(base)
  if (/^gemini-4-(?:carbon|argon)$/.test(name)) return normal
  if (/^gemini-4-(?:neon|hydrogen)$/.test(name)) return [...normal, 'xhigh']
  if (/^gemini-3\.8-flash$/.test(name)) return normal
  if (/^gemini-3\.6-flash(?:-preview)?$/.test(name)) return geminiMinimal
  if (/^gemini-3\.5-flash-lite(?:-preview)?$/.test(name)) return geminiMinimal
  if (/^gemini-3\.1-pro-preview$/.test(name)) return normal
  if (/^gemini-3\.1-flash-lite$/.test(name)) return geminiMinimal
  if (/^gemini-3\.1-flash-lite-image$/.test(name)) return ['minimal', 'high']
  if (/^gemini-nano-banana-(?:3|2\.1)$/.test(name)) return ['minimal', 'medium', 'high']
  if (/^gemini-3-flash-preview$/.test(name)) return geminiMinimal
  if (/^gemini-3-pro-preview$/.test(name)) return ['low', 'high']
  if (/^gemini-robotics-er-2-preview$/.test(name)) return geminiMinimal
  // Gemini 2.5 exposes a numeric thinking budget on generateContent, not the
  // categorical thinkingLevel field this client currently sends.
  return []
}
function knownLevels(protocol, base) {
  if (['responses', 'chat'].includes(protocol) && (/^gpt-/.test(base) || /^o[134](?:-|$)/.test(base))) return openAiLevels(base)
  if (protocol === 'messages' && /^claude-/.test(base)) return claudeLevels(base)
  if (protocol === 'gemini' && /^gemini-/.test(base)) return geminiLevels(base)
  return []
}

function normalizedModelId(publicId) {
  return publicId.split('@', 1)[0].toLowerCase().replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, '')
}

/** Whether this exact Claude Messages model accepts Anthropic's adaptive effort field. */
export function usesAdaptiveClaudeEffort(model) {
  if (model?.protocol !== 'messages' || !model.publicId || model.capabilities?.reasoning === false) return false
  if (model.capabilities?.adaptiveThinking === false || model.capabilities?.adaptive_thinking === false) return false
  if (model.capabilities?.adaptiveThinking === true || model.capabilities?.adaptive_thinking === true) return true
  const base = normalizedModelId(model.publicId).replaceAll('.', '-')
  return /^claude-(?:(?:opus|sonnet)-4-(?:6|7|8)|(?:opus|sonnet|haiku)-5-5|(?:fable|mythos)-5-(?:1|2)|mythos-preview)$/.test(base)
}

const endpointTypes = {
  chat: new Set(['openai', 'openai-chat']),
  responses: new Set(['openai-response', 'openai-responses']),
  messages: new Set(['anthropic', 'claude', 'anthropic-messages']),
  gemini: new Set(['gemini', 'google-generative-ai']),
}

function routeMatches(entry, protocol) {
  const types = entry.supported_endpoint_types
  return !Array.isArray(types) || types.length === 0 || types.some(type => endpointTypes[protocol]?.has(type))
}

function effortHint(entry) {
  const caps = entry.capabilities
  return entry.reasoning_efforts ?? entry.supported_reasoning_efforts ?? caps?.reasoning_efforts ?? caps?.reasoning?.efforts
}

function effortIds(hints) {
  if (!Array.isArray(hints)) return []
  return hints.map(item => typeof item === 'string' ? item.toLowerCase() :
    typeof item?.id === 'string' ? item.id.toLowerCase() : null).filter(id => levels.includes(id))
}

// Per-route declarations and explicit denials take precedence over family data.
export function readEffortHints(entries, capabilities, protocol) {
  let permitted
  for (const entry of entries) {
    if (!routeMatches(entry, protocol)) continue
    const caps = entry.capabilities
    const hints = effortHint(entry)
    if (caps?.reasoning === false || entry.reasoning === false || hints === false) permitted = []
    if (Array.isArray(hints)) {
      const ids = effortIds(hints)
      permitted = (permitted ?? levels).filter(id => ids.includes(id))
    }
    if (caps?.persistent === false || caps?.reasoning === false || entry.reasoning === false) capabilities.persistent = false
  }
  if (permitted !== undefined) capabilities.reasoningLevels = permitted
}

export function modelEfforts(model) {
  const { protocol, publicId, adapter = {}, capabilities = {} } = model
  const valid = protocolLevels[protocol]
  if (!valid || capabilities.reasoning === false || !publicId) return false

  const base = normalizedModelId(publicId)
  const known = knownLevels(protocol, base)
  const advertised = Array.isArray(capabilities.reasoningLevels) ? capabilities.reasoningLevels : undefined
  const manual = adapter.reasoningEfforts
  let allowed = advertised ?? known

  // An explicit per-model declaration may describe an otherwise unknown model.
  // For known model families, it can only narrow the verified provider matrix.
  if (manual) {
    const manualIds = levels.filter(id => valid.has(id) && typeof manual[id] === 'string' && manual[id].length > 0)
    allowed = manualIds
  }
  if (advertised) allowed = allowed.filter(id => advertised.includes(id))
  if (known.length) allowed = allowed.filter(id => known.includes(id))
  allowed = allowed.filter(id => valid.has(id))
  if (!allowed.length) return false

  return Object.fromEntries(allowed.map(id => [id, manual?.[id] ?? id]))
}





