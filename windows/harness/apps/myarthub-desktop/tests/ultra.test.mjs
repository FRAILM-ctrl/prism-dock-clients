import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { markAgentLoopRequest } from '../../../packages/llm/llm/src/call-config.ts'
import { ultraChoice } from '../src/ultra.mjs'
import { persistentChoice } from '../src/persistent.mjs'
import { sdkEfforts } from '../src/model-efforts.mjs'

const provider = 'myarthub-responses'
const model = 'gpt-6.3-astra@sale'
const astra = {
  publicId: model, kind: 'text', protocol: 'responses', name: 'Astra',
  capabilities: { tools: true },
  adapter: { contextWindow: 8192, maxInputTokens: 7168, maxOutputTokens: 1024, limitSources: {},
    reasoningEfforts: { high: 'high', max: 'max' } },
}
const info = { reasoning: { defaultEffort: 'high', efforts: [{ id: 'high' }, { id: 'max' }] } }
const ids = value => value.reasoning.efforts.map(level => level.id)

test('Astra adds one client-only Ultra after Max, independently of Persistent', () => {
  for (const publicId of ['gpt-6.3-astra', model, 'gpt-6.3-astra-sale', 'gpt-6.3-astra@ultra']) {
    const route = { ...astra, publicId }
    const choice = ultraChoice(info, route)
    assert.deepEqual(ids(persistentChoice(choice, route)), ['high', 'max', 'ultra', 'persistent'])
    assert.equal(ultraChoice(choice, route), choice)
    assert.equal(choice.reasoning.defaultEffort, 'high')
    assert.deepEqual(sdkEfforts(route), { high: 'high', max: 'max' })
  }
  const disabled = { ...astra, capabilities: { tools: true, persistent: false } }
  assert.deepEqual(ids(persistentChoice(ultraChoice(info, disabled), disabled)), ['high', 'max', 'ultra'])
  assert.deepEqual(ids(info), ['high', 'max'])
})

const ineligible = [
  { protocol: 'chat' }, { protocol: 'messages' }, { kind: 'video' },
  { publicId: 'gpt-6.3-astra-fake@sale' }, { publicId: 'gpt-6-sol@ultra' },
  { capabilities: {} }, { capabilities: { tools: false } },
  { capabilities: { tools: true, reasoning: false } },
  { capabilities: { tools: true, reasoningLevels: ['high'] } },
  { adapter: { reasoningEfforts: { high: 'high' } } },
  { adapter: { reasoningEfforts: { max: 'high' } } },
]

test('both the actual route and its resolved SDK descriptor must support Max', () => {
  for (const patch of ineligible) assert.equal(ultraChoice(info, { ...astra, ...patch }), info)
  const highOnly = { reasoning: { efforts: [{ id: 'high' }] } }
  assert.equal(ultraChoice(highOnly, astra), highOnly)
})

// Load the product plugin from source. Stand in for the SDK and IPC at their import
// boundaries so the test can inspect the final options without a build or a socket.
const marker = new URL('../../../packages/llm/llm/src/call-config.ts', import.meta.url).href
const stub = 'data:text/javascript,' + encodeURIComponent(`
  export { isAgentLoopRequest } from '${marker}'
  export const LlmAdapter = {}, fileHandleText = () => '', defineTool = () => {}
  export const assertSupportedJsonSchema = () => {}, projectToolSchema = () => {}, ESCALATION_SCHEMA_FIELDS = []
  export const credentialStoreFrom = () => {}, authContextFrom = () => {}, resolveImageAttachmentAccess = () => {}
  export const resolveProfiles = providers => new Map(Object.entries(providers))
  export const host = { actions: [] }
  export const siteOrigin = () => { throw new Error('offline fixture') }
  export const initialization = () => ({ content: host.content, origin: 'http://fixture.invalid' })
  export const onConfig = listener => { host.refresh = listener }
  export async function nativeRequest(action) { host.actions.push(action) }
  export class PiAiAdapter {
    constructor(config) { this.config = config }
    async prepareCall(provider, id) {
      const model = this.config.profiles().get(provider).models.find(entry => entry.id === id)
      return { model: { id, reasoning: { efforts: Object.keys(model.reasoningEfforts).map(id => ({ id })) } } }
    }
    stream(input) {
      const profile = this.config.profiles().get(input.provider)
      const headers = this.config.prepareHeaders(input, new Headers(profile.headers))
      return [{ input, headers }]
    }
  }
`)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@deepseek-ai/dsh-') || specifier === './bridge.mjs' || specifier === './prism-site.mjs') {
      return { url: stub, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
const [{ apply }, { renderToolsSdk }, { siteCatalog }] = await Promise.all([
  import('../src/plugin.mjs'), import('../../../packages/core/tool-registry-ptc/src/ts-types.ts'), import('../src/prism-catalog.mjs'),
]).finally(() => hooks.deregister())
const { host } = await import(stub)
const catalog = route => ({ defaults: { text: route.publicId }, models: [route] })

async function fixture() {
  const handlers = new Map()
  const session = { id: 'main', header: {} }
  const agent = { session }
  const runtime = {
    resolveMaxDepth: () => 1,
    getProvider: name => ['spawn', 'fork'].includes(name) && { name },
    capacityOf: owner => owner === agent ? { running: 0, limit: 1 } : { running: 1, limit: 1 },
  }
  const state = {
    session, runtime, agent, team: true,
    roots: new Set(['subagent', 'subagent_fork']),
    registered: new Set(['subagent', 'subagent_fork']),
  }
  const agents = { get: id => id === session.id ? state.agent : undefined }
  host.content = catalog(astra)
  await apply({
    get: name => ({ agents, subagents: state.runtime, agentTeams: { isEnabled: () => state.team } })[name],
    tools: {
      get: (name, scope) => scope === agent && state.roots.has(name) && { name },
      getRegistration: (name, scope) => scope === agent && state.registered.has(name)
        ? { name, guidance: { section: 'tool:subagent' } } : undefined,
    },
    sessions: { get: id => id === session.id ? session : undefined, list: () => [] },
    llm: { registerAdapter(_providers, adapter) { state.adapter = adapter; return { replace() {} } } },
    effect: factory => factory(),
    on(name, handler) {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(handler)
    },
  })
  state.emit = (type, kind) => {
    for (const handler of handlers.get('session/event')) handler(session, { type, data: { source: { kind } } })
  }
  state.emit('turn/start')
  state.emit('user/message', 'user')
  state.watch = handlers.get('llm/stream')[0]
  state.run = async (patch = {}, { marked = true, project = {}, adapter = state.adapter } = {}) => {
    const options = Object.freeze({
      provider, model, reasoningEffort: 'ultra', signal: new AbortController().signal, sessionId: session.id,
      system: 'Original instruction', tools: [{ name: 'subagent' }], toolHistory: { tools: [], updates: [] },
      messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'task' }] }],
      ...patch,
    })
    if (marked) markAgentLoopRequest(options)
    const before = host.actions.length
    const result = await Array.fromAsync(state.watch(options, () => adapter.stream(Object.freeze({ ...options, ...project }))))
    assert.equal(result.length, 1)
    assert.equal(host.actions.length, before)
    assert.equal(options.system, Object.hasOwn(patch, 'system') ? patch.system : 'Original instruction')
    return result[0]
  }
  return state
}

test('an offline Prism catalog exposes Ultra for Astra and @sale, respecting explicit restrictions', async () => {
  const f = await fixture()
  const data = [
    { id: 'gpt-6.3-astra' }, { id: model },
    { id: 'gpt-6.3-astra@limited', capabilities: { tools: false } },
    { id: 'gpt-6-sol', capabilities: { tools: true } },
  ].map(row => ({ ...row, supported_endpoint_types: ['openai-response'] }))
  host.refresh(siteCatalog({ data }))
  for (const { id } of data) {
    const view = await f.adapter.resolveModel(provider, id)
    if (id === model || id === 'gpt-6.3-astra') {
      assert.deepEqual(ids(view), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'])
      const { input } = await f.run({ model: id, system: undefined })
      assert.equal(input.model, id)
      assert.equal(input.reasoningEffort, 'max')
      assert.match(input.system, /^Follow the user's instructions/)
    } else assert.ok(!ids(view).includes('ultra'))
  }
})

test('prepared and direct dispatch preserve the public route, original prompt and live tool list, sending only Max', async () => {
  const f = await fixture()
  const prepared = await f.adapter.prepareCall(provider, model)
  assert.deepEqual(ids(prepared.model), ['high', 'max', 'ultra', 'persistent'])
  assert.deepEqual(ids(await f.adapter.resolveModel(provider, model)), ids(prepared.model))
  for (const adapter of [prepared, f.adapter]) {
    const tools = Object.freeze([{ name: 'subagent' }, { name: 'subagent_fork' }])
    const { input, headers } = await f.run({ tools }, { adapter })
    assert.equal(input.model, model)
    assert.equal(input.reasoningEffort, 'max')
    assert.equal(headers.get('x-prism-usage-effort'), 'ultra')
    assert.equal(headers.has('x-prism-thinking'),false)
    assert.equal(headers.has('x-myarthub-persistent'), false)
    assert.equal(input.tools, tools)
    assert.equal(input.system, "Original instruction\n\nFollow the user's instructions. Work alone for simple tasks or when requested. Only when useful and permitted, use `subagent` for independent work in parallel. Keep children within existing permissions and forbid further delegation. Review and verify their results yourself before answering.")
    assert.equal(input.messages.length, 1)
  }
  const fork = await f.run({ tools: [{ name: 'subagent_fork' }] })
  assert.match(fork.input.system, /use `subagent_fork`/)
})

test('auxiliary, unmarked, unavailable and tool-filtered calls fall back to Max without changing policy', async () => {
  const f = await fixture()
  const plain = async (patch, options) => {
    const { input } = await f.run(patch, options)
    assert.equal(input.reasoningEffort, 'max')
    assert.equal(input.system, 'Original instruction')
  }
  for (const purpose of ['compaction', 'title', 'review']) await plain({ purpose })
  await plain({}, { marked: false })
  await plain({ sessionId: 'unknown' })
  await plain({ sessionId: undefined })
  await plain({ signal: undefined })
  await plain({ signal: AbortSignal.abort() })
  await plain({}, { project: { toolHistory: { tools: [], updates: [] } } })
  for (const tools of [undefined, [], [{ name: 'send_message' }], [{ name: 'subagent', deferLoading: true }]]) {
    await plain({ tools })
  }
  await plain({}, { project: { tools: [] } })
  await plain({ tools: [] }, { project: { tools: [{ name: 'subagent' }] } })
  for (const header of [{ origin: 'subagent' }, { delegationDepth: 1 }, { origin: 'side' }]) {
    f.session.header = header
    await plain()
  }
  f.session.header = {}
  f.team = false
  await plain()
  f.team = true
  f.runtime.resolveMaxDepth = () => 0
  await plain()
  f.runtime.resolveMaxDepth = () => 1
  f.runtime.getProvider = () => undefined
  await plain()
  f.runtime = undefined
  await plain()
})

test('a child result waking a new turn does not restart delegation', async () => {
  const f = await fixture()
  f.emit('turn/end')
  f.emit('turn/start')
  f.emit('user/message', 'subagent-settled')
  assert.equal((await f.run()).input.system, 'Original instruction')
  f.emit('user/message', 'user')
  assert.match((await f.run()).input.system, /in parallel/)
})

test('a projected call consumes the loop marker once and a failed projection releases it', async () => {
  const f = await fixture()
  const original = markAgentLoopRequest(Object.freeze({
    provider, model, reasoningEffort: 'ultra', sessionId: f.session.id, signal: new AbortController().signal,
    messages: [], tools: [{ name: 'subagent' }], toolHistory: { tools: [], updates: [] },
  }))
  const projected = () => f.adapter.stream({ ...original, messages: [] })
  await assert.rejects(Array.fromAsync(f.watch(original, () => { throw new Error('projection stopped') })), /projection stopped/)
  assert.equal((await Array.fromAsync(projected()))[0].input.system, undefined)
  const [main, nested] = await Array.fromAsync(f.watch(original, async function* () {
    yield* projected()
    yield* projected()
  }))
  assert.match(main.input.system, /in parallel/)
  assert.equal(nested.input.system, undefined)
  assert.equal(nested.input.reasoningEffort, 'max')
})

test('default PTC uses only current, scoped DSH bindings inside run_code', async () => {
  const f = await fixture()
  f.roots = new Set(['run_code'])
  const sdk = name => ({
    role: 'system',
    source: { kind: 'system-prompt', sections: [{ name: 'tools:sdk', state: 'active', contentIndex: 0 }] },
    content: [{ type: 'text', text: renderToolsSdk([{
      name, description: 'fixture', parameters: { type: 'object' }, output: { type: 'object' },
    }]) }],
  })
  const spawn = sdk('subagent')
  const fork = sdk('subagent_fork')
  const run = async (...messages) => (await f.run({ tools: [{ name: 'run_code' }], messages })).input.system
  assert.match(await run(spawn), /use `tools\.subagent` inside `run_code`/)
  assert.match(await run(spawn, fork), /use `tools\.subagent_fork` inside `run_code`/)
  for (const messages of [
    [], [{ ...spawn, role: 'user' }], [spawn, sdk('send_message')],
    [spawn, { role: 'system', source: { kind: 'system-prompt', reset: true, sections: [] } }],
    [spawn, { role: 'system', source: { kind: 'system-prompt', sections: [{ name: 'tools:sdk', state: 'retired' }] } }],
  ]) assert.equal(await run(...messages), 'Original instruction')
  f.registered.delete('subagent')
  assert.equal(await run(spawn), 'Original instruction')
  f.roots.clear()
  assert.equal(await run(fork), 'Original instruction')
})

test('capacity, current agent identity and scoped tool visibility all gate delegation', async () => {
  const f = await fixture()
  const plain = async () => assert.equal((await f.run()).input.system, 'Original instruction')
  f.roots.delete('subagent')
  await plain()
  f.roots.add('subagent')
  f.registered.delete('subagent')
  await plain()
  f.registered.add('subagent')
  f.runtime.capacityOf = () => ({ running: 2, limit: 2 })
  await plain()
  f.runtime.capacityOf = () => { throw new Error('owner disposed') }
  await plain()
  f.runtime.capacityOf = () => ({ running: 1, limit: 2 })
  assert.match((await f.run()).input.system, /in parallel/)
  f.agent.session = { ...f.session }
  await plain()
  f.agent = undefined
  await plain()
})

test('a prepared Ultra survives refresh, stale live selections fail and ordinary controls remain independent', async () => {
  const f = await fixture()
  const prepared = await f.adapter.prepareCall(provider, model)
  const ordinary = await f.run({ reasoningEffort: 'max' })
  assert.equal(ordinary.input.system, 'Original instruction')
  assert.equal(ordinary.input.reasoningEffort, 'max')
  const persistent = await f.run({ reasoningEffort: 'persistent' })
  assert.equal(persistent.headers.get('x-myarthub-persistent'), '1')
  assert.equal(persistent.input.reasoningEffort, undefined)
  assert.equal((await f.run({ reasoningEffort: undefined })).input.reasoningEffort, undefined)
  host.refresh(catalog({ ...astra, capabilities: { tools: false } }))
  assert.deepEqual(ids(await f.adapter.resolveModel(provider, model)), ['high', 'max', 'persistent'])
  await assert.rejects(f.run(), /不支持 Ultra/)
  assert.match((await f.run({}, { adapter: prepared })).input.system, /in parallel/)
})
