/** Validation and atomic application of immutable official data, independent of DSH user settings. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { catalogModelId, geminiModelId } from './inference-route.mjs'
import { maximumTokens } from './token-limits.mjs'

const geminiThinkingLevels = new Set(['minimal', 'low', 'medium', 'high', 'xhigh'])
const limitSource = z.enum(['catalog', 'profile', 'context', 'fallback'])

const identifier = z.string().min(1).max(191).regex(catalogModelId)
const version = z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/)
const common = { hidden: z.boolean().optional(), publicId: identifier, name: z.string().min(1).max(120) }
const text = z.object({ ...common, kind: z.literal('text'), protocol: z.enum(['chat', 'responses', 'messages', 'gemini']),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  adapter: z.object({ contextWindow: z.number().int().min(2).max(maximumTokens), maxOutputTokens: z.number().int().positive().max(maximumTokens),
    maxInputTokens: z.number().int().positive().max(maximumTokens).optional(),
    limitSources: z.object({ contextWindow: limitSource, maxInputTokens: limitSource, maxOutputTokens: limitSource }).strict().optional(),
    reasoningEfforts: z.partialRecord(z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']), z.string().max(40).regex(/^[A-Za-z0-9_-]*$/)).optional(),
    thinkingFormat: z.enum(['openai', 'deepseek', 'qwen', 'glm', 'kimi']).optional(),
    maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  }).strict().refine(value => value.maxOutputTokens <= value.contextWindow),
}).strict()
const image = z.object({ ...common, kind: z.literal('image'), adapter: z.object({ imageEdit: z.boolean(),
  sizes: z.array(z.string().min(1).max(40).regex(/^[A-Za-z0-9_:+.-]+$/)).min(1).max(30),
  qualities: z.array(z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/)).min(1).max(20),
}).strict() }).strict()
export const contentSchema = z.object({ schemaVersion: z.literal(1), minimumClientVersion: version,
  defaults: z.object({ text: identifier, image: identifier.optional() }).strict(), models: z.array(z.discriminatedUnion('kind', [text, image])).min(1).max(2000),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.models.map(model => model.publicId)).size !== value.models.length) ctx.addIssue({ code: 'custom', message: '模型 ID 重复' })
  const gemini = value.models.filter(model => model.kind === 'text' && model.protocol === 'gemini')
  if (gemini.length && version.safeParse(value.minimumClientVersion).success && !versionAtLeast(value.minimumClientVersion, '0.2.3'))
    ctx.addIssue({ code: 'custom', message: 'Gemini 原生协议最低需要客户端 0.2.3' })
  for (const model of gemini) {
    if (!geminiModelId.test(model.publicId)) ctx.addIssue({ code: 'custom', message: 'Gemini 原生协议需要单段模型 ID' })
    if (Object.entries(model.adapter.reasoningEfforts ?? {}).some(([effort, mapped]) => effort !== 'off' && !geminiThinkingLevels.has(mapped.toLowerCase())))
      ctx.addIssue({ code: 'custom', message: 'Gemini 原生推理档位无效' })
  }
  for (const kind of ['text', 'image']) {
    const models = value.models.filter(model => model.kind === kind)
    if (kind === 'image' && !models.length && !value.defaults.image) continue
    if (!models.some(model => model.publicId === value.defaults[kind]))
      ctx.addIssue({ code: 'custom', message: '默认模型不在站点列表中' })
  }
})
function versionAtLeast(actual, required) {
  const a = version.parse(actual).split('.').map(Number), b = version.parse(required).split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b, 'en')).map(([key, v]) => JSON.stringify(key) + ':' + canonical(v)).join(',') + '}'
  return JSON.stringify(value)
}
/** Match the server's canonical SHA-256 without interpreting any downloaded code. */
export function checksum(content) { return createHash('sha256').update(canonical(content)).digest('hex') }
/** Check integrity, declared schema, defaults and the installed client's release version. */
export function validateRelease(candidate, installedVersion) {
  const release = z.object({ version: z.number().int().positive(), schemaVersion: z.literal(1), minimumClientVersion: version,
    checksum: z.string().regex(/^[a-f0-9]{64}$/), content: contentSchema, note: z.string(),
    draftRevision: z.number().nullable().optional(), createdBy: z.string().optional(), createdAt: z.string().optional(),
  }).strict().parse(candidate)
  if (release.schemaVersion !== release.content.schemaVersion || release.minimumClientVersion !== release.content.minimumClientVersion || checksum(release.content) !== release.checksum)
    throw new Error('官方配置校验失败，保留当前可用版本')
  if (!versionAtLeast(installedVersion, release.minimumClientVersion)) throw new Error('此配置需要升级客户端')
  return release
}
/** Atomic writes preserve the previous official version after download or validation failures. */
export class OfficialConfigStore {
  constructor(filename, installedVersion) { this.filename = filename; this.installedVersion = installedVersion; this.current = null }
  async load() {
    try { this.current = validateRelease(JSON.parse(await readFile(this.filename, 'utf8')), this.installedVersion) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    return this.current
  }
  async apply(candidate) {
    const release = validateRelease(candidate, this.installedVersion)
    if (this.current && release.version < this.current.version) throw new Error('拒绝降低官方配置版本')
    if (this.current && release.version === this.current.version) {
      if (release.checksum !== this.current.checksum) throw new Error('同版本配置内容不一致')
      return this.current
    }
    await mkdir(dirname(this.filename), { recursive: true })
    await writeFile(this.filename + '.new', JSON.stringify(release), { mode: 0o600 })
    await rename(this.filename + '.new', this.filename)
    this.current = release
    return release
  }
}
