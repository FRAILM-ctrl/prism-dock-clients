import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { AccountVault } from '../src/vault.mjs'
import { resolveAccountContext } from '../src/account-paths.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { signIn } from '../src/sign-in.mjs'
import metadata from '../package.json' with { type: 'json' }

const require = createRequire(import.meta.url)
const accountA = siteIdentity(sites[0], 'sk-authorized-fixture-a')
const accountB = siteIdentity(sites[0], 'sk-authorized-fixture-b')
const healthTargets = sites.map(site => site + '/client-gateway/windows/health')
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/main.mjs', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron', 'undici'],
  define: { 'import.meta.url': JSON.stringify(new URL('../src/main.mjs', import.meta.url).href) },
  logLevel: 'silent',
  plugins: [{
    name: 'login-entry-boundaries',
    setup(builder) {
      const boundaries = new Map([
        ['../../desktop/src/main.ts', 'export const runDesktop = value => globalThis.__entryTest.distribution = value'],
        ['../../desktop/src/welcome-window.ts', 'export const welcomeWindowOptions = () => ({ webPreferences: {} })'],
        ['../../desktop/src/locale.ts', 'export const resolveDesktopLocale = value => value'],
        ['./chromium-fetch.mjs', `
          export const resolveProxyWithDeadline = async () => 'DIRECT'
          export const chromiumFetch = (_net, jar, url, options) => globalThis.__entryTest.fetch(jar, url, options)
        `],
        ['./sign-in.mjs', 'export const signIn = (...args) => globalThis.__entryTest.signIn(...args)'],
        ['./services.mjs', 'export const createMyArtHubServices = (...args) => globalThis.__entryTest.createServices(...args)'],
      ])
      builder.onResolve({ filter: /.*/ }, args => boundaries.has(args.path)
        ? { path: args.path, namespace: 'login-entry-boundary' } : undefined)
      builder.onLoad({ filter: /.*/, namespace: 'login-entry-boundary' }, args => ({
        contents: boundaries.get(args.path), loader: 'js',
      }))
    },
  }],
})

async function loginEntry(t, authenticate = signIn, fileSystem = fs, version = metadata.version, recovery, profileContent) {
  const temp = await fs.mkdtempDisposable(join(tmpdir(), 'prism-login-controller-'))
  t.after(() => temp.remove())
  const root = temp.path
  const loaded = Promise.withResolvers()
  const quit = Promise.withResolvers(), prompts = []
  const handlers = new Map(), serviceAccounts = [], externalUrls = [], windows = [], requests = []
  let owner, openWindow, quits = 0
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value).map(byte => byte ^ 0x55),
    decryptString: bytes => Buffer.from(bytes).map(byte => byte ^ 0x55).toString(),
  }
  class LoginWindow extends EventEmitter {
    constructor(options) {
      super()
      owner = this
      windows.push(this)
      this.options = options
      this.destroyed = false
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' }, setWindowOpenHandler(handler) { openWindow = handler },
      })
    }
    isDestroyed() { return this.destroyed }
    loadFile(filename) {
      this.webContents.mainFrame.url = pathToFileURL(filename).href
      loaded.resolve()
      return Promise.resolve()
    }
    show() {}
    focus() {}
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const boundary = {
    signIn: authenticate,
    fetch(jar, url, options) {
      requests.push({ url, mode: jar.mode, options })
      if (healthTargets.includes(url)) return new Response(null, { status: 204 })
      if (url === accountA.origin + '/client-gateway/windows/v1/models') {
        return Response.json({ data: [{ id: 'gpt-4o', supported_endpoint_types: ['openai'] }] })
      }
      throw new Error('Unexpected request')
    },
    createServices: async ({ account, catalog, studioPayload, onCatalogUnavailable }) => {
      const context = resolveAccountContext(root, account.account.id)
      if (recovery && !catalog) {
        assert.equal(boundary.distribution.home, context.home)
        assert.equal(boundary.distribution.settingsDirectory, context.directory)
        assert.equal(boundary.distribution.partition, context.partition)
        if (!await onCatalogUnavailable()) return null
      } else {
        assert.equal(catalog.defaults.text, 'gpt-4o')
        assert.equal(studioPayload.data[0].id, 'gpt-4o')
      }
      serviceAccounts.push(account)
      return { context, onWindow() {}, async onHostStopping() { boundary.stopped = true } }
    },
  }
  const electron = {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true, commandLine: { hasSwitch: () => false }, setAppUserModelId() {},
      setName(name) { this.name = name }, getName() { return this.name },
      setPath() {}, setAppLogsPath() {}, getPath: () => root,
      getLocale: () => 'zh-CN', getVersion: () => version, quit: () => { quits++; quit.resolve() },
    }),
    dialog: { async showMessageBox(options) {
      prompts.push(options)
      const choice = recovery?.shift()
      const response = choice === 'close' ? options.cancelId : options.buttons.indexOf(choice)
      assert.ok(response >= 0, 'unexpected startup prompt')
      return { response }
    } },
    BrowserWindow: LoginWindow, safeStorage: protection, powerMonitor: new EventEmitter(),
    session: {
      fromPartition: () => ({
        async setProxy({ mode }) { this.mode = mode },
        setPermissionRequestHandler() {}, closeAllConnections() {}, clearAuthCache() {}, clearStorageData() {},
      }),
    },
    shell: { openExternal: async url => { externalUrls.push(url) } },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  }
  vm.runInNewContext(compiled.outputFiles[0].text, {
    require: name => name === 'electron' ? electron
      : name === 'undici' ? { fetch: () => { throw new Error('unexpected refresh') } }
      : name === 'node:fs/promises' ? fileSystem : require(name),
    __entryTest: boundary, process: { platform: 'win32', arch: 'x64', type: 'browser', argv: [], resourcesPath: root, env: {} },
    URL, Buffer, console, AbortController, AbortSignal, TextDecoder, Headers, performance, setTimeout, clearTimeout,
  }, { filename: 'myarthub-main-login.cjs' })
  const vault = new AccountVault(join(root, 'account.enc'), protection)
  if (recovery) await vault.save(accountA)
  const profile = resolveAccountContext(root, accountA.account.id).profile
  if (profileContent !== undefined) {
    await fs.mkdir(profile, { recursive: true })
    await fs.writeFile(join(profile, 'package.json'), profileContent)
    await fs.writeFile(join(profile, 'cordis.patch.yml'), 'fixture: keep\n')
  }
  const startup = boundary.distribution.beforeStart()
  await Promise.race([loaded.promise, startup, quit.promise])
  const loginOwner = owner
  return {
    root, protection, startup, serviceAccounts, externalUrls, windows, distribution: boundary.distribution,
    requests, prompts, profile, get stopped() { return boundary.stopped },
    startupListeners: () => electron.app.listenerCount('window-all-closed'),
    networkAction:(window,input,frame=window.webContents.mainFrame)=>handlers.get('myarthub:network')({sender:window.webContents,senderFrame:frame},input),
    openLink: url => openWindow({ url }),
    close: () => loginOwner.destroy(),
    get quits() { return quits },
    invoke: (key = accountA.credential, action = 'login') => handlers.get('myarthub:action')({
      sender: loginOwner.webContents, senderFrame: loginOwner.webContents.mainFrame,
    }, { action, value: { origin: accountA.origin, key } }),
    vault,
  }
}

test('a truncated profile requires explicit consent before handing off to the official initializer', async t => {
  const text = '{"private":true,"dependencies":{'
  const entry = await loginEntry(t, signIn, fs, metadata.version, ['重新读取', '备份并恢复'], text)
  await entry.startup
  assert.equal(entry.prompts.length, 2)
  const prompt = entry.prompts[1]
  assert.equal(prompt.defaultId, prompt.cancelId)
  assert.equal(prompt.buttons[prompt.cancelId], '退出应用')
  assert.equal(entry.quits, 0)
  assert.equal(entry.stopped, undefined)
  const backup = (await fs.readdir(entry.profile)).find(name => name.startsWith('.myarthub-profile-backup-'))
  assert.ok(backup)
  assert.equal(await fs.readFile(join(entry.profile, backup, 'package.json'), 'utf8'), text)
  await assert.rejects(fs.stat(join(entry.profile, 'package.json')), { code: 'ENOENT' })
  assert.equal(await fs.readFile(join(entry.profile, 'cordis.patch.yml'), 'utf8'), 'fixture: keep\n')
  assert.deepEqual(await entry.vault.load(), accountA)
})

for (const [reason, original] of [['cancelled', '{"paused":'], ['invalid', '{bad-metadata}']]) {
  test('profile repair ' + reason + ': preserve the file and stop before loading the workspace', async t => {
    const entry = await loginEntry(t, signIn, fs, metadata.version, ['重新读取', 'close'], original)
    assert.equal(entry.prompts.length, 2)
    assert.equal(entry.quits, 1)
    assert.equal(entry.stopped, true)
    assert.equal(entry.startupListeners(), 0)
    assert.equal(entry.prompts[1].type, reason === 'invalid' ? 'error' : 'warning')
    assert.ok(!JSON.stringify(entry.prompts).includes(original))
    assert.equal(await fs.readFile(join(entry.profile, 'package.json'), 'utf8'), original)
    assert.deepEqual(await entry.vault.load(), accountA)
  })
}

test('stored login can open network settings and retry without signing out or exposing account data', async t => {
  const entry = await loginEntry(t, signIn, fs, metadata.version, ['网络设置', '重新读取'])
  const [settings] = entry.windows
  assert.match(settings.webContents.mainFrame.url, /network\.html$/)
  assert.equal((await entry.networkAction(settings, { action: 'read' })).activeSource, 'system')
  await entry.networkAction(settings, { action: 'save', value: { mode: 'direct' } })
  assert.equal(entry.prompts.length, 1)
  settings.destroy()
  await entry.startup
  // Electron can emit window-all-closed *after* the awaited closed handler,
  // while the model retry or Host is still starting with no visible window.
  assert.equal(entry.startupListeners(), 1)
  assert.equal(entry.prompts.length, 2)
  assert.match(entry.prompts[1].detail, /下次启动/)
  assert.equal(JSON.stringify(entry.prompts).includes(accountA.credential), false)
  assert.deepEqual(entry.serviceAccounts.map(value => value.account.id), [accountA.account.id])
  assert.deepEqual(await entry.vault.load(), accountA)
  assert.equal(entry.quits, 0)
})

test('only explicit sign-in switches the startup account and its profile after catalog failure', async t => {
  const entry = await loginEntry(t, signIn, fs, metadata.version, ['重新登录'])
  assert.deepEqual(await entry.vault.load(), accountA)
  const state = await entry.invoke(undefined, 'state')
  assert.equal(state.account, null)
  assert.equal(JSON.stringify(state).includes(accountA.credential), false)
  await entry.invoke(accountB.credential)
  await entry.startup
  assert.deepEqual(entry.serviceAccounts, [accountB])
  assert.equal(entry.distribution.home, resolveAccountContext(entry.root, accountB.account.id).home)
  assert.deepEqual(await entry.vault.load(), accountB)
})

test('closing the recovery prompt keeps the original login for the next launch', async t => {
  const entry = await loginEntry(t, signIn, fs, metadata.version, ['close'])
  assert.equal(entry.quits, 1)
  assert.deepEqual(entry.serviceAccounts, [])
  assert.deepEqual(await entry.vault.load(), accountA)
})

test('cancelling replacement during the protected save restores the previous login', async t => {
  const saving = Promise.withResolvers(), release = Promise.withResolvers()
  const entry = await loginEntry(t, signIn, {
    ...fs,
    async rename(...args) { saving.resolve(); await release.promise; await fs.rename(...args) },
  }, metadata.version, ['重新登录'])
  const replacing = entry.invoke(accountB.credential)
  try {
    await Promise.race([saving.promise, replacing])
    await entry.invoke(undefined, 'cancel-login')
  } finally { release.resolve() }
  await assert.rejects(replacing, /已取消登录/)
  assert.deepEqual(entry.serviceAccounts, [])
  assert.deepEqual(await entry.vault.load(), accountA)
  entry.close()
})

for (const [version, phase] of [[metadata.version, 'idle'], [metadata.version + '-beta.1', 'disabled']]) {
  test(`the ${version} Windows entry keeps Prism Dock's feed and starts optional updates in ${phase}`, async t => {
    const entry = await loginEntry(t, signIn, fs, version)
    const ipc = new Map()
    const workspace = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, setTitle() {},
      webContents: Object.assign(new EventEmitter(), {
        ipc: { handle: (name, handler) => ipc.set(name, handler) },
        mainFrame: { url: 'dsh-app://app/' }, isDestroyed: () => false,
      }),
    })
    try {
      assert.equal(entry.distribution.updateFeedChannel, 'prism-dock')
      assert.equal(entry.distribution.mandatoryUpdatePolicy, false)
      assert.equal(entry.distribution.componentUpdateEntry, 'hidden')
      assert.deepEqual((await entry.invoke()).account, accountA.account)
      await entry.startup
      entry.distribution.onWindow(workspace, {})
      const sender = workspace.webContents
      const state = await ipc.get('prism:software-update')({ sender, senderFrame: sender.mainFrame }, 'read')
      assert.equal(state.current, version)
      assert.equal(state.phase, phase)
      assert.equal(entry.quits, 0)
      assert.deepEqual(entry.requests.map(request => request.url), [accountA.origin + '/client-gateway/windows/v1/models'])
      assert.equal(entry.requests[0].options.headers.authorization, 'Bearer ' + accountA.credential)
    } finally {
      workspace.emit('closed')
      if (entry.serviceAccounts.length) await entry.distribution.onHostStopping()
    }
  })
}

test('network IPC is available before login and confined to owned top-level settings', async t => {
  const rename = t.mock.fn(fs.rename)
  const entry = await loginEntry(t, signIn, { ...fs, rename })
  try {
    const login = entry.windows[0]
    await assert.rejects(entry.networkAction(login, { action: 'read' }), /来源/)
    await assert.rejects(entry.networkAction(login, { action: 'open' }, { url: login.webContents.mainFrame.url }), /来源/)
    await entry.networkAction(login, { action: 'open' })
    const settings = entry.windows[1]
    assert.equal(settings.options.webPreferences.sandbox, true)
    assert.equal((await entry.networkAction(settings, { action: 'read' })).activeSource, 'system')
    const saved = await entry.networkAction(settings, { action: 'save', value: { mode: 'direct' } })
    assert.equal(saved.pendingRestart, true)
    assert.equal(saved.activeSource, 'system')
    const path = join(entry.root, 'network.json')
    assert.equal(JSON.parse(await fs.readFile(path, 'utf8')).mode, 'direct')
    assert.equal(entry.requests.length, 0)
    const detected = await entry.networkAction(settings, { action: 'detect', value: { mode: 'direct' }, url: 'https://attacker.invalid/' })
    assert.deepEqual(Array.from(detected, item => item.url), healthTargets)
    assert.ok(detected.every(item => item.ok && item.status === 204 && item.source === 'direct'))
    assert.deepEqual(entry.requests.map(item => item.url).sort(), [...healthTargets].sort())
    assert.ok(entry.requests.every(item => item.mode === 'direct'))
    assert.deepEqual(rename.mock.calls.map(call => call.arguments[1]), [path])
    await assert.rejects(entry.networkAction(settings, { action: 'fetch', url: 'https://attacker.invalid/' }), /操作/)
    settings.webContents.mainFrame.url = sites[0] + '/'
    await assert.rejects(entry.networkAction(settings, { action: 'read' }), /来源/)
    assert.equal(entry.serviceAccounts.length, 0)
  } finally { entry.close() }
})

test('only site home, keys and registration links open externally and leave the login window usable', async t => {
  const entry = await loginEntry(t)
  const destinations = sites.flatMap(site => [site + '/', site + '/keys', site + '/register'])
  try {
    for (const url of ['https://attacker.invalid/', sites[0] + '/keys?extra=1']) assert.equal(entry.openLink(url).action, 'deny')
    for (const url of destinations) assert.equal(entry.openLink(url).action, 'deny')
    assert.deepEqual(entry.externalUrls, destinations)
    assert.equal(entry.quits, 0)
    assert.equal((await entry.invoke(undefined, 'state')).account, null)
    await entry.invoke()
    await entry.startup
    assert.deepEqual(entry.serviceAccounts, [accountA])
  } finally {
    entry.close()
  }
})

test('the main-process login controller rejects a concurrent account and starts the account actually saved', async t => {
  const authentication = Promise.withResolvers()
  const entry = await loginEntry(t, async (_origin, key) => key === accountA.credential ? authentication.promise : accountB)
  const first = entry.invoke()
  try {
    await assert.rejects(entry.invoke(accountB.credential), /正在登录|登录.*进行/)
    assert.equal((await entry.invoke(undefined, 'state')).account, null)
    authentication.resolve(accountA)
    await first
    await entry.startup
    assert.deepEqual(await entry.vault.load(), accountA)
    assert.deepEqual(entry.serviceAccounts, [accountA])
  } finally {
    authentication.resolve(accountA)
    await Promise.allSettled([first, entry.startup])
  }
})

test('closing the owning login window during authentication prevents saving or starting the account', async t => {
  const authentication = Promise.withResolvers()
  const entry = await loginEntry(t, async () => authentication.promise)
  const login = entry.invoke()
  entry.close()
  authentication.resolve(accountA)
  await assert.rejects(login, /登录窗口.*关闭|登录.*取消|已取消登录/)
  assert.equal(entry.quits, 1)
  assert.equal(await entry.vault.load(), null)
  assert.deepEqual(entry.serviceAccounts, [])
})

test('closing the owning login window during credential persistence prevents workspace startup', async t => {
  const saving = Promise.withResolvers(), finishSave = Promise.withResolvers()
  const entry = await loginEntry(t, async () => accountA, {
    ...fs,
    rename: async (...args) => { saving.resolve(); await finishSave.promise; return fs.rename(...args) },
  })
  const login = entry.invoke()
  await Promise.race([saving.promise, login])
  entry.close()
  finishSave.resolve()
  await assert.rejects(login, /登录窗口.*关闭|登录.*取消|已取消登录/)
  assert.equal(entry.quits, 1)
  assert.equal(await entry.vault.load(), null)
  assert.deepEqual(entry.serviceAccounts, [])
})

for (const failure of ['authentication', 'persistence']) {
  test(`a failed ${failure} releases the login controller for a new attempt`, async t => {
    let attempts = 0
    const entry = await loginEntry(t, async () => {
      if (++attempts === 1 && failure === 'authentication') throw new Error('fixture authentication failed')
      return accountA
    })
    entry.protection.isEncryptionAvailable = () => failure !== 'persistence'
    await assert.rejects(entry.invoke(), failure === 'authentication' ? /fixture authentication failed/ : /系统保护存储不可用/)
    assert.equal(await entry.vault.load(), null)
    assert.deepEqual(entry.serviceAccounts, [])
    entry.protection.isEncryptionAvailable = () => true
    await entry.invoke()
    await entry.startup
    assert.deepEqual(await entry.vault.load(), accountA)
    assert.deepEqual(entry.serviceAccounts, [accountA])
  })
}
