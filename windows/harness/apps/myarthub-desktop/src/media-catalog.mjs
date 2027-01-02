import { catalogModelId, geminiModelId } from './inference-route.mjs'
import { endpointProtocols, geminiBaseName, normalizedModelId, protocolRows } from './model-efforts.mjs'

// A route label describes billing, never a different file type. These profiles
// apply only when the site does not declare the corresponding input.
const visual = [
  /^gpt-(?:4o(?:-mini)?|4\.1(?:-mini|-nano)?|4-turbo|4-vision-preview|4\.5-preview)$/,
  /^gpt-5(?:\.[1-5])?(?:-mini|-nano|-pro|-chat-latest|-codex(?:-mini|-max)?)?$/,
  /^gpt-(?:5\.6-(?:sol|luna|terra|cyber)|6(?:\.[12])?-(?:sol|luna|terra|astra|cyber)(?:-healthcare)?)$/,
  /^(?:o1|o1-pro|o3|o3-pro|o4-mini)$/,
  /^claude-(?:3(?:-[57])?-(?:haiku|sonnet|opus)|(?:haiku|sonnet|opus)-(?:3-[57]|4(?:-[5-8])?|5(?:-[56])?)(?:-kiro-enterprise)?|(?:fable|mythos)-(?:preview|5(?:-[12])?))$/,
  /^(?:grok-4(?:\.[5-7])?|grok-2-vision|step-5-preview|qwen3\.8-(?:flash|max))$/,
  /^deepseek-v4[.-]1-flash(?:-\d{4,6})?$/,
]
const motion = [
  /^minimax-(?:m3|m3\.1-flash|m4)$/,
  /^glm-5\.(?:3(?:-flash|-highspeed)?|4)$/,
  /^kimi-(?:k2\.5|k3(?:\.1-pro(?:-highspeed)?)?)$/,
  /^qwen(?:2\.5|3)-vl-(?:plus|max|flash)$/,
]
const geminiChat = /^gemini-(?:(?:1\.5|2(?:\.0|\.5)?|3(?:\.[15678])?)-(?:pro|flash|flash-lite)(?:-preview|-latest|-\d{3})?|4-(?:hydrogen|helium|neon|carbon|argon)|helium|(?:pro|flash|flash-lite)-latest)$/
const av = { vision:true, audio:true, video:true }

export function isAstra(id) {
  return /^gpt-6\.3-astra(?:-sale)?$/.test(normalizedModelId(id))
}

export const astraVideoModel = 'gpt-6.3-astra'

/** Keep GPT aliases on client video reads even if a saved route advertises inline video. */
export function isGptVideoModel(id) {
  return typeof id === 'string' && /(?:^|[/:])(?:gpt|astra)(?:[-._/:0-9]|$)/.test(normalizedModelId(id.trim()))
}

/** Only native Gemini has a desktop Files transport. */
export function hostedGeminiModel(id) {
  if (typeof id !== 'string' || !geminiModelId.test(id)) return false
  const base = id.split('@', 1)[0]
  return /^gemini-[0-9][a-z0-9.-]{0,94}$/.test(base) && !/-(image|embedding|tts|audio|robotics)(-|$)/.test(base)
}

/** Reject conflicting model and protocol selections before any video is encoded. */
export function videoProtocolAllowed(protocol, id) {
  if (typeof id !== 'string' || !catalogModelId.test(id)) return false
  if (isGptVideoModel(id)) return protocol === 'responses'
  if (protocol === 'gemini') return geminiModelId.test(id) && /^gemini-/i.test(id)
  return protocol === 'chat' || protocol === 'responses'
}

export function knownInputs(id) {
  const base = normalizedModelId(id)
  if (isAstra(id) || geminiChat.test(geminiBaseName(base)) || /^mimo-v2\.6-(?:pro|flash)(?:-ultraspeed)?$/.test(base)) return av
  if (/^gpt-(?:(?:4o|4o-mini)-audio-preview|audio(?:-mini)?)$/.test(base)) return { audio:true }
  if (motion.some(pattern => pattern.test(base))) return { vision:true, video:true }
  const name = base.startsWith('claude-') ? base.replaceAll('.', '-') : base
  return visual.some(pattern => pattern.test(name)) ? { vision:true } : {}
}

const names = {
  vision:['vision','image','images','image_input','input_image','supports_image_input','supports_vision','supports_images','supports_image'],
  audio:['audio','audio_input','input_audio','supports_audio_input','supports_audio'],
  video:['video','video_input','input_video','supports_video_input','supports_video'],
}
const field = value => value.replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase().replaceAll('-','_')
const flag = new Map(Object.entries(names).flatMap(([key,aliases]) => aliases.map(name=>[name,key])))

/** Combine exact endpoint declarations. Never promote output modalities, deployment names or string booleans. */
export function mediaInputs(rows, protocol, id) {
  const declared = {}
  function mark(key, value) {
    if (typeof value === 'boolean' && declared[key] !== false) declared[key] = value
  }
  function inputFlag(value, listed = false) {
    if (!value || typeof value !== 'object') return value
    if ('input' in value) {
      value = value.input
      if (!value || typeof value !== 'object') return value
    } else if ('output' in value) return
    if (value.supported === false || value.enabled === false) return false
    return value.supported ?? value.enabled ?? (listed ? true : undefined)
  }
  function list(items, complete) {
    const found = new Set()
    for (const item of items) {
      const name = typeof item === 'string' ? item : item?.type ?? item?.id
      const key = typeof name === 'string' && flag.get(field(name))
      if (!key) continue
      found.add(key)
      mark(key, typeof item === 'string' ? true : inputFlag(item, true))
    }
    if (complete || !items.length) for (const key of Object.keys(names)) if (!found.has(key)) mark(key,false)
  }
  function read(source, nested = false) {
    if (!source || typeof source !== 'object') return
    if (Array.isArray(source)) return list(source,false)
    for (const [raw,value] of Object.entries(source)) {
      const name = field(raw)
      const key = flag.get(name)
      if (!key || (!nested && ['audio','video','image','images'].includes(name) &&
        typeof value !== 'boolean' && value?.input === undefined)) continue
      mark(key, inputFlag(value))
    }
    for (const input of [source.input_modalities, source.inputModalities, source.supported_input_modalities,
      source.modalities?.input, source.architecture?.input_modalities, source.input]) {
      if (Array.isArray(input)) list(input,true)
      else if (input && typeof input === 'object') {
        for (const [name,value] of Object.entries(input)) {
          const key = flag.get(field(name))
          if (key) mark(key,inputFlag(value))
        }
      }
    }
  }
  for (const row of protocolRows(rows, protocol)) {
    read(row)
    read(row.capabilities,true)
    for (const [endpoint, details] of Object.entries(row.endpoint_capabilities ?? {})) {
      if (endpoint === protocol || endpointProtocols(new Set([endpoint])).has(protocol)) read(details,true)
    }
  }
  const flags = {vision:false, ...knownInputs(id), ...declared}
  if (flags.video && !videoProtocolAllowed(protocol,id)) flags.video = false
  return flags
}

export function canReadAudio(model) {
  if (!model || !['chat','gemini','responses'].includes(model.protocol)) return false
  if (model.capabilities?.audio !== undefined) return model.capabilities.audio === true
  return knownInputs(model.publicId ?? '').audio === true
}

export function canReadVideo(model) {
  if (!model || !videoProtocolAllowed(model.protocol, model.publicId)) return false
  if (model.capabilities?.video !== undefined) return model.capabilities.video === true
  return knownInputs(model.publicId ?? '').video === true
}
