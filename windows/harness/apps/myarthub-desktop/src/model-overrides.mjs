import { readFile, writeFile, rename } from 'node:fs/promises'
import { contentSchema, checksum } from './config.mjs'
import { isClaudeModel } from './model-efforts.mjs'

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)
const equal = (a,b) => Object.is(a,b) || (a !== undefined && b !== undefined && checksum(a) === checksum(b))

// Three-way merge. A missing key is an explicit deletion. Arrays other than models are atomic.
function merge(old, local, next) {
  if (equal(old,local)) return next
  if (!object(old) || !object(local) || !object(next)) return local
  const entries = []
  for (const key of new Set([...Object.keys(next), ...Object.keys(local)])) {
    const get = o => Object.hasOwn(o,key) ? o[key] : undefined
    const value = merge(get(old),get(local),get(next))
    if (value !== undefined) entries.push([key,value])
  }
  return Object.fromEntries(entries)
}
// Reconcile the public Gemini label before merging user edits. Do not guess
// when both spellings exist, or change a fixed-group catalog or a custom ID.
function matchUltraNames(base, local, next) {
  const current = new Set(next.models.filter(m => m.kind === 'text').map(m => m.publicId))
  const previous = new Set([...base.models, ...local.models].map(m => m.publicId))
  const renamed = new Map()
  for (const { publicId: id, kind } of base.models) {
    if (kind !== 'text' || !id.startsWith('gemini-') || id.includes('@') || current.has(id)) continue
    const label = id + '@ultra'
    if (current.has(label) && !previous.has(label)) renamed.set(id, label)
  }
  if (!renamed.size) return [base, local]
  return [base, local].map(content => ({
    ...content,
    defaults: { ...content.defaults, text: renamed.get(content.defaults.text) ?? content.defaults.text },
    models: content.models.map(model => {
      const publicId = renamed.get(model.publicId)
      if (!publicId) return model
      return { ...model, publicId, name: model.name === model.publicId ? publicId : model.name }
    }),
  }))
}
export function rebase(previous, edited, next) {
  const [base, local] = matchUltraNames(previous, edited, next)
  const index = c => new Map(c.models.map(m => [m.publicId,m]))
  const a=index(base), b=index(local), c=index(next)
  const changedOrder = [...b.keys()].join('\n') !== [...a.keys()].filter(id => b.has(id)).join('\n')
  const ids = new Set(changedOrder ? [...b.keys(),...c.keys()] : [...c.keys(),...b.keys()])
  const models = []
  for (const id of ids) {
    if (a.has(id) && !b.has(id)) continue
    const model = !a.has(id) && b.has(id) ? b.get(id) : merge(a.get(id),b.get(id),c.get(id))
    if (model) models.push(model)
  }
  return { ...next, minimumClientVersion:local.minimumClientVersion, models, defaults: merge(base.defaults,local.defaults,next.defaults) }
}
export function parsedConfig(value) {
  const content=contentSchema.parse(value)
  const active={...content,models:content.models.filter(model=>!model.hidden)}
  if (Object.values(active.defaults).some(id=>!active.models.some(m=>m.publicId===id)))
    throw new Error('请先更换默认模型，再隐藏该模型')
  return { content, active }
}
export class ModelOverrides {
  constructor(path, verify) {this.path=path; this.verify=verify}
  async load() {
    try {
      const {base,local} = JSON.parse(await readFile(this.path,'utf8'))
      this.saved = local ? {base:contentSchema.parse(base),local:parsedConfig(local).content} : null
    } catch(e) { if(e.code!=='ENOENT') throw e }
  }
  resolve(base) {
    const value=this.saved ? rebase(this.saved.base,this.saved.local,base) : base
    try { return this.check(value, base) }
    catch(e) {
      if(!this.saved) throw e
      return {...this.check(this.saved.local, base),conflict:true}
    }
  }
  check(value, base) {
    const result = parsedConfig(base ? siteRoutes(value, base, this.saved?.base) : value)
    this.verify(result.active)
    return result
  }
  async save(base, value) {
    const result=this.check(value ?? base, base)
    const saved=value===null ? null : {base,local:result.content}
    await writeFile(this.path+'.new',JSON.stringify(saved??{}),{mode:0o600})
    await rename(this.path+'.new',this.path)
    this.saved=saved
    return result
  }
}

// A renamed entry can survive a three-way merge even after the site withdraws
// the route. Keep the saved edits intact for a later refresh, but don't offer it.
function siteRoutes(value, base, previous) {
  const claudeIds = content => new Set(content.models
    .filter(m => m.kind === 'text' && isClaudeModel(m.publicId)).map(m => m.publicId))
  const site = claudeIds(base)
  const withdrawn = previous && claudeIds(previous).difference(site)
  if (!site.size && !withdrawn?.size) return value
  const defaults = withdrawn?.has(value.defaults.text) ? { ...value.defaults, text: base.defaults.text } : value.defaults
  // Only exact site IDs are upgraded, including before the first cache refresh.
  const models = value.models
    .filter(m => m.kind !== 'text' || !withdrawn?.has(m.publicId))
    .map(m => m.kind === 'text' && site.has(m.publicId) ? { ...m, protocol: 'messages' } : m)
  return { ...value, defaults, models }
}
