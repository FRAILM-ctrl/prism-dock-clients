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

const require = createRequire(import.meta.url)
import { siteIdentity } from '../src/prism-site.mjs'
const accountA = siteIdentity('https://shenqivip.com','sk-authorized-fixture-a')
const accountB = siteIdentity('https://shenqivip.com','sk-authorized-fixture-b')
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
        ['./network.mjs', 'export class ProductNetwork { async initialize(){return this} fetch(){throw new Error("unexpected request")} state(){return globalThis.__entryTest.networkState} async save(value){globalThis.__entryTest.networkSaves.push(value);return {...this.state(),pendingRestart:true}} async detect(){return [{url:"https://shenqivip.com/client-gateway/windows/health"},{url:"https://shenqivip.net/client-gateway/windows/health"}]} }'],
        ['./prism-catalog.mjs', 'export async function fetchLoginCatalog(){return {models:[]}}'],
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

async function loginEntry(signIn, fileSystem = fs, version = '0.2.0') {
  const root = await fs.mkdtemp(join(tmpdir(), 'myarthub-login-controller-'))
  const loaded = Promise.withResolvers()
  const handlers = new Map(), serviceAccounts = [], externalUrls = [], windows = []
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
      this.options=options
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
    signIn,
    networkState:{mode:'auto',activeSource:'system',hasPassword:false,pendingRestart:false},networkSaves:[],
    createServices: async ({ account }) => {
      serviceAccounts.push(account)
      return { context: { home: join(root, 'dsh-home') } }
    },
  }
  const electron = {
    app: {
      isPackaged: true, commandLine:{hasSwitch:()=>true}, setAppUserModelId(){}, on(){}, setName() {}, setPath() {}, setAppLogsPath() {}, getPath: () => root,
      getLocale: () => 'zh-CN', getVersion: () => version, quit: () => { quits++ },
    },
    BrowserWindow: LoginWindow, safeStorage: protection,
    shell: { openExternal: async url => { externalUrls.push(url) } },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  }
  vm.runInNewContext(compiled.outputFiles[0].text, {
    require: name => name === 'electron' ? electron
      : name === 'undici' ? { fetch: () => { throw new Error('unexpected refresh') } }
      : name === 'node:fs/promises' ? fileSystem : require(name),
    __entryTest: boundary, process: { ...process, resourcesPath:root, env: { ...process.env } }, URL, Buffer, console, AbortController, AbortSignal, setTimeout, clearTimeout,
  }, { filename: 'myarthub-main-login.cjs' })
  const startup = boundary.distribution.beforeStart()
  void startup.catch(() => {})
  await loaded.promise
  const loginOwner=owner
  return {
    root, protection, startup, serviceAccounts, externalUrls, windows, distribution: boundary.distribution,
    networkSaves:boundary.networkSaves,
    networkAction:(window,input,frame=window.webContents.mainFrame)=>handlers.get('myarthub:network')({sender:window.webContents,senderFrame:frame},input),
    openLink: url => openWindow({ url }),
    close: () => loginOwner.destroy(),
    get quits() { return quits },
    invoke: (email, action = 'login') => handlers.get('myarthub:action')({
      sender: loginOwner.webContents, senderFrame: loginOwner.webContents.mainFrame,
    }, { action, value: { origin: accountA.origin, key: email } }),
    vault: new AccountVault(join(root, 'account.enc'), protection),
  }
}

for (const [version, channel] of [['0.3.3', 'prism-dock'], ['0.3.3-beta.1', 'prism-dock']]) {
  test(`the ${version} main entry selects the ${channel} update feed at runtime`, async () => {
    const entry = await loginEntry(async () => accountA, fs, version)
    try {
      assert.equal(entry.distribution.updateFeedChannel, channel)
      await entry.invoke('a')
      await entry.startup
    } finally { entry.close() }
  })
}

test('network IPC is available before login and confined to owned top-level settings', async () => {
  const entry=await loginEntry(async()=>accountA)
  void entry.startup.catch(()=>{})
  try {
    const login=entry.windows[0]
    await assert.rejects(entry.networkAction(login,{action:'read'}),/来源/)
    await assert.rejects(entry.networkAction(login,{action:'open'},{url:login.webContents.mainFrame.url}),/来源/)
    await entry.networkAction(login,{action:'open'})
    const settings=entry.windows[1]
    assert.equal(settings.options.webPreferences.sandbox,true)
    assert.equal((await entry.networkAction(settings,{action:'read'})).activeSource,'system')
    const saved=await entry.networkAction(settings,{action:'save',value:{mode:'direct'}})
    assert.equal(saved.pendingRestart,true)
    assert.equal(saved.activeSource,'system')
    assert.equal(entry.networkSaves.length,1)
    const detected=await entry.networkAction(settings,{action:'detect',url:'https://attacker.invalid/'})
    assert.deepEqual(Array.from(detected,item=>item.url),['https://shenqivip.com/client-gateway/windows/health','https://shenqivip.net/client-gateway/windows/health'])
    await assert.rejects(entry.networkAction(settings,{action:'fetch',url:'https://attacker.invalid/'}),/操作/)
    settings.webContents.mainFrame.url='https://myarthub.top/'
    await assert.rejects(entry.networkAction(settings,{action:'read'}),/来源/)
    assert.equal(entry.serviceAccounts.length,0)
  } finally {entry.close()}
})

test('homepage and registration links open in the default browser and leave the login window usable', async () => {
  const entry = await loginEntry(async () => accountA)
  const destinations = ['https://shenqivip.com/', 'https://shenqivip.com/register']
  try {
    for (const url of destinations) assert.equal(entry.openLink(url).action, 'deny')
    assert.deepEqual(entry.externalUrls, destinations)
    assert.equal(entry.quits, 0)
    assert.equal((await entry.invoke(undefined, 'state')).account, null)
    await entry.invoke('a')
    await entry.startup
    assert.deepEqual(entry.serviceAccounts, [accountA])
  } finally {
    entry.close()
  }
})

test('the main-process login controller rejects a concurrent account and starts the account actually saved', async () => {
  const authentication = Promise.withResolvers()
  const entry = await loginEntry(async (_origin, email) => email === 'a' ? authentication.promise : accountB)
  const first = entry.invoke('a')
  try {
    await assert.rejects(entry.invoke('b'), /正在登录|登录.*进行/)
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

test('closing the owning login window during authentication prevents saving or starting the account', async () => {
  const authentication = Promise.withResolvers()
  const entry = await loginEntry(async () => authentication.promise)
  const login = entry.invoke('a')
  entry.close()
  authentication.resolve(accountA)
  await assert.rejects(login, /登录窗口.*关闭|登录.*取消|已取消登录/)
  assert.equal(entry.quits, 1)
  assert.equal(await entry.vault.load(), null)
  assert.deepEqual(entry.serviceAccounts, [])
})

test('closing the owning login window during credential persistence prevents workspace startup', async () => {
  const saving = Promise.withResolvers(), finishSave = Promise.withResolvers()
  const entry = await loginEntry(async () => accountA, {
    ...fs,
    rename: async (...args) => { saving.resolve(); await finishSave.promise; return fs.rename(...args) },
  })
  const login = entry.invoke('a')
  await saving.promise
  entry.close()
  finishSave.resolve()
  await assert.rejects(login, /登录窗口.*关闭|登录.*取消|已取消登录/)
  assert.equal(entry.quits, 1)
  assert.deepEqual(entry.serviceAccounts, [])
})

for (const failure of ['authentication', 'persistence']) {
  test(`a failed ${failure} releases the login controller for a new attempt`, async () => {
    let attempts = 0
    const entry = await loginEntry(async () => {
      if (++attempts === 1 && failure === 'authentication') throw new Error('fixture authentication failed')
      return accountA
    })
    entry.protection.isEncryptionAvailable = () => failure !== 'persistence'
    await assert.rejects(entry.invoke('a'), failure === 'authentication' ? /fixture authentication failed/ : /系统保护存储不可用/)
    assert.equal(await entry.vault.load(), null)
    assert.deepEqual(entry.serviceAccounts, [])
    entry.protection.isEncryptionAvailable = () => true
    await entry.invoke('a')
    await entry.startup
    assert.deepEqual(await entry.vault.load(), accountA)
    assert.deepEqual(entry.serviceAccounts, [accountA])
  })
}
