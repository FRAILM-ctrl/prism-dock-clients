/** Render the shipped product slots and exercise the preload with offline native doubles. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import * as update from '../src/software-update.mjs'
import * as release from '../src/update-release.mjs'
import * as identity from '../src/product-identity.mjs'
import * as profile from '../src/profile.mjs'

const requireUI = createRequire(new URL('../../../packages/client/ui-primitives/package.json', import.meta.url))
const React = requireUI('react')
const { createRoot } = requireUI('react-dom/client')
const act = React.act ?? requireUI('react-dom/test-utils').act

for (const mode of ['site', 'key']) {
  test(mode + ' workspace uses the actual app version and a separate proxy-routed session through main.mjs', async t => {
    const root = await mkdtemp(join(tmpdir(), 'prism-entry-'))
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
    const entry = new URL('../src/main.mjs', import.meta.url)
    const compiled = await build({
      entryPoints: [fileURLToPath(entry)], bundle: false, write: false, platform: 'node', format: 'cjs',
      define: { 'import.meta.url': JSON.stringify(entry.href) },
    })
    let hooks, handler
    const routed = [], requests = []
    const app = Object.assign(new EventEmitter(), {
      isPackaged: true, getVersion: () => '0.3.5', commandLine: { hasSwitch: () => false },
      getName: () => app.name, setName(value) { app.name = value },
      getPath: () => root, setPath() {}, setAppLogsPath() {}, setAppUserModelId() {},
    })
    const runtime = { type: 'browser', platform: 'win32', arch: 'x64', env: {}, resourcesPath: root, argv: [] }
    const powerMonitor = new EventEmitter()
    const dependencies = {
      electron: { app, powerMonitor, ipcMain: { handle() {} } },
      './software-update.mjs': update, './update-release.mjs': release, './product-identity.mjs': identity,
      '../../desktop/src/main.ts': { runDesktop: value => { hooks = value } },
      './vault.mjs': { AccountVault: class {
        async load() {
          if (mode === 'site') return { userId: 7, devicePrivate: 'synthetic', origin: 'offline' }
          return { credential: 'synthetic', origin: 'offline' }
        }
      } },
      './network.mjs': { ProductNetwork: class {
        async initialize() { return this }
        fetch() { assert.fail('updates cannot use the account transport') }
        async createUpdateSession(manifest) {
          routed.push(manifest)
          assert.equal(manifest, release.manifestUrl)
          return { fetch: async (url, init) => { requests.push([url, init]); return new Response('invalid') } }
        }
      } },
      './profile.mjs': profile,
      './services.mjs': {
        createMyArtHubServices: async () => ({ context: { home: root, profile: join(root, 'profiles', 'desktop') }, onWindow() {}, onHostStopping() {} }),
      },
    }
    const resolve = id => id.startsWith('node:') ? requireUI(id) : dependencies[id] ?? {}
    new Function('require', 'process', compiled.outputFiles[0].text)(resolve, runtime)
    assert.equal(hooks.mandatoryUpdatePolicy, false)
    assert.equal(hooks.componentUpdateEntry, 'hidden')
    assert.equal(hooks.updateFeedChannel, 'prism-dock')
    await hooks.beforeStart()
    const contents = Object.assign(new EventEmitter(), {
      mainFrame: { url: 'dsh-app://app/' }, isDestroyed: () => false, send() {},
      ipc: { handle(_channel, fn) { handler = fn } },
    })
    const window = Object.assign(new EventEmitter(), {
      webContents: contents, setTitle() {}, isDestroyed: () => false, isMinimized: () => false,
      isFocused: () => true, isVisible: () => true,
    })
    hooks.onWindow(window, {})
    assert.deepEqual(requests, [])
    const call = action => handler({ sender: contents, senderFrame: contents.mainFrame }, action)
    assert.deepEqual(await call('read'), { current: '0.3.5', phase: 'idle' })
    await call('check')
    assert.deepEqual(routed, [release.manifestUrl])
    assert.equal(requests.length, 1)
    const [[url, options]] = requests
    assert.equal(url, release.manifestUrl)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers, undefined)
    assert.equal((await call('read')).phase, 'manifestFailed')
    await hooks.onHostStopping()
    window.emit('closed')
    assert.equal(powerMonitor.listenerCount('resume'), 0)
  })
}

async function load(file, ipcRenderer) {
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../src/' + file, import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'electron', '@deepseek-ai/dsh-client-ui-primitives'], loader: { '.css': 'text' },
  })
  const module = { exports: {} }
  const resolve = id => {
    if (id === 'electron') return { ipcRenderer }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {}
    return requireUI(id)
  }
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(resolve, module, module.exports)
  return module.exports
}

test('only the workspace receives parameterless software update actions and a disposable projection', async () => {
  const ipc = new EventEmitter()
  const calls = []
  ipc.invoke = async (...args) => { calls.push(args) }
  const { createWorkspaceApi, createLoginApi } = await load('preload-api.mjs', ipc)
  assert.equal(createLoginApi().softwareUpdate, undefined)
  const api = createWorkspaceApi().softwareUpdate
  for (const action of ['read', 'check', 'review', 'later', 'cancel', 'reveal']) {
    await api[action]('arbitrary path', { url: 'untrusted' })
    assert.deepEqual(calls.at(-1), ['prism:software-update', action])
  }
  const received = []
  const off = api.subscribe((...args) => received.push(args))
  ipc.emit('prism:software-update', { sender: 'private' }, { phase: 'idle' })
  off()
  ipc.emit('prism:software-update', {}, { phase: 'latest' })
  assert.deepEqual(received, [[{ phase: 'idle' }]])
})

async function render(t, language = 'zh') {
  const dom = new JSDOM('<!doctype html><body><textarea></textarea><main></main></body>', { pretendToBeVisual: true })
  const { window } = dom
  const { document } = window
  let focused = true, running = false, notify
  document.hasFocus = () => focused
  const descriptors = new Map()
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const actions = [], effects = [], slots = new Map(), dictionaries = new Map(), subscribers = new Set()
  const api = {
    read: async () => ({ phase: 'idle', current: '0.3.5' }),
    subscribe(handler) { notify = handler; return () => { notify = undefined } },
  }
  for (const key of ['check', 'later', 'review', 'cancel', 'reveal']) api[key] = async () => { actions.push(key) }
  window.myarthub = {
    softwareUpdate: api, state: async () => ({}), onState: () => () => {}, setLocale: async () => {},
  }
  const ctx = {
    effect(fn) { const off = fn(); if (typeof off === 'function') effects.push(off) },
    theme: { overrideTokens: () => () => {} }, layout: {},
    sessions: { list: {
      getSnapshot: () => ({ byId: { first: { running } } }),
      subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener) },
    } },
    locale: {
      register(name, words) { dictionaries.set(name, words); return () => dictionaries.delete(name) },
      bind: name => key => dictionaries.get(name)[language][key],
      getSnapshot: () => ({ active: language }), subscribe: () => () => {},
    },
    slots: {
      inject: (_name, register) => register(),
      register(options, component) {
        if (options.id === 'prism-software-update') slots.set(options.name, { options, component })
        return () => slots.delete(options.name)
      },
    },
  }
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => { root.unmount() })
    for (const dispose of effects.reverse()) dispose()
    dom.window.close()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    assert.equal(subscribers.size, 0)
    assert.equal(notify, undefined)
  })
  const plugin = await load('client-ui.mjs')
  plugin.apply(ctx)
  const view = name => {
    const { component, options } = slots.get(name)
    return React.createElement(component, { ...options.inject(), t: ctx.locale.bind(options.locale) })
  }
  await act(async () => {
    root.render(React.createElement(React.Fragment, null, view('settings.general.group.updates.item'), view('shell.overlay')))
  })
  return {
    document, actions,
    change: state => act(async () => { notify({ current: '0.3.5', ...state }) }),
    busy: value => act(async () => { running = value; for (const listener of subscribers) listener() }),
    focus: value => act(async () => { focused = value; window.dispatchEvent(new window.Event(value ? 'focus' : 'blur')) }),
    button: text => [...document.querySelectorAll('button')].find(item => item.textContent === text),
    notice: () => document.querySelector('.mah-update-notice'),
  }
}

test('General settings shows the product version, busy and error feedback, cancellation and install choice', async t => {
  const { document, actions, change, button } = await render(t)
  assert.match(document.body.textContent, /当前版本 0.3.5/)
  button('检查更新').click()
  await change({ phase: 'checking' })
  assert.equal(button('检查更新').disabled, true)
  await change({ phase: 'checkFailed' })
  assert.match(document.querySelector('[role=alert]').textContent, /无法检查更新/)
  await change({ phase: 'latest' })
  assert.match(document.body.textContent, /已是最新版本/)
  await change({ phase: 'downloading', percent: 43, version: '0.3.6', sizeText: '367 MiB' })
  assert.equal(document.querySelector('progress').value, 43)
  button('取消下载').click()
  await change({ phase: 'ready', version: '0.3.6', sizeText: '367 MiB' })
  assert.match(document.body.textContent, /未做 Windows 数字签名/)
  button('安装选项').click()
  assert.deepEqual(actions, ['check', 'cancel', 'reveal'])
})

test('the non-modal offer waits for input, a running chat and focus, and renders notes as inert text', async t => {
  const { document, actions, change, busy, focus, notice } = await render(t)
  const input = document.querySelector('textarea')
  input.value = '保留草稿'
  input.focus()
  await change({ phase: 'available', show: true, version: '0.3.6', notes: '<b>修复</b>', sizeText: '367 MiB' })
  assert.equal(notice(), null)
  await busy(true)
  await act(async () => { input.blur() })
  assert.equal(notice(), null)
  await focus(false)
  await busy(false)
  assert.equal(notice(), null)
  await focus(true)
  assert.equal(input.value, '保留草稿')
  assert.equal(document.activeElement, document.body)
  assert.match(notice().textContent, /0\.3\.6 · 367 MiB.*<b>修复<\/b>.*稍后/)
  assert.equal(notice().querySelector('b'), null)
  for (const button of notice().querySelectorAll('button')) button.click()
  assert.deepEqual(actions, ['later', 'review'])
})

test('English releases use the product dictionary and disable checks in development', async t => {
  const { document, change, button } = await render(t, 'en')
  await change({ phase: 'disabled' })
  assert.equal(button('Check for updates').disabled, true)
  assert.match(document.body.textContent, /Windows x64 releases only/)
})
