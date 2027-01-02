import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installUltraGuard } from '../src/ultra-guard.mjs'

const full = 'danger-full-access'
const limited = 'workspace-write'
const normal = { provider: 'myarthub-responses', model: 'fixture@sale', reasoningEffort: 'max' }
const ultra = { ...normal, reasoningEffort: 'ultra' }
const yes = { confirmed: true }

function fixture({ answer = () => yes, defaultMode = limited } = {}) {
  const listeners = new Map(), agents = new Map(), requests = [], writes = []
  const services = { agents, sandboxPolicy: { defaultMode, overrideOf: session => session.mode } }
  let dispose
  installUltraGuard({
    get: name => services[name],
    on: (name, listener) => listeners.set(name, listener),
    effect: register => { dispose = register() },
  }, (action, payload) => {
    requests.push({ action, payload })
    return answer()
  })
  const emit = (name, ...args) => listeners.get(name)(...args)
  function create(choice, mode, id = 'session', header = {}) {
    const session = { id, header, mode }
    const agent = { id, session, choice, model: { current: () => agent.choice } }
    agents.set(id, agent)
    return agent
  }
  const change = (agent, type) => emit('session/event', agent.session, { type })
  async function select(agent, value, signal) {
    const permission = typeof value === 'string'
    const review = permission
      ? emit('permission-presets/review', agent.session, 'custom-id', { sandbox: value })
      : emit('model-selection/review', agent, value)
    if (review) {
      await review.confirm(signal)
      review.validate()
    }
    if (permission) agent.session.mode = value
    else agent.choice = value
    writes.push(value)
    change(agent, permission ? 'sandbox/mode' : 'model/selection')
    review?.committed()
  }
  const step = (agent, signal = new AbortController().signal) =>
    emit('agent/pre-step', { agent, signal, modelSelection: agent.model.current() }, async () => ({ kind: 'enter' }))
  const request = (agent, choice) => emit('agent/request', { agent }, async () => choice)
  function disconnect(agent) {
    agents.delete(agent.id)
    listeners.get('agent/disposed')?.({ agent })
  }
  return { create, select, step, request, change, requests, writes, dispose, services, disconnect, emit }
}

test('the Team policy accepts only explicit Prism Astra Ultra on an ordinary root or rewind', async () => {
  const f = fixture()
  const choice = { ...ultra, model: 'gpt-6.3-astra-sale' }
  for (const header of [{ origin: 'subagent' }, { origin: 'side' }, { delegationDepth: 1 }]) {
    const child = f.create(choice, full, 'child', header)
    assert.equal(f.emit('session/model-transition', child, choice), undefined)
    assert.equal(f.emit('session/model-admission', child), undefined)
    await f.emit('agent/created', { agent: child, source: 'startup' })
  }
  for (const header of [{}, { origin: 'rewind', parentSession: 'from' }]) {
    const root = f.create(normal, limited, 'root', header)
    for (const other of [ultra, { ...choice, provider: 'other' }, { ...normal, model: 'gpt-6.3-astra@ultra' }]) {
      assert.equal(f.emit('session/model-transition', root, other), undefined)
    }
    const policy = f.emit('session/model-transition', root, choice)
    await assert.rejects(policy.prepare(new AbortController().signal), /Team tools unavailable/)
    assert.equal(root.choice, normal)
  }
  assert.deepEqual(f.requests, [])
})

function detach(f, agent, next) {
  const { session } = agent
  f.disconnect(agent)
  session.seq = 5
  f.services.sessions = new Map([[session.id, session]])
  const snapshot = {
    asOfSeq: 4,
    meta: { modelSelection: { seq: 4, registered: true, error: false } },
    values: { modelSelection: { lastUsed: normal, next } },
  }
  f.services.sessionProjections = {
    getProjections(subject, keys) {
      assert.equal(subject, session)
      assert.deepEqual(keys, ['modelSelection'])
      return snapshot
    },
  }
  return snapshot
}

test('without a live agent only a current, recorded non-Ultra selection permits full access', async () => {
  for (const next of [normal, { provider: normal.provider, model: normal.model }, { ...ultra, provider: 'other' }]) {
    const f = fixture()
    const agent = f.create(ultra, limited)
    const snapshot = detach(f, agent, next)
    snapshot.values.modelSelection.lastUsed = ultra
    await f.select(agent, full)
    assert.deepEqual(f.writes, [full])
    assert.deepEqual(f.requests, [])
    f.services.agents.set(agent.id, agent)
    await assert.rejects(f.request(agent, ultra))
    assert.equal((await f.step(agent)).kind, 'enter')
    assert.equal(f.requests.length, 1)
  }
})

test('missing agents cannot use an old, incomplete or unrelated selection to skip confirmation', async () => {
  for (const invalidate of [
    s => { s.values.modelSelection.next = ultra },
    s => { s.values.modelSelection.next = null },
    s => { s.values.modelSelection.next = { model: normal.model } },
    s => { s.values.modelSelection.next = { ...normal, reasoningEffort: null } },
    s => { s.meta.modelSelection.seq-- },
    s => { s.meta.modelSelection.error = true },
    s => { s.meta.modelSelection.registered = false },
    s => { s.error = new Error('failed fold') },
    (_s, _f, agent) => { agent.session.seq++ },
    (_s, f, agent) => { f.services.sessions.set(agent.id, { ...agent.session }) },
    (_s, f) => { f.create(normal, limited) },
    (_s, f) => { delete f.services.agents },
    (_s, f) => { delete f.services.sessionProjections },
    (_s, f) => { f.services.sessionProjections.getProjections = () => { throw new Error('unavailable') } },
  ]) {
    const f = fixture()
    const agent = f.create(normal, limited)
    const snapshot = detach(f, agent, normal)
    invalidate(snapshot, f, agent)
    await assert.rejects(f.select(agent, full), /reopen.*重试/i)
    assert.equal(agent.session.mode, limited)
    assert.deepEqual(f.requests, [])
    assert.deepEqual(f.writes, [])
    await f.select(agent, 'read-only')
    assert.deepEqual(f.writes, ['read-only'])
  }
})

test('a live agent takes precedence over a recorded fallback, including when its model is unknown', async () => {
  const f = fixture({ answer: () => ({ confirmed: false }) })
  const agent = f.create(undefined, limited)
  detach(f, agent, normal)
  f.services.agents.set(agent.id, agent)
  await assert.rejects(f.select(agent, full), /reopen.*重试/i)
  agent.choice = ultra
  await assert.rejects(f.select(agent, full), /cancelled/)
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.writes, [])
})

test('disposal revokes an existing grant even on the same Session object', async () => {
  const f = fixture()
  const agent = f.create(ultra, limited)
  await f.select(agent, full)
  f.disconnect(agent)
  f.services.agents.set(agent.id, agent)
  await assert.rejects(f.request(agent, ultra))
  assert.equal((await f.step(agent)).kind, 'enter')
  assert.equal(f.requests.length, 2)
})

test('reducing access during model review takes effect immediately and invalidates the answer', async () => {
  const gate = Promise.withResolvers()
  const f = fixture({ answer: () => gate.promise })
  const agent = f.create(normal, full)
  const pending = f.select(agent, ultra)
  await f.select(agent, limited)
  gate.resolve(yes)
  await assert.rejects(pending, /cancelled/)
  assert.equal(agent.choice, normal)
  assert.equal(agent.session.mode, limited)
  assert.deepEqual(f.writes, [limited])
  await f.select(agent, ultra)
  assert.equal(f.requests.length, 1)
})

test('only the explicit product combination asks; selecting an effort never changes permission', async () => {
  const f = fixture()
  const agent = f.create(normal, limited)
  await f.select(agent, ultra)
  assert.equal(agent.session.mode, limited)
  await f.select(agent, { ...normal, model: 'fixture@ultra' })
  await f.select(agent, full)
  for (const choice of [normal, { ...normal, reasoningEffort: 'persistent' }, { ...ultra, provider: 'other' }]) {
    await f.select(agent, choice)
    assert.equal((await f.step(agent)).kind, 'enter')
  }
  assert.equal(f.requests.length, 0)
  await f.select(agent, ultra)
  assert.deepEqual(f.requests, [{ action: 'confirm-ultra', payload: {} }])
  assert.equal(agent.session.mode, full)
  assert.deepEqual(await f.request(agent, ultra), ultra)
})

for (const direction of ['model', 'permission']) {
  const model = direction === 'model'
  test(direction + ' review cannot survive agent disposal even if the same session returns', async () => {
    const gate = Promise.withResolvers()
    const f = fixture({ answer: () => gate.promise })
    const agent = f.create(model ? normal : ultra, model ? full : limited)
    const pending = f.select(agent, model ? ultra : full)
    f.disconnect(agent)
    f.services.agents.set(agent.id, agent)
    gate.resolve(yes)
    await assert.rejects(pending, /cancelled/)
    assert.deepEqual(f.writes, [])
  })

  test(direction + ' cancellation, malformed replies and native failures all decline before writing', async () => {
    for (const answer of [() => ({ confirmed: false }), () => undefined, () => ({ confirmed: 1 }),
      () => { throw new Error('closed') }, async () => { throw new Error('disconnected') }]) {
      const f = fixture({ answer })
      const agent = f.create(model ? normal : ultra, model ? full : limited)
      await assert.rejects(f.select(agent, model ? ultra : full), /cancelled/)
      assert.deepEqual(f.writes, [])
      assert.equal(f.requests.length, 1)
    }
  })

  test(direction + ' accepts once, forgets on leaving, and does not persist across a resume', async () => {
    const f = fixture()
    const agent = f.create(model ? normal : ultra, model ? full : limited)
    await f.select(agent, model ? ultra : full)
    for (let i = 0; i < 4; i++) {
      f.change(agent, 'request/header')
      assert.equal((await f.step(agent)).kind, 'enter')
    }
    assert.equal(f.requests.length, 1)
    await f.select(agent, model ? normal : limited)
    await f.select(agent, model ? ultra : full)
    assert.equal(f.requests.length, 2)
    const restored = f.create(ultra, full)
    assert.equal((await f.step(restored)).kind, 'enter')
    assert.equal(f.requests.length, 3)
  })
}

test('blank defaults and modified permissions are checked before execution, without rewriting history', async () => {
  let allow = false
  const f = fixture({ defaultMode: full, answer: () => ({ confirmed: allow }) })
  const agent = f.create(ultra)
  assert.deepEqual(await f.step(agent), { kind: 'reject' })
  await assert.rejects(f.request(agent, ultra))
  allow = true
  assert.equal((await f.step(agent)).kind, 'enter')
  assert.equal((await f.step(agent)).kind, 'enter')
  agent.session.mode = limited
  f.change(agent, 'sandbox/mode')
  assert.equal((await f.step(agent)).kind, 'enter')
  agent.session.mode = full
  f.change(agent, 'sandbox/mode')
  await assert.rejects(f.request(agent, ultra))
  assert.equal((await f.step(agent)).kind, 'enter')
  assert.equal(f.requests.length, 3)
  assert.deepEqual(f.writes, [])
})

test('only an exact delegated route reuses a live parent grant; unrelated or different choices cannot', async () => {
  const f = fixture()
  const parent = f.create(ultra, full)
  const header = { origin: 'subagent', parentSession: parent.id }
  await f.step(parent)
  for (const id of ['child1', 'child2']) {
    const child = f.create(ultra, full, id, header)
    assert.equal((await f.step(child)).kind, 'enter')
    assert.equal((await f.step(child)).kind, 'enter')
    assert.deepEqual(await f.request(child, ultra), ultra)
  }
  assert.equal(f.requests.length, 1)
  await f.step(f.create({ ...ultra, model: 'other' }, full, 'different', header))
  await f.step(f.create(ultra, full, 'fork', { ...header, origin: 'fork' }))
  await f.select(parent, limited)
  await f.step(f.create(ultra, full, 'late', header))
  assert.equal(f.requests.length, 4)
})

test('a stale answer cannot commit after a change, replacement, cancellation or shutdown', async () => {
  for (const reason of ['model', 'mode', 'away-back', 'replacement', 'cancel', 'shutdown']) {
    const gate = Promise.withResolvers()
    const f = fixture({ answer: () => gate.promise })
    const agent = f.create(ultra, limited)
    const stop = new AbortController()
    const pending = f.select(agent, full, stop.signal)
    await Promise.resolve()
    assert.equal(f.requests.length, 1)
    if (reason === 'model') agent.choice = normal
    if (reason === 'mode') agent.session.mode = 'read-only'
    if (reason === 'away-back') f.change(agent, 'permission/preset')
    if (reason === 'replacement') f.create(ultra, limited)
    if (reason === 'cancel') stop.abort()
    if (reason === 'shutdown') f.dispose()
    gate.resolve(yes)
    await assert.rejects(pending, /cancelled/)
    assert.deepEqual(f.writes, [])
  }
})

test('an overlapping command or retry cannot consume a cancelled dialog’s late answer', async () => {
  const first = Promise.withResolvers()
  let count = 0
  const f = fixture({ answer: () => ++count === 1 ? first.promise : { confirmed: false } })
  const agent = f.create(ultra, limited)
  const stop = new AbortController()
  const original = f.select(agent, full, stop.signal)
  await assert.rejects(f.select(agent, full), /cancelled/)
  assert.equal(f.requests.length, 1)
  stop.abort()
  await assert.rejects(original, /cancelled/)
  const retry = f.select(agent, full)
  first.resolve(yes)
  await assert.rejects(retry, /cancelled/)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.writes, [])
})

test('a preset alias resolves to its bundle; unknown effective access fails closed without guessing', async () => {
  const f = fixture()
  const agent = f.create(normal, limited)
  delete f.services.sandboxPolicy
  f.services.permissionPresets = { current: () => 'alias', resolve: () => ({ sandbox: full }) }
  await f.select(agent, ultra)
  assert.equal(f.requests.length, 1)
  f.services.permissionPresets.current = () => 'custom'
  assert.equal((await f.step(agent)).kind, 'reject')
  assert.equal(f.requests.length, 1)
})
