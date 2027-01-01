import { requestControl, sdkEfforts, usesAdaptiveClaudeEffort, withThinkingSwitches } from './model-efforts.mjs'
import { persistentChoice, persistentHeader, persistentTimeoutMs, supportsPersistent } from './persistent.mjs'
import { installUltraGuard } from './ultra-guard.mjs'
import { createUltraDispatch, ultraChoice } from './ultra.mjs'
import {withAttachments} from './media-attachments.mjs'
import { budgetModel } from './token-preferences.mjs'
/** Prism Dock model and image-tool extension over the pinned, unchanged DSH capability interfaces. */
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
import { credentialStoreFrom, authContextFrom } from '@deepseek-ai/dsh-llm-pi-ai/src/auth.ts'
import { isAgentLoopRequest, LlmAdapter, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { initialization, nativeRequest, onConfig } from './bridge.mjs'
import { desktopFailure } from './inference-route.mjs'
import { isBillingSession } from './billing-session.mjs'
import { resolveImageBatchSources, readSelectedImage } from './image-source.mjs'
import { normalizeImageBatch } from './image-batch-input.mjs'
import { withImageExecution, awaitImageWork } from './image-execution.mjs'
export const name = 'myarthub-client'
export const inject = ['llm', 'tools', 'sessions']

function modelRequest(options, textOnly) {
  if (!textOnly) return options
  const { tools, toolHistory, ...textRequest } = options
  return textRequest
}

function modelChoices(info, selected) {
  const choices = withThinkingSwitches(info, selected)
  return persistentChoice(ultraChoice(choices, selected), selected)
}

// Each SDK variant owns one immutable directory and control mode. A call
// prepared before a refresh keeps its own reasoning and token limits.
const routing = new WeakMap()

function streamVariants(config, profiles) {
  const variants = new Map()
  const lookup = routing.get(profiles)
  return (control, options, effort) => {
    const variant = JSON.stringify([control, effort])
    if (!variants.has(variant)) {
      const bound = new Map(profiles)
      if (control === 'persistent') {
        const profile = bound.get('myarthub-responses')
        bound.set('myarthub-responses', { ...profile,
          timeoutMs: persistentTimeoutMs, streamIdleTimeoutMs: persistentTimeoutMs,
          headers: { ...profile.headers, [persistentHeader]: '1' },
        })
      }
      variants.set(variant, new PiAiAdapter({
        ...config, profiles: () => bound,
        prepareHeaders(context, headers) {
          const prepared = config.prepareHeaders(context, headers)
          // Loopback only. Preserve the exact public route and user's choice
          // without parsing a second copy of a potentially large media body.
          prepared.set('x-prism-usage-model', Buffer.from(context.model).toString('base64url'))
          if (effort) prepared.set('x-prism-usage-effort', effort)
          if (control && control !== 'persistent') prepared.set('x-prism-thinking', control)
          const { maxInputTokens, maxOutputTokens, contextWindow } = lookup(context.provider, context.model).adapter
          prepared.set('x-prism-token-limits', [maxInputTokens, maxOutputTokens, contextWindow].join(':'))
          return prepared
        },
      }))
    }
    return variants.get(variant).stream(options)
  }
}

class BoundAdapter extends PiAiAdapter {
  constructor(config, ultraDispatch) {
    super(config)
    this.ultraDispatch = ultraDispatch
    const cache = new WeakMap()
    this.getModel = (provider, id) => routing.get(config.profiles())(provider, id)
    this.controls = () => {
      const profiles = config.profiles()
      if (!cache.has(profiles)) cache.set(profiles, streamVariants(config, profiles))
      return cache.get(profiles)
    }
  }
  async resolveModel(provider, model, signal) {
    return (await this.prepareCall(provider, model, signal)).model
  }
  async prepareCall(provider, model, signal) {
    const selected = this.getModel(provider, model)
    const controlled = this.controls()
    const prepared = await super.prepareCall(provider, model, signal)
    return { ...prepared, model: modelChoices(prepared.model, selected),
      stream: options => this.dispatch(options, selected, controlled) }
  }
  stream(options) {
    const selected = this.getModel(options.provider, options.model)
    return this.dispatch(options, selected, this.controls())
  }
  dispatch(options, selected, controlled) {
    if (!selected || options.provider !== 'myarthub-' + selected.protocol || options.model !== selected.publicId) {
      throw new Error('模型线路已变更，请重新选择模型')
    }
    const filtered = modelRequest(options, selected.capabilities?.tools !== true)
    const request = filtered.reasoningEffort === 'ultra' ? this.ultraDispatch(filtered, selected) : filtered
    const cap = selected.adapter.maxOutputTokens
    const input = { ...request, maxTokens: Math.min(cap, request.maxTokens ?? cap) }
    // Summaries inherit the last effort for prefix reuse, but never own a task clock.
    if (input.purpose === 'compaction' && input.reasoningEffort === 'persistent') delete input.reasoningEffort
    const effort = input.reasoningEffort
    // The loopback usage ledger records the user's mode, never a synthetic SDK effort.
    const usageEffort = filtered.reasoningEffort === 'ultra' && !filtered.purpose ? 'ultra' : effort
    const active = effort === 'persistent'
    if (active && !supportsPersistent(selected)) throw new Error('当前模型未启用 Persistent 持续推理')
    const control = active ? 'persistent' : requestControl(selected, effort)
    if (active || control === 'enabled' || control === 'disabled') delete input.reasoningEffort
    return this.explainFailures(withAttachments(input, selected, value => controlled(control, value, usageEffort), nativeRequest, LlmAdapter.projectedFileOrigin))
  }
  async * explainFailures(chunks) {
    for await (const chunk of chunks) {
      yield chunk.type === 'finish' && chunk.reason.kind === 'error'
        ? { ...chunk, reason: { ...chunk.reason, failure: desktopFailure(chunk.reason.failure) } } : chunk
    }
  }
}

/** Build only Prism Dock providers; the main process chooses the loopback endpoint and local capability. */
export function providerProfiles(initial, content) {
  const protocols = { chat: 'openai-completions', responses: 'openai-responses', messages: 'anthropic-messages', gemini: 'google-generative-ai' }
  const providers = {}
  const active = new Map()
  for (const protocol of Object.keys(protocols)) {
    const models = content.models.filter(model => model.kind === 'text' && model.protocol === protocol).map(model =>
      model.adapter.limitSources || model.adapter.maxInputTokens == null ? budgetModel(model) : model)
    if (!models.length) continue
    for (const model of models) active.set('myarthub-' + protocol + ':' + model.publicId, model)
    const prefix = protocol === 'messages' ? '' : protocol === 'gemini' ? '/v1beta' : '/v1'
    providers['myarthub-' + protocol] = { displayName: 'Prism Dock · ' + protocol, api: protocols[protocol], baseURL: initial.origin + prefix,
      timeoutMs: 1_620_000, streamIdleTimeoutMs: 1_620_000, transport: 'sse',
      headers: { 'x-myarthub-epoch': initial.epoch },
      models: models.map(model => ({ id: model.publicId, name: model.name, contextWindow: model.adapter.contextWindow,
        maxTokens: model.adapter.maxOutputTokens, input: model.capabilities?.vision === true ? ['text', 'image'] : ['text'],
        reasoningEfforts: sdkEfforts(model),
        ...(usesAdaptiveClaudeEffort(model) ? { compat: { forceAdaptiveThinking: true } } : {}),
        // Responses defaults can make every property mandatory unless strict:false is sent.
        ...(protocol === 'responses' ? { compat: { supportsStrictMode: true } } : {}),
        ...(protocol === 'chat' && (model.adapter.thinkingFormat || model.adapter.maxTokensField) ? { compat: {
          ...(model.adapter.thinkingFormat ? { thinkingFormat: model.adapter.thinkingFormat } : {}),
          ...(model.adapter.maxTokensField ? { maxTokensField: model.adapter.maxTokensField } : {}),
        } } : {}),
      })),
    }
  }
  const profiles = resolveProfiles(providers)
  routing.set(profiles, (provider, id) => active.get(provider + ':' + id))
  return profiles
}

/** Only report transitions into and out of a blocking wait on a live turn. */
export function installPetWaitEvents(ctx, request = nativeRequest) {
  const active = new WeakMap()
  async function notify(session, waiting) {
    try { await request('pet-wait', { sessionId: String(session.id), waiting }) }
    catch { /* Companion feedback must not interrupt an agent. */ }
  }
  function clear(session) {
    const pending = active.get(session)
    active.delete(session)
    if (pending?.size) void notify(session, false)
  }
  ctx.on('session/event', (session, { type }) => {
    if (type === 'turn/start') {
      clear(session)
      active.set(session, new Set())
    } else if (type === 'turn/end') clear(session)
  })
  ctx.on('agent/disposed', ({ agent }) => clear(agent.session))
  ctx.on('agent/paused', ({ agent, id }) => {
    const pending = active.get(agent.session)
    if (!pending || pending.has(id)) return
    pending.add(id)
    if (pending.size === 1) void notify(agent.session, true)
  })
  ctx.on('agent/resumed', ({ agent, id }) => {
    const pending = active.get(agent.session)
    if (pending?.delete(id) && !pending.size) void notify(agent.session, false)
  })
}

/** Mount model registration, human-input observation and a native-authorized image batch tool. */
export async function apply(ctx) {
  const initial = await initialization()
  installUltraGuard(ctx,nativeRequest)
  let profiles = providerProfiles(initial, initial.content)
  const adapter = new BoundAdapter({ profiles: () => profiles, resolveApiKey: async () => initial.access,
    auth: { credentials: credentialStoreFrom(ctx), authContext: authContextFrom(ctx) },
    prepareHeaders: ({ sessionId }, headers) => {
      if (isBillingSession(sessionId)) headers.set('x-myarthub-conversation', Buffer.from(sessionId).toString('base64url'))
      return headers
    },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
  }, createUltraDispatch(ctx, isAgentLoopRequest))
  const registration = ctx.llm.registerAdapter([...profiles.keys()], adapter)
  ctx.on('compaction-basic/route-limits', ({ provider, model }) => {
    const route = adapter.getModel(provider, model)
    if (!route) return
    const { maxInputTokens, maxOutputTokens, contextWindow } = route.adapter
    return { maxInputTokens, maxOutputTokens,
      ...maxInputTokens + maxOutputTokens > contextWindow ? { flexibleOutput: true } : {} }
  })
  const registerImages = content => content.defaults.image ? ctx.tools.register(imageTool(content)) : () => {}
  let imageRegistration = registerImages(initial.content)
  ctx.effect(() => onConfig(content => {
    const next = providerProfiles(initial, content)
    const previousProfiles = profiles
    profiles = next
    try { registration.replace([...next.keys()]) } catch (error) {
      profiles = previousProfiles
      throw error
    }
    imageRegistration()
    imageRegistration = registerImages(content)
  }), 'myarthub: update official provider snapshots')
  function billingIdentity(session) {
    const header = session.header
    return { sessionId: String(session.id), ...(header?.origin === 'subagent' && header.parentSession != null
      ? { parent: String(header.parentSession), name: header.name || header.title || session.name } : {}) }
  }
  const recovered = Array.from(ctx.sessions?.list?.() ?? [], billingIdentity).filter(x => x.parent)
  for (let i = 0; i < recovered.length; i += 200) void nativeRequest('billing-links', recovered.slice(i,i+200)).catch(() => {})
  installPetWaitEvents(ctx)
  ctx.on('session/event', (session, event) => {
    if(event.type==='agent/inbox/spliced' && event.data.inserted.some(item=>item.source?.kind==='user')) {
      void nativeRequest('persistent-interrupt',{sessionId:String(session.id)}).catch(()=>{})
    }
    if (event.type === 'turn/start' || event.type === 'turn/end') {
      const action = event.type === 'turn/start' ? 'billing-turn-start' : 'billing-turn-end'
      const identity = billingIdentity(session)
      if (event.type === 'turn/end') identity.outcome = event.data.reason?.kind
      void nativeRequest(action, identity).catch(() => {})
    }
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      void nativeRequest('human-message', { sessionId: String(session.id), messageId: String(event.data.id), seq: event.seq, content: event.data.content }).catch(() => {})
    }
  })
  function imageTool(content) {
    const model = content.models.find(model => model.kind === 'image' && model.publicId === content.defaults.image)
    if (!model) throw new Error('官方默认图片模型不可用')
    const imageModels = content.models.filter(model => model.kind === 'image')
    const selectorProperties = {
      assetId: { type: 'string', description: 'Generated asset from this conversation; do not combine with messageId, messageIndex or imageIndex' },
      messageId: { type: 'string', description: 'Original real user image message in this conversation; omit for the latest image message' },
      messageIndex: { type: 'integer', description: 'One-based chronological index among retained real user messages containing images (not text-only messages or tool outputs); use instead of messageId for earlier references, or omit both for the latest image message' },
      imageIndex: { type: 'integer', description: 'One-based image within that user message; required when it has several images' },
    }
    const single = { prompt: { type: 'string', description: 'Complete final prompt for this output image' },
      model: { type: 'string', enum: imageModels.map(model => model.publicId), description: 'Image model for this request; omit for the official default' },
      size: { type: 'string', description: 'Output pixels such as 1536x1024, ratio such as 16:9 or landscape_16_9, auto, or 1k/2k/4k; omit for the official default' },
      resolution: { type: 'string', enum: ['1k', '2k', '4k'], description: 'Resolution tier, normally combined with an aspect ratio; omit for the provider default' },
      quality: { type: 'string', enum: [...new Set(imageModels.flatMap(model => model.adapter.qualities))], description: 'Quality supported by the selected model; omit for the official default' },
      operation: { type: 'string', enum: ['generate', 'edit'], description: 'Use generate for a new image, with or without references. Use edit to modify an existing image.' },
      references: { type: 'array', description: 'Use actual selectors for every input image that guides this output, including new images based on a reference. Only text-to-image can have zero references. At most 10, in prompt order. Never combine with legacy assetId or imageIndex.',
        items: { type: 'object', additionalProperties: false, properties: { ...selectorProperties,
          purpose: { type: 'string', description: 'Role of this reference, such as original to edit, subject identity, style or composition' } } } },
      mask: { type: 'object', additionalProperties: false, description: 'One mask for localized editing of the first reference; requires at least one reference', properties: selectorProperties },
      assetId: { type: 'string', description: 'Generated image asset from this conversation; mutually exclusive with imageIndex' },
      imageIndex: { type: 'integer', description: 'One-based image in the latest real user image message; required for multiple images' } }
    return defineTool({ name: 'myarthub_generate_image',
    description: 'Generate or edit images only for an explicit user request. To draw a new image based on an existing image, use generate with references, including when asked to leave the original unchanged. Pass image selectors in references to send the actual images. ' +
      'For one output use single-image fields, or use items with requestedCount; never combine those forms. For multiple outputs call once with a complete prompt and all selectors for each item; items do not inherit top-level fields. Unspecified output count means one; explicit plural without a number means two. Depicted objects and reference counts do not determine output count. Retain up to 10 outputs and report 单次生成最多10张图片 for a larger request. Submit at least min(requestedCount,10) complete items; never silently generate fewer. ' +
      'Each item independently supports 10 ordered references and one separate mask for its first reference. Combine generated assets and real user attachments from this conversation; identify their ordered roles in prompt or purpose. messageIndex counts only real user image messages in chronological order; imageIndex selects an image within that message. Omit messageId/messageIndex for the latest image message. Edit requires references. If source selection fails, correct the selectors or ask the user to identify or attach the reference. Never supply image URLs, paths or bytes. ' +
      'Return all successful images in one final reply, including partial batches. Once a batch exists, repeated calls for the same user message only query it. Never regenerate unknown results. An upload-only result means generation was not submitted.',
    parameters: { ...single,
      items: { type: 'array', description: 'Complete independent output requests in user order; no top-level image fields or inheritance',
        items: { type: 'object', additionalProperties: false, properties: { ...single, prompt: { ...single.prompt, required: true } } } },
      requestedCount: { type: 'integer', description: 'Positive safe integer output count; omit to use items.length; requires items' } },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => result,
    },
    execute: async (args, execution) => {
      if (!execution.agent) throw new Error('生图需要原对话的用户授权')
      const session = execution.agent.session
      const messages = session.deriveMessages()
      const human = messages.findLast(message => message.role === 'user' && message.source?.kind === 'user')
      if (!human) throw new Error('未找到原对话用户指令')
      return withImageExecution({ signal: execution.signal, assertCurrent: () => execution.signal?.throwIfAborted() }, async work => {
        const normalized = normalizeImageBatch(args, human.content)
        const selected = resolveImageBatchSources(normalized.items, messages, human)
        const identity = { sessionId: String(session.id), messageId: String(human.id), seq: session.seq, content: structuredClone(human.content) }
        await awaitImageWork(work.signal, () => nativeRequest('human-message', identity))
        const read = reference => reference?.kind === 'attachment' ? readSelectedImage(reference, ctx.get('attachments'), work.signal) : reference
        const items = await awaitImageWork(work.signal, () => Promise.all(normalized.items.map(async (item, index) => {
          const { assetId, imageIndex, source, ...complete } = item
          return { ...complete, references: await Promise.all(selected[index].references.map(read)), mask: await read(selected[index].mask) }
        })))
        work.assertCurrent()
        const cancel = () => { void nativeRequest('cancel-image', { sessionId: identity.sessionId, userMessageId: identity.messageId }).catch(() => {}) }
        work.signal.addEventListener('abort', cancel, { once: true })
        try {
          return await awaitImageWork(work.signal, () => nativeRequest('generate-image', { sessionId: identity.sessionId, userMessageId: identity.messageId,
            callId: String(execution.callId), deadlineAt: work.deadlineAt,
            ...(args.items !== undefined ? { items, requestedCount: normalized.requestedCount, batchTruncated: !!normalized.notice } : items[0]) }))
        } finally { work.signal.removeEventListener('abort', cancel) }
      })
    },
    })
  }
}
