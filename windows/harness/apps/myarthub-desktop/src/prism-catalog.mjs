import { endpointProtocols, isClaudeModel, protocolRows, readEffortHints } from './model-efforts.mjs'
import { catalogLimits } from './token-catalog.mjs'
import { checksum, contentSchema } from './config.mjs'
import { catalogModelId, geminiModelId } from './inference-route.mjs'
import { productIdentity } from './product-identity.mjs'
import { siteOrigin } from './prism-site.mjs'
import { isAstra, mediaInputs } from './media-catalog.mjs'

const astra = 'gpt-6.3-astra'
const minimumClientVersion = productIdentity.apiCompatibilityVersion
export class EmptyCatalogError extends Error {
  constructor() { super('站点返回的模型目录为空，请检查当前密钥的分组和模型权限。') }
}

function protocolFor(id, types, entries) {
  const offered = endpointProtocols(types)
  // Sparse site listings lack endpoint metadata. An explicit list is authoritative.
  if (isClaudeModel(id)) return !types.size || offered.has('messages') ? 'messages' : undefined
  if (offered.has('gemini') && /^gemini-/i.test(id) && geminiModelId.test(id)) return 'gemini'
  if (isAstra(id) || offered.has('responses')) return 'responses'
  if (offered.has('messages') && offered.has('chat')) {
    const {audio, video} = mediaInputs(entries, 'chat', id)
    if (audio || video) return 'chat'
  }
  if (offered.has('messages')) return 'messages'
  if (offered.has('gemini') && geminiModelId.test(id)) return 'gemini'
  if (types.has('image-generation') || types.has('openai-video')) return
  if (types.size === 0 || offered.has('chat')) return 'chat'
}

// The r4 Key catalog often omits capabilities. Only use known model/transport
// pairs in that case. DSH still decides which individual tools the user granted.
const toolDefaults = {
  responses: new Set([astra, astra + '-sale', 'gpt-4.1', 'gpt-4o', 'gpt-5']),
  chat: new Set(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'deepseek-chat']),
  gemini: new Set(['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-pro-preview', 'gemini-3-flash-preview',
    'gemini-helium', 'gemini-4-helium', 'gemini-helium-black', 'gemini-helium-black-count']),
  messages: new Set(['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-sonnet-4-6', 'claude-opus-4-6']),
}

function modelFlags(rows, protocol, publicId) {
  const flags = mediaInputs(rows, protocol, publicId)
  for (const {capabilities:caps} of rows) {
    if (caps == null || flags.tools === false) continue
    if (Array.isArray(caps)) flags.tools = caps.includes('tools') || caps.includes('function_calling')
    else for (const name of ['tools','function_calling']) {
      if (Object.hasOwn(caps,name) && flags.tools !== false) flags.tools = caps[name] === true
    }
  }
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
    const protocol = protocolFor(publicId, types, entries)
    if (!protocol) continue
    const adapter = catalogLimits(entries, protocol, publicId)
    const capabilityRows = isClaudeModel(publicId) ? protocolRows(entries, protocol) : entries
    const capabilities = modelFlags(capabilityRows, protocol, publicId)
    readEffortHints(entries, capabilities, protocol)
    models.push({ kind: 'text', publicId, name: publicId.slice(0,120), protocol,
      adapter, capabilities })
  }
  if (!rows.size) throw new Error('站点返回了模型，但无法识别目录格式，请更新客户端或联系站点。')
  if (!models.length && [...rows.keys()].some(isClaudeModel)) throw new Error('当前线路未开放 Claude 的 Anthropic Messages 协议，请更换线路。')
  if (!models.length) throw new Error('当前目录没有支持的对话模型，请确认所选线路支持对话。')
  const text = models.find(m => m.publicId === astra)?.publicId ??
    models.find(m => m.publicId === astra + '@sale')?.publicId ?? models[0].publicId
  return contentSchema.parse({ schemaVersion: 1, minimumClientVersion, defaults: { text }, models })
}

const catalogNote = 'Prism Dock /v1/models v8'

// v6 stored missing image declarations as denials. Re-read the site once;
// a stale false cannot be distinguished from an explicit denial offline.
export function needsCatalogUpgrade(release) {
  // v7 may have cached OpenAI-specific limits and effort hints for Claude.
  if (release?.note === 'Prism Dock /v1/models v7') {
    return release.content?.models?.some(m => m.kind === 'text' && m.protocol !== 'messages' && isClaudeModel(m.publicId)) ?? false
  }
  return /^Prism Dock \/v1\/models(?: v[2-6])?$/.test(release?.note ?? '')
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
