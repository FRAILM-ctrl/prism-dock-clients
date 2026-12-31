/** Account-local token settings. Never edit the checked catalog or a user's JSON overrides. */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { checksum } from './config.mjs'
import { effectiveLimits, maximumTokens, tokenFields, validateLimits } from './token-limits.mjs'

const keyOf = model => 'myarthub-' + model.protocol + ':' + model.publicId
// All route keys start with myarthub-. An account default lives in the same
// atomic file so a command cannot clear one route without saving the default.
const defaultKey = 'defaultContext'

function capacities(model, upstream) {
  const local = model.adapter
  const official = upstream?.adapter
  const source = {}
  const caps = { source }
  for (const field of tokenFields) {
    const own = local[field] ?? local.contextWindow
    const base = official?.[field] ?? official?.contextWindow
    caps[field] = Math.min(own, base ?? own)
    source[field] = base != null && base <= own
      ? official.limitSources?.[field] ?? (official[field] == null ? 'context' : 'fallback')
      : local[field] == null ? 'context' : 'profile'
  }
  return caps
}

/**
 * Apply one preference to its route. The SDK must receive budgets, not the
 * advertised theoretical maxima. Full capacities stay in the model editor.
 * @param model Plain or catalog-backed model descriptor.
 * @param caps Bounds after applying any lower manual limits.
 * @param preferred Account settings for this route.
 * @returns A detached model descriptor for the Host.
 */
export function budgetModel(model, caps = capacities(model), preferred = {}) {
  const { limitSources, ...adapter } = model.adapter
  return { ...model, adapter: { ...adapter, ...effectiveLimits(caps, preferred) } }
}

/** Operations are serialized with directory and model-editor updates by the desktop service. */
export class TokenPreferences {
  constructor(file) {
    this.file = file
    this.values = new Map()
  }

  /** Read an existing account file. Never replace damaged settings implicitly. */
  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'))
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('模型限制文件格式不正确')
      const bounds = { contextWindow: maximumTokens, maxInputTokens: maximumTokens, maxOutputTokens: maximumTokens }
      const values = new Map(Object.entries(data).map(([key, value]) => [key, validateLimits(bounds, value)]))
      const saved = values.get(defaultKey)
      if (saved && (!saved.contextWindow || Object.keys(saved).length !== 1)) throw new Error('默认上下文长度格式不正确')
      this.values = values
    } catch (error) {
      if (error.code === 'ENOENT') return
      this.damaged = true
      throw error
    }
  }

  /** Show only the status for this exact route in the menu, not the account's settings. */
  has(model) {
    return this.values.has(keyOf(model)) || this.values.has(defaultKey)
  }

  caps(model, upstream) {
    const caps = capacities(model, upstream)
    const saved = this.values.get(defaultKey)
    if (saved) caps.defaultContextWindow = saved.contextWindow
    return caps
  }

  /** Project visible models without modifying the saved preference on a smaller route. */
  project(active, official) {
    const routes = new Map(official.models.filter(m => m.kind === 'text').map(m => [keyOf(m), m]))
    return { ...active, models: active.models.map(model => {
      if (model.kind !== 'text') return model
      const key = keyOf(model)
      return budgetModel(model, this.caps(model, routes.get(key)), this.values.get(key))
    }) }
  }

  /** A revision covers the exact route and current preference, including refreshes and other windows. */
  read(active, official, target) {
    const match = m => m.kind === 'text' && m.publicId === target?.model && 'myarthub-' + m.protocol === target.provider
    const model = active.models.find(match)
    if (!model) throw new Error('当前线路已变更，请重新选择模型')
    const key = keyOf(model)
    const caps = this.caps(model, official.models.find(match))
    const preferred = { ...this.values.get(key) }
    return { caps, preferred, version: checksum({ key, caps, preferred }) }
  }

  /** A command sets the account default, while the dialog only changes one route. */
  async save(active, official, target, version, mode = 'route') {
    if (this.damaged) throw new Error('模型限制文件损坏，原文件已保留')
    const current = this.read(active, official, target)
    if (current.version !== version) throw new Error('模型限制已更新，请重新打开设置')
    const changes = new Map(this.values)
    const key = target.provider + ':' + target.model
    let value
    if (mode === 'context-default') {
      const next = target.contextWindow
      if (next === null) {
        changes.delete(defaultKey)
      } else {
        changes.set(defaultKey, validateLimits(current.caps, { contextWindow: next }))
      }
      // A command also replaces the current route's explicit window. Retain
      // its independent input/output settings and every other route's settings.
      value = { ...current.preferred }
      delete value.contextWindow
    } else {
      value = validateLimits(current.caps, target.preferred)
    }
    if (Object.keys(value).length) changes.set(key, value)
    else changes.delete(key)
    await writeFile(this.file + '.new', JSON.stringify(Object.fromEntries(changes)), { mode: 0o600 })
    await rename(this.file + '.new', this.file)
    this.values = changes
  }
}
