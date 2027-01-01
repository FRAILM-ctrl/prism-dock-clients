import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fireEvent, within } from '@testing-library/dom'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

// Use the UI workspace's React instance and real icon, as in ui-image-card.test.mjs.
const uiRoot = new URL('../../../packages/client/ui-primitives/', import.meta.url)
const requireUI = createRequire(new URL('package.json', uiRoot))
const { act, createElement } = requireUI('react')
const { createRoot } = requireUI('react-dom/client')
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/token-limit-dialog.mjs', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react'], loader: { '.css': 'text' },
  alias: { '@deepseek-ai/dsh-client-ui-primitives': fileURLToPath(new URL('src/client/icons/index.tsx', uiRoot)) },
})
const bundle = { exports: {} }
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(requireUI, bundle, bundle.exports)

const route = { provider: 'myarthub-chat', model: 'minimax-m3.1-flash@cn-low' }
const settings = {
  caps: {
    contextWindow: 300000, maxInputTokens: 300000, maxOutputTokens: 32000,
    source: { contextWindow: 'catalog', maxInputTokens: 'context', maxOutputTokens: 'profile' },
  },
  preferred: { contextWindow: 64000, maxInputTokens: 56000, maxOutputTokens: 8000 },
  version: 'route-revision',
}

function store(snapshot) {
  const listeners = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    async set(value) {
      await act(async () => { snapshot = value; for (const fn of listeners) fn() })
    },
  }
}

async function mount(t, { language = 'zh', read = () => settings, save = () => {} } = {}) {
  const { window } = new JSDOM('<!doctype html><div id="root"></div>')
  const { document, HTMLDialogElement } = window
  // jsdom lacks the modal entry points. Keep its actual form, focus and event handling.
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, globals)
  const root = createRoot(document.getElementById('root'))
  const effects = [], calls = []
  t.after(async () => {
    await act(async () => root.unmount())
    for (const dispose of effects.reverse()) dispose()
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })

  const directory = store({ current: route, routable: true })
  const second = store({ current: { ...route, model: 'minimax-m3.1-flash@other' }, routable: true })
  const locale = store({ active: language })
  let slot, command
  const sessionBinding = pressure => ({
    session: { projections: { faceOf(name) {
      assert.equal(name, 'contextPressure')
      return { getSnapshot: () => pressure }
    } } },
  })
  const first = sessionBinding({ projectedTokens: 13456, pressureTokens: 11000 })
  const other = sessionBinding(undefined)
  const effectsScope = {
    effect: start => effects.push(start()),
    get: name => ({
      commandUi: { register(value) { command = value; return () => { command = undefined } } },
      modelDirectories: { directoryFor: id => ({ store: id === 'session-a' ? directory : second }) },
      sessions: {
        binding: id => id === 'closed' ? undefined : id === 'session-a' ? first : other,
        subagentAddress: id => id === 'session-a' ? undefined : { mode: id === 'session-b' ? 'continuable' : 'readonly' },
      },
    })[name],
  }
  bundle.exports.installTokenMenu({
    locale,
    ...effectsScope,
    inject(names, setup) {
      assert.ok(names.every(name => effectsScope.get(name)))
      setup(effectsScope)
    },
    slots: {
      inject: (name, register) => { if (name === 'conversation.input.model.options') register() },
      register: (options, component) => { slot = { options, component } },
    },
  }, {
    async modelConfig(...args) {
      calls.push(args)
      if (args[0] === 'limits-read') return read(args[1])
      if (args[0] === 'limits-save' || args[0] === 'context-default') return save(args[1], args[2])
      throw new Error('Unexpected operation ' + args[0])
    },
  }, () => ({ mediaModels: [
    { id: route.model, provider: route.provider, customLimits: true },
    { id: route.model, provider: 'myarthub-responses' },
  ] }))
  assert.equal(slot.options.name, 'conversation.input.model.options')
  const dismiss = t.mock.fn()
  const render = async locked => {
    await act(async () => root.render(createElement(slot.component, {
      ...slot.options.inject('session-a'), locked, dismiss, reportFailure: assert.fail,
    })))
  }
  await render(false)
  const ui = within(document.body)
  const button = name => ui.getByRole('button', { name })
  const edit = (name, value) => fireEvent.input(ui.getByLabelText(name), { target: { value } })
  const click = async node => { await act(async () => { node.click() }) }
  const open = async () => click(ui.getByRole('menuitem'))
  return { ui, button, edit, click, open, render, directory, locale, dismiss, calls, command }
}

const session = { sessionId: 'session-a' }

test('/context inserts a chip, not a dialog, and only changes the default when submitted', async t => {
  const { ui, command, calls, locale } = await mount(t)
  assert.equal(command.name, 'context')
  assert.equal(command.label(), '上下文长度')
  assert.equal(command.ui.alias, '上下文长度')
  assert.equal(command.ui.kind, 'localInput')
  assert.ok(command.available(session))
  assert.match(command.description(), /新对话/)
  assert.ok(command.icon)
  const claim = command.ui.claim(session, '/context')
  assert.equal(claim.token, '/context ')
  assert.match(claim.hint, /128k/)
  assert.deepEqual(calls, [])
  assert.equal(ui.queryByRole('dialog'), null)
  const result = await claim.submit('128k')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /128,000.*新对话/)
  assert.deepEqual(calls, [
    ['limits-read', route],
    ['context-default', { ...route, contextWindow: 128000 }, settings.version],
  ])
  assert.equal(ui.queryByRole('dialog'), null)
  await locale.set({ active: 'en' })
  assert.equal(command.label(), 'Context window')
  const reset = command.ui.claim({ sessionId: 'session-b' }, '/context')
  assert.match((await reset.submit('max')).text, /New chats/)
  assert.deepEqual(calls[3], ['context-default', { ...route, model: 'minimax-m3.1-flash@other', contextWindow: null }, settings.version])
})

test('typed, pasted and restored context commands use the same local transaction', async t => {
  const { command, calls } = await mount(t)
  for (const [token, args] of [['/context', '128000'], ['/上下文长度', '128 K'], ['/CONTEXT', '128,000']]) {
    const claim = command.ui.claim(session, token)
    assert.equal(claim.token, token + ' ')
    assert.equal((await claim.submit(args)).kind, 'success')
    assert.equal(calls.at(-1)[1].contextWindow, 128000)
  }
  const claim = command.ui.claim(session, '/上下文长度')
  assert.equal((await claim.submit('最大')).kind, 'success')
  assert.equal(calls.at(-1)[1].contextWindow, null)
})

test('/context never forwards bad arguments or a failed write, and reports the actual ceiling', async t => {
  const { command, calls, ui } = await mount(t, { save: () => { throw new Error('test only') } })
  const claim = command.ui.claim(session, '/context')
  for (const invalid of ['', ' ', '-1', '0', '1', '1.5', '1e5', '2abc', '12,80', '128k extra', '128\nk', 'NaN']) {
    assert.equal((await claim.submit(invalid)).kind, 'error')
  }
  assert.deepEqual(calls, [])
  for (const over of ['301k', '1M']) {
    const err = await claim.submit(over)
    assert.equal(err.kind, 'error')
    assert.match(err.text, /300,000/)
  }
  assert.equal(calls.filter(([op]) => op === 'context-default').length, 0)
  assert.equal((await claim.submit('128k')).kind, 'error')
  assert.equal(ui.queryByRole('dialog'), null)
})

test('/context refuses read-only, stale, or non-Prism routes even after an asynchronous catalog read', async t => {
  const pending = Promise.withResolvers()
  const { command, directory, calls } = await mount(t, { read: () => pending.promise })
  for (const sessionId of ['closed', 'observer']) {
    assert.equal(command.available({ sessionId }), false)
    const claim = command.ui.claim({ sessionId }, '/context')
    assert.equal((await claim.submit('128k')).kind, 'error')
  }
  const claim = command.ui.claim(session, '/context')
  for (const next of [{ routable: false }, { current: null }, { status: 'selecting' }, { pending: route },
    { current: { ...route, provider: 'external' } }, { current: { ...route, model: 'other' } }]) {
    await directory.set({ current: route, routable: true, ...next })
    assert.equal((await claim.submit('128k')).kind, 'error')
  }
  assert.deepEqual(calls, [])
  await directory.set({ current: route, routable: true })
  const save = claim.submit('128k')
  await directory.set({ current: { ...route, model: 'other' }, routable: true })
  pending.resolve(settings)
  assert.equal((await save).kind, 'error')
  assert.deepEqual(calls, [['limits-read', route]])
})

test('the menu shows the inherited window and clearing overrides never clears the account default', async t => {
  const { ui, button, open, click, calls } = await mount(t, {
    read: () => ({ ...settings, caps: { ...settings.caps, defaultContextWindow: 250000 } }),
  })
  await open()
  assert.ok(ui.getByText(/新对话默认上下文为 250,000/))
  await click(button('恢复默认'))
  assert.equal(ui.getByLabelText('上下文长度').placeholder, '250000')
  assert.equal(ui.getByLabelText('最大输入').placeholder, '250000')
  await click(button('保存'))
  assert.deepEqual(calls.at(-1), ['limits-save', { ...route, preferred: {} }, settings.version])
})

test('a smaller route previews clamped saved values until the user clears the overrides', async t => {
  const { ui, button, open, edit, click, calls } = await mount(t, {
    read: () => ({
      ...settings, caps: { ...settings.caps, defaultContextWindow: 128000 },
      preferred: { contextWindow: 400000, maxOutputTokens: 48000 },
    }),
  })
  await open()
  assert.equal(ui.getByLabelText('上下文长度').value, '400000')
  assert.equal(ui.getByLabelText('上下文长度').placeholder, '300000')
  assert.equal(ui.getByLabelText('最大输入').placeholder, '268000')
  assert.ok(ui.getByText('不能超过上限 32,000'))
  assert.equal(button('保存').disabled, true)
  await click(button('保存'))
  assert.deepEqual(calls, [['limits-read', route]])
  edit('上下文长度', '')
  assert.equal(ui.getByLabelText('上下文长度').placeholder, '128000')
  assert.equal(ui.getByLabelText('最大输入').placeholder, '96000')
  edit('最大输出', '')
  assert.equal(ui.getByLabelText('最大输入').placeholder, '128000')
  assert.equal(button('保存').disabled, false)
})

test('model menu tracks locale and route, excluding non-Prism and unavailable selections', async t => {
  const { ui, directory, locale, render, open, calls, dismiss } = await mount(t)
  assert.equal(ui.getByRole('menuitem', { name: '上下文与输出' }).getAttribute('aria-haspopup'), 'dialog')
  assert.ok(ui.getByText('自定义'))
  await directory.set({ current: { ...route, provider: 'myarthub-responses' }, routable: true })
  assert.ok(ui.getByText('最大'))
  await locale.set({ active: 'en' })
  assert.ok(ui.getByRole('menuitem', { name: 'Context and output' }))
  assert.ok(ui.getByText('Maximum'))
  await render(true)
  assert.equal(ui.getByRole('menuitem', { name: 'Context and output' }).disabled, true)
  await open()
  assert.equal(dismiss.mock.callCount(), 0)
  await render(false)
  await directory.set({ current: { ...route, provider: 'personal' }, routable: true })
  assert.equal(ui.queryByRole('menuitem'), null)
  await directory.set({ current: route, routable: false })
  assert.equal(ui.queryByRole('menuitem'), null)
  assert.deepEqual(calls, [])
})

test('cancelling a slow read keeps the next route and its version independent', async t => {
  const first = Promise.withResolvers()
  const other = { ...route, model: 'minimax-m3.1-flash@cn-high' }
  const { ui, button, open, click, calls, directory, edit } = await mount(t, {
    read: target => target.model === route.model ? first.promise : { ...settings, version: 'other-revision', preferred: {} },
  })
  await open()
  assert.ok(ui.getByText('正在读取设置…'))
  assert.equal(button('保存').disabled, true)
  await click(button('取消'))
  await directory.set({ current: other, routable: true })
  await open()
  edit('最大输入', '270k')
  await act(async () => first.resolve(settings))
  assert.ok(ui.getByText(other.model))
  assert.equal(ui.getByLabelText('最大输入').value, '270k')
  assert.ok(ui.getByText('生效 30,000'))
  await click(button('保存'))
  assert.deepEqual(calls, [
    ['limits-read', route], ['limits-read', other],
    ['limits-save', { ...other, preferred: { maxInputTokens: 270000 } }, 'other-revision'],
  ])
})

test('Chinese form validates caps and shared budget, then saves decimal K values to the opened route', async t => {
  const { ui, button, edit, open, click, directory, dismiss, calls } = await mount(t)
  await open()
  assert.equal(dismiss.mock.callCount(), 1)
  const dialog = ui.getByRole('dialog', { name: '上下文与输出' })
  assert.ok(ui.getByText('本会话上下文估计已用 13,456 Token'))
  assert.ok(ui.getByText(route.model))
  assert.ok(ui.getByText('上限 300,000 · 线路声明'))
  assert.equal(ui.getByLabelText('上下文长度').value, '64000')
  const submit = button('保存')
  for (const [field, value, message] of [
    ['最大输出', '33k', /不能超过上限 32,000/],
    ['最大输入', '301k', /不能超过上限 300,000/],
    ['上下文长度', '0', /请输入正整数/],
    ['上下文长度', '301K', /不能超过上限 300,000/],
    ['上下文长度', '8k', /各保留至少 1 个 Token/],
    ['上下文长度', '63K', /输入和输出之和不能超过上下文长度/],
  ]) {
    edit('最大输入', '56000')
    edit('最大输出', '8000')
    edit(field, value)
    assert.ok(ui.getByText(message))
    assert.equal(submit.disabled, true)
  }
  assert.equal(ui.getByLabelText('最大输入').getAttribute('aria-invalid'), 'true')
  await click(submit)
  assert.deepEqual(calls, [['limits-read', route]])
  edit('上下文长度', '72K')
  edit('最大输入', '60k')
  edit('最大输出', '12 K')
  assert.equal(submit.disabled, false)
  assert.equal(ui.getByLabelText('最大输入').getAttribute('aria-invalid'), 'false')
  await directory.set({ current: { ...route, model: 'other@cn-low' }, routable: true })
  await click(submit)
  assert.deepEqual(calls[1], ['limits-save', {
    ...route, preferred: { contextWindow: 72000, maxInputTokens: 60000, maxOutputTokens: 12000 },
  }, settings.version])
  assert.equal(dialog.isConnected, false)
})

test('English reset previews automatic limits, cancel discards changes, save clears the route preference', async t => {
  const { ui, button, open, click, calls } = await mount(t, { language: 'en' })
  await open()
  assert.ok(ui.getByRole('dialog', { name: 'Context and output' }))
  assert.ok(ui.getByText('Limit 32,000 · Built-in reference'))
  await click(button('Reset to maximum'))
  for (const name of ['Context window', 'Max input', 'Max output']) assert.equal(ui.getByLabelText(name).value, '')
  assert.equal(ui.getAllByText('Effective 300,000').length, 2)
  assert.ok(ui.getByText('Effective 32,000'))
  await click(button('Cancel'))
  assert.equal(ui.queryByRole('dialog'), null)
  assert.deepEqual(calls, [['limits-read', route]])
  await open()
  assert.equal(ui.getByLabelText('Max input').value, '56000')
  await click(button('Reset to maximum'))
  await click(button('Save'))
  assert.deepEqual(calls.slice(1), [['limits-read', route], ['limits-save', { ...route, preferred: {} }, settings.version]])
})

test('read retries, failed save keeps edits and a pending retry prevents duplicate submissions', async t => {
  let reads = 0, saves = 0
  const pending = Promise.withResolvers()
  const { ui, button, edit, open, click, calls } = await mount(t, {
    language: 'en',
    read() {
      if (++reads === 1) throw new Error('Read failed')
      return settings
    },
    save() {
      if (++saves === 1) throw new Error("Error invoking remote method 'myarthub:action': Error: Disk full")
      return pending.promise
    },
  })
  await open()
  assert.ok(ui.getByText('Could not load settings · Read failed'))
  assert.equal(button('Reset to maximum').disabled, true)
  await click(button('Retry'))
  edit('Max output', '4k')
  await click(button('Save'))
  assert.ok(ui.getByText('Could not save. Your edits are still here · Disk full'))
  assert.equal(ui.getByLabelText('Max output').value, '4k')
  await click(button('Save'))
  const saving = button('Saving…')
  assert.equal(saving.disabled, true)
  assert.equal(button('Cancel').disabled, true)
  assert.equal(fireEvent(ui.getByRole('dialog'), new window.Event('cancel', { cancelable: true })), false)
  await click(saving)
  fireEvent.submit(saving.form)
  assert.equal(saves, 2)
  assert.deepEqual(calls[3], calls[2])
  await act(async () => pending.resolve())
  assert.equal(ui.queryByRole('dialog'), null)
})
