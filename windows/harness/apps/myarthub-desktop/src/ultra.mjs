import { isAstra } from './media-catalog.mjs'
import { sdkEfforts } from './model-efforts.mjs'

function supportsUltra(model) {
  return model?.kind === 'text' && model.protocol === 'responses' && model.capabilities?.tools === true
    && isAstra(model.publicId ?? '') && sdkEfforts(model)?.max === 'max'
}

/** Insert a client choice at the resolved Max level without changing the SDK profile or its default. */
export function ultraChoice(info, model) {
  if (!supportsUltra(model)) return info
  const efforts = info.reasoning?.efforts ?? []
  const max = efforts.findIndex(level => level.id === 'max')
  if (max < 0 || efforts.some(level => level.id === 'ultra')) return info
  const choice = { id: 'ultra', name: 'Ultra', description: 'Max with optional parallel delegation when available.' }
  return { ...info, reasoning: { ...info.reasoning, efforts: efforts.toSpliced(max + 1, 0, choice) } }
}

function offered(request, name) {
  return request.tools?.some(tool => tool.name === name && !tool.deferLoading)
}

// The default PTC preset declares only run_code. Its current bindings are in
// the attributed tools:sdk section, not in user text or earlier superseded SDKs.
function ptcSdk(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, source, content } = messages[i]
    if (role !== 'system' || source?.kind !== 'system-prompt') continue
    const sdk = source.sections?.find(section => section.name === 'tools:sdk')
    if (sdk) return sdk.state === 'active' ? content[sdk.contentIndex]?.text : undefined
    if (source.reset || !source.sections) return
  }
}

function delegationTool(ctx, session, original, input) {
  const offeredNow = name => offered(original, name) && offered(input, name)
  const sdk = offeredNow('run_code') && ptcSdk(input.messages)
  try {
    const runtime = ctx.get('subagents')
    const agent = ctx.get('agents')?.get(input.sessionId)
    if (!runtime || agent?.session !== session || runtime.resolveMaxDepth() === 0) return
    const { running, limit } = runtime.capacityOf(agent)
    if (running >= limit) return
    for (const [tool, provider] of [['subagent', 'spawn'], ['subagent_fork', 'fork']]) {
      if (!runtime.getProvider(provider) || ctx.tools.getRegistration(tool, agent)?.guidance?.section !== 'tool:subagent') continue
      if (offeredNow(tool) && ctx.tools.get(tool, agent)) return `\`${tool}\``
      if (sdk && sdk.includes('```ts\ntools.' + tool + ': (args: ') && ctx.tools.get('run_code', agent)) {
        return `\`tools.${tool}\` inside \`run_code\``
      }
    }
  } catch {
    // A disposed owner or unloaded registry makes delegation unavailable, not Max.
    return
  }
}

function guidance(tool) {
  return `Follow the user's instructions. Work alone for simple tasks or when requested. Only when useful and permitted, use ${tool} for independent work in parallel. Keep children within existing permissions and forbid further delegation. Review and verify their results yourself before answering.`
}

/** Bind delegation guidance to a live human turn, even when DSH projects file or tool blocks before dispatch. */
export function createUltraDispatch(ctx, isAgentLoopRequest) {
  const humanTurns = new WeakSet()
  const requests = new WeakMap()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start' || event.type === 'turn/end') humanTurns.delete(session)
    if (event.type === 'user/message' && event.data.source.kind === 'user') humanTurns.add(session)
  })

  // The loop marker belongs to the original frozen request. Its signal survives projection.
  ctx.on('llm/stream', (options, next) => {
    if (options.provider !== 'myarthub-responses' || options.reasoningEffort !== 'ultra' || options.purpose != null ||
        !options.signal || !options.sessionId || !isAgentLoopRequest(options)) return next()
    const session = ctx.sessions.get(options.sessionId)
    const header = session?.header
    if (!header || !humanTurns.has(session) || (header.origin != null && header.origin !== 'rewind') ||
        (header.delegationDepth ?? 0) !== 0) return next()
    return (async function* () {
      requests.set(options.signal, { original: options, session })
      try { yield* next() }
      finally { requests.delete(options.signal) }
    })()
  }, { global: true })

  return (input, model) => {
    if (!supportsUltra(model)) throw new Error('当前模型不支持 Ultra，请重新选择思考强度')
    const request = { ...input, reasoningEffort: 'max' }
    const active = requests.get(input.signal)
    if (!active || input.purpose != null || input.signal.aborted || !humanTurns.has(active.session)) return request
    const { original, session } = active
    if (original.sessionId !== input.sessionId || original.model !== input.model ||
        original.provider !== input.provider || original.toolHistory !== input.toolHistory) return request

    // One DSH stream dispatches once. Do not lend its marker to nested calls.
    requests.delete(input.signal)
    const tool = delegationTool(ctx, session, original, input)
    if (tool) request.system = [input.system, guidance(tool)].filter(Boolean).join('\n\n')
    return request
  }
}
