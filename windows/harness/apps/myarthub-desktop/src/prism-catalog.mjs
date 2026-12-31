import { readEffortHints } from './model-efforts.mjs'
import { checksum, contentSchema } from './config.mjs'
import { catalogModelId, geminiModelId } from './inference-route.mjs'
import { productIdentity } from './product-identity.mjs'
import { siteOrigin } from './prism-site.mjs'
import { canReadVideo } from './video-input.mjs'

const astra = 'gpt-6.3-astra'
const minimumClientVersion = productIdentity.apiCompatibilityVersion
export class EmptyCatalogError extends Error {
  constructor() { super('站点返回的模型目录为空，请检查当前密钥的分组和模型权限。') }
}

function protocolFor(id, types) {
  if (types.has('gemini') && /^gemini-/i.test(id) && geminiModelId.test(id)) return 'gemini'
  const base = id.split('@', 1)[0]
  if (base === astra || base === astra + '-sale' || types.has('openai-response')) return 'responses'
  if (types.has('anthropic') || types.has('claude')) return 'messages'
  if (types.has('gemini') && geminiModelId.test(id)) return 'gemini'
  if (types.has('image-generation') || types.has('openai-video')) return
  if (types.size === 0 || types.has('openai')) return 'chat'
}

// The r4 Key catalog often omits capabilities. Only use known model/transport
// pairs in that case. DSH still decides which individual tools the user granted.
const toolDefaults = {
  responses: new Set([astra, astra + '-sale', 'gpt-4.1', 'gpt-4o', 'gpt-5']),
  chat: new Set(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'deepseek-chat']),
  gemini: new Set(['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-pro-preview', 'gemini-3-flash-preview']),
  messages: new Set(['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-sonnet-4-6', 'claude-opus-4-6']),
}

function modelFlags(rows, protocol, publicId) {
  const flags = {}
  for (const row of rows) {
    const caps = row.capabilities
    if (caps == null) continue
    for (const key of ['vision', 'tools', 'audio', 'video']) {
      const names = key === 'tools' ? ['tools', 'function_calling'] : [key]
      if (Array.isArray(caps)) {
        if (flags[key] !== false) flags[key] = names.some(name => caps.includes(name))
        continue
      }
      // A denial on any row takes priority over a duplicate model entry.
      for (const name of names) if (Object.hasOwn(caps, name) && flags[key] !== false) {
        flags[key] = caps[name] === true
      }
    }
  }
  flags.vision ??= false
  if (flags.tools === undefined && rows.every(row => row.capabilities == null) && toolDefaults[protocol]?.has(publicId.split('@', 1)[0])) {
    flags.tools = true
  }
  return flags
}

// The gateway exposes endpoint types per full model ID, not per provider group.
export function siteCatalog(payload) {
  if (!Array.isArray(payload?.data) || payload.success === false || payload.error != null) throw new Error('站点未返回有效的模型列表，请稍后重试。')
  if (!payload.data.length) throw new EmptyCatalogError()
  const rows = new Map()
  for (const row of payload.data) {
    const id = row?.id
    if (typeof id !== 'string' || !catalogModelId.test(id)) continue
    if (row.supported_endpoint_types != null && !Array.isArray(row.supported_endpoint_types)) continue
    if (!rows.has(id)) rows.set(id, { types: new Set(), entries: [] })
    rows.get(id).entries.push(row)
    if (Array.isArray(row.supported_endpoint_types)) {
      for (const type of row.supported_endpoint_types) rows.get(id).types.add(type)
    }
  }
  const models = []
  for (const [publicId, { types, entries }] of rows) {
    const [row] = entries
    const protocol = protocolFor(publicId, types)
    if (!protocol) continue
    const limit = row.context_window ?? row.context_length
    const contextWindow = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 10000000) : 128000
    const output = row.max_output_tokens
    const maxOutputTokens = Math.min(contextWindow, Number.isSafeInteger(output) && output > 0 ? Math.min(output, 1000000) : 8192)
    const capabilities = modelFlags(entries, protocol, publicId)
    readEffortHints(entries, capabilities, protocol)
    if (canReadVideo({publicId, protocol, capabilities})) capabilities.video = true
    models.push({ kind: 'text', publicId, name: publicId.slice(0,120), protocol,
      adapter: { contextWindow, maxOutputTokens }, capabilities })
  }
  if (!rows.size) throw new Error('站点返回了模型，但无法识别目录格式，请更新客户端或联系站点。')
  if (!models.length) throw new Error('当前目录没有支持的对话模型，请确认所选线路支持对话。')
  const text = models.find(m => m.publicId === astra)?.publicId ??
    models.find(m => m.publicId === astra + '@sale')?.publicId ?? models[0].publicId
  return contentSchema.parse({ schemaVersion: 1, minimumClientVersion, defaults: { text }, models })
}

const catalogNote = 'Prism Dock /v1/models v4'

// Read once on upgrade: v1 omitted capabilities, v2 omitted route suffixes, and v3 did not scope reasoning hints to the selected protocol.
export function needsCatalogUpgrade(release) {
  return release?.note === 'Prism Dock /v1/models' || release?.note === 'Prism Dock /v1/models v2' || release?.note === 'Prism Dock /v1/models v3'
}

export function catalogRelease(content, previous) {
  const hash = checksum(content)
  if (previous?.checksum === hash && !needsCatalogUpgrade(previous)) return previous
  return { schemaVersion: 1, minimumClientVersion, content, version: (previous?.version ?? 0) + 1,
    checksum: hash, note: catalogNote }
}

export async function fetchCatalog(account, fetch, signal, timeoutMs = 30_000, onPayload) {
  const origin = siteOrigin(account.origin)
  const response = await fetch(`${origin}/v1/models`, {
    method: 'GET', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    headers: { authorization: `Bearer ${account.credential}`, accept: 'application/json' },
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.siteAuthorizationMessage) throw new Error(response.siteAuthorizationMessage)
    if (response.status === 401) throw new Error('站点未接受当前授权，请检查站点和密钥')
    if (response.status === 403) throw new Error('当前账号没有模型列表访问权限，请检查账号权限')
    throw new Error(`无法读取站点模型（HTTP ${response.status}）`)
  }
  const payload = await response.json().catch(() => null)
  const config = siteCatalog(payload)
  onPayload?.(payload)
  return config
}

// Retry only the model list, never the browser exchange (which issues a new key).
export async function fetchLoginCatalog(account, fetch, signal, retryEmpty, onPayload) {
  for (;;) {
    signal.throwIfAborted()
    try { return await fetchCatalog(account, fetch, signal, 30_000, onPayload) }
    catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof EmptyCatalogError) || !account.userId || !await retryEmpty()) throw error
    }
  }
}


