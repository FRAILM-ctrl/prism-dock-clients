// Public route suffixes such as @cn-low and @max are billing groups, not efforts.
// Normalize only for lookup. Keep the original id for selection, storage and I/O.
const normal = ['low', 'medium', 'high']
const extended = [...normal, 'xhigh']
const full = [...extended, 'max']
const withMinimal = ['minimal', ...normal]
const lowHighMax = ['low', 'high', 'max']
const switches = ['disabled', 'enabled']
const levels = [...switches, 'minimal', ...full]
const protocols = {
  chat: ['openai', 'openai-chat', 'openai-completions', 'openai-chat-completions'],
  responses: ['openai-response', 'openai-responses'],
  messages: ['anthropic', 'claude', 'anthropic-messages'],
  gemini: ['gemini', 'google-generative-ai'],
}

export function endpointProtocols(types) {
  return new Set(Object.keys(protocols).filter(key => protocols[key].some(type => types.has(type))))
}

/**
 * Older catalogs label Astra as openai even though the desktop selects Responses.
 * @param entries Catalog rows for one exact public model ID.
 * @param protocol Selected protocol.
 * @returns Shared and matching rows, preferring explicit Responses over legacy OpenAI rows.
 */
export function protocolRows(entries, protocol) {
  const matches = type => protocols[protocol].includes(type)
  const legacyAstra = protocol === 'responses' && /^gpt-6\.3-astra(?:-sale)?(?:@|$)/.test(entries[0]?.id)
    && !entries.some(row => row.supported_endpoint_types?.some(matches))
  return entries.filter(row => {
    const types = row.supported_endpoint_types
    return !types?.length || types.some(matches) || (legacyAstra && types.includes('openai'))
  })
}

export function normalizedModelId(publicId) {
  return publicId.split('@', 1)[0].toLowerCase()
    .replace(/^(?:models|openai|anthropic|google|xai|deepseek|minimax|moonshotai|zai|xiaomi|stepfun)\//, '')
    .replace(/^\[(?:官逆|aistudio|enterprise|vertex ai express)\](?=gemini-)/, '')
    .replace(/(?:-(?:thinking|\d{8}|\d{4}-\d{2}-\d{2}))+$/, '')
}

export function isClaudeModel(publicId) {
  return /^claude(?:-|$)/.test(normalizedModelId(publicId))
}

function openAiLevels(base) {
  if (/^gpt-6\.3-astra(?:-sale)?$/.test(base)) return full
  if (/^gpt-6(?:\.2-(?:astra|sol)|\.1-(?:terra|sol)|-(?:sol|luna))$/.test(base)) return ['disabled', ...full]
  if (/^gpt-6\.[12]-(?:astra|sol|terra)-healthcare$/.test(base)) return full
  if (/^gpt-6-(?:astra|sol|luna|cyber)(?:-healthcare)?$/.test(base)) return full
  if (/^gpt-5\.6-(?:sol|luna|terra)$/.test(base)) return ['disabled', ...full]
  if (base === 'gpt-5.6-cyber') return full
  if (/^gpt-5\.(?:2|4|5)-pro$/.test(base)) return ['medium', 'high', 'xhigh']
  if (/^gpt-5\.(?:2|3-codex|4(?:-mini|-nano)?|5)$/.test(base)) return extended
  if (base === 'gpt-5.1') return normal
  if (/^gpt-5(?:-mini|-nano)?$/.test(base)) return withMinimal
  if (base === 'gpt-5-pro') return ['high']
  if (/^(?:o1(?:-mini)?|o3(?:-mini|-pro)?|o4-mini)$/.test(base)) return normal
  return []
}

function claudeLevels(base) {
  const name = base.replaceAll('.', '-')
  if (/^claude-(?:haiku|sonnet)-4-5$/.test(name)) return ['disabled', ...normal]
  if (name === 'claude-opus-4-5') return normal
  if (/^claude-(?:opus|sonnet)-4-6$/.test(name) || name === 'claude-mythos-preview') return [...normal, 'max']
  if (/^claude-opus-4-(?:7|8)$/.test(name)) return full
  if (/^claude-(?:(?:opus|sonnet)-5(?:-5|-6)?|haiku-5-5|(?:fable|mythos)-5(?:-1|-2)?)$/.test(name)) return full
  return []
}

export function geminiBaseName(base) {
  return base.replace(/(?:-(?:aistudio|vertex(?:-express)?|anti-truncation|抗截断|s1|canvas|deepsearch|extended|enterprise|cursor|tools|customtools|black(?:-count)?|video))+$/, '')
}

function geminiLevels(base) {
  const name = geminiBaseName(base)
  if (/^gemini-(?:4-)?helium$/.test(name)) return ['minimal', ...extended]
  if (/^gemini-4-(?:carbon|argon)$/.test(name)) return normal
  if (/^gemini-4-(?:neon|hydrogen)$/.test(name)) return extended
  if (/^gemini-3\.[78]-flash(?:-preview)?$/.test(name)) return normal
  if (/^gemini-3\.1-pro(?:-preview)?$/.test(name) || name === 'gemini-pro-latest') return normal
  if (/^gemini-(?:3(?:\.[56])?-flash|3\.[15]-flash-lite)(?:-preview)?$/.test(name)) return withMinimal
  if (/^gemini-flash(?:-lite)?-latest$/.test(name)) return withMinimal
  if (name === 'gemini-3.1-flash-lite-image') return ['minimal', 'high']
  if (/^gemini-nano-banana-(?:3|2\.1)$/.test(name)) return ['minimal', 'medium', 'high']
  if (/^gemini-3-pro(?:-preview)?$/.test(name)) return ['low', 'high']
  if (name === 'gemini-robotics-er-2-preview') return withMinimal
  // The SDK maps these presets to native numeric thinkingBudget, not thinkingLevel.
  if (name === 'gemini-2.5-pro') return withMinimal
  if (/^gemini-2\.5-flash(?:-lite)?$/.test(name)) return ['disabled', ...withMinimal]
  return []
}

function knownLevels(protocol, base) {
  const openAi = protocol === 'chat' || protocol === 'responses'
  if (base.startsWith('gemini-')) return openAi || protocol === 'gemini' ? geminiLevels(base) : []
  if (protocol === 'gemini') return []
  if (base.startsWith('claude-')) return claudeLevels(base)
  if (base === 'minimax-m3' || /^mimo-v2\.6-(?:pro|flash)(?:-ultraspeed)?$/.test(base)) return switches
  if (/^minimax-(?:m3\.1-flash|m4)$/.test(base)) return full
  if (/^deepseek-(?:flash|v4(?:[.-]1)?-(?:pro|flash)(?:-\d{4,6})?)$/.test(base)) return ['disabled', ...lowHighMax]
  if (/^glm-5\.(?:3(?:-flash|-highspeed)?|4)$/.test(base)) return lowHighMax
  if (/^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/.test(base)) return lowHighMax
  if (!openAi) return []
  if (/^kimi-k2\.7-code(?:-highspeed)?$/.test(base)) return withMinimal
  if (/^glm-5\.2(?:-highspeed)?$/.test(base)) return ['disabled', 'high', 'max']
  if (base === 'step-5-preview' || base === 'grok-4.5') return normal
  if (/^grok-4\.[67]$/.test(base)) return extended
  if (base === 'grok-3-mini') return ['low', 'high']
  return openAiLevels(base)
}

/** Claude 4.5 on Messages uses a token budget, not adaptive thinking. */
export function usesManualClaudeBudget(model) {
  return model.protocol === 'messages' && /^claude-(?:opus|sonnet|haiku)-4[.-]5$/.test(normalizedModelId(model.publicId))
}

export function usesAdaptiveClaudeEffort(model) {
  if (model?.protocol !== 'messages' || !model.publicId || model.capabilities?.reasoning === false) return false
  if (model.capabilities?.adaptiveThinking === false || model.capabilities?.adaptive_thinking === false) return false
  if (model.capabilities?.adaptiveThinking === true || model.capabilities?.adaptive_thinking === true) return true
  return claudeLevels(normalizedModelId(model.publicId)).length > 0 && !usesManualClaudeBudget(model)
}

function effortId(hint) {
  const value = typeof hint === 'string' ? hint : hint?.id ?? hint?.effort ?? hint?.level ?? hint?.value
  if (typeof value !== 'string') return
  const id = value.trim().toLowerCase()
  if (id === 'none' || id === 'off') return 'disabled'
  if (id === 'on') return 'enabled'
  if (levels.includes(id)) return id
}

// Read explicit lists, not a scalar representing the server's default selection.
function * effortLists(row) {
  for (const source of [row, row.capabilities]) {
    if (!source || typeof source !== 'object') continue
    for (const hints of [
      source.reasoning_efforts, source.reasoningEfforts, source.supported_reasoning_efforts, source.supportedReasoningEfforts,
      source.reasoning_levels, source.reasoningLevels, source.reasoning_effort, source.thinking_levels, source.thinkingLevels,
      source.supported_thinking_levels, source.supportedThinkingLevels, source.supported_reasoning_levels,
      source.reasoning?.efforts, source.reasoning?.levels, source.reasoning?.supported_efforts, source.thinking?.levels,
      source.reasoning?.supported_levels, source.reasoning_effort?.supported_levels,
    ]) {
      if (hints === false) yield []
      if (Array.isArray(hints)) yield hints.map(effortId).filter(Boolean)
    }
    // DeepSeek lists enabled levels only. Its separate off switch isn't a level.
    const enabled = source.effort?.supported_levels
    if (Array.isArray(enabled)) {
      const ids = enabled.map(effortId).filter(Boolean)
      if (ids.length && normalizedModelId(row.id).startsWith('deepseek-')) ids.push('disabled')
      yield ids
    }
  }
}

// Intersect duplicate claims only on the chosen endpoint. A denial wins even
// when another row for this model supplies a list of supported levels.
export function readEffortHints(entries, capabilities, protocol) {
  let permitted
  for (const entry of protocolRows(entries, protocol)) {
    if (protocol === 'responses' && entry.capabilities?.persistent === true) capabilities.persistent ??= true
    for (const source of [entry, entry.capabilities]) {
      if (!source) continue
      if (source.reasoning === false || source.reasoning?.supported === false || source.supports_reasoning === false ||
          source.thinking === false || source.thinking?.supported === false || source.reasoning_effort?.supported === false) {
        capabilities.reasoning = false
        capabilities.persistent = false
        permitted = []
      }
      if (source.persistent === false) capabilities.persistent = false
      if (source.adaptive_thinking === false || source.adaptiveThinking === false) capabilities.adaptiveThinking = false
      else if (source.adaptive_thinking === true || source.adaptiveThinking === true) capabilities.adaptiveThinking ??= true
    }
    for (const ids of effortLists(entry)) permitted = (permitted ?? levels).filter(id => ids.includes(id))
  }
  if (permitted !== undefined) capabilities.reasoningLevels = permitted
}

// Review is a fixed-policy route, even when a group advertises generic levels.
export function fixedReasoning(model) {
  return model?.capabilities?.reasoning === false || normalizedModelId(model?.publicId ?? '') === 'codex-auto-review'
}

export function modelEfforts(model) {
  const { protocol, publicId, adapter = {}, capabilities = {} } = model
  if (!Object.hasOwn(protocols, protocol) || !publicId || fixedReasoning(model)) return false
  if (usesManualClaudeBudget(model) && adapter.maxOutputTokens <= 1024) return false
  const known = knownLevels(protocol, normalizedModelId(publicId))
  const advertised = Array.isArray(capabilities.reasoningLevels) ? capabilities.reasoningLevels.map(effortId) : undefined
  const manual = adapter.reasoningEfforts
  const allowed = levels.filter(id => {
    if (protocol === 'gemini' && id === 'max') return false
    if (protocol === 'messages' && id === 'minimal') return false
    if (known.length && !known.includes(id)) return false
    if (advertised && !advertised.includes(id)) return false
    if (manual) return Boolean(manual[id === 'disabled' ? 'off' : id])
    return advertised !== undefined || known.length > 0
  })
  if (!allowed.length) return false
  return Object.fromEntries(allowed.map(id => [id, manual?.[id === 'disabled' ? 'off' : id] ?? id]))
}

// Pi's fixed enum has no "enabled", and declaring "off" would make it the
// implicit default. Keep these two user choices separate from the SDK levels.
export function sdkEfforts(model) {
  const numeric = Object.entries(modelEfforts(model) || {}).filter(([id]) => !switches.includes(id))
  return numeric.length ? Object.fromEntries(numeric) : false
}

export function withThinkingSwitches(info, model) {
  if (!model) return info
  const choices = modelEfforts(model)
  const toggles = switches.filter(id => choices && Object.hasOwn(choices, id))
  if (!toggles.length) return info
  const added = toggles.map(id => ({ id, name: id === 'enabled' ? 'On' : 'Off' }))
  return { ...info, reasoning: { efforts: [...added, ...(info.reasoning?.efforts ?? [])] } }
}

// Only bridge controls the SDK cannot encode faithfully. A prepared call must
// use the same declaration it exposed, even after the directory is refreshed.
export function requestControl(model, effort) {
  if (!model) return
  const choices = modelEfforts(model)
  if (effort == null) return choices ? 'implicit' : undefined
  if (!choices || !Object.hasOwn(choices, effort)) throw new Error('当前模型不支持所选思考强度，请重新选择')
  if (switches.includes(effort)) return effort
  const base = normalizedModelId(model.publicId)
  if (model.protocol === 'gemini' && !base.startsWith('gemini-2.5-')) return choices[effort].toLowerCase()
  if (usesManualClaudeBudget(model) || (model.protocol === 'messages' && /^(?:minimax-|deepseek-|kimi-|glm-)/.test(base))) return effort
}
