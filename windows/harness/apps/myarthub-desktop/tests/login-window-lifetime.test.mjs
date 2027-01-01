import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, copyFile, mkdir, mkdtempDisposable, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const main = fileURLToPath(new URL('../src/main.mjs', import.meta.url))

// Loading electron's npm entry can invoke its installer when dist is absent.
async function localElectron() {
  const dist = process.env.ELECTRON_OVERRIDE_DIST_PATH || join(dirname(require.resolve('electron')), 'dist')
  assert.ok(isAbsolute(dist), 'ELECTRON_OVERRIDE_DIST_PATH must be absolute')
  const executable = { win32: 'electron.exe', linux: 'electron', darwin: 'Electron.app/Contents/MacOS/Electron' }
  const binary = join(dist, executable[process.platform])
  await access(binary)
  return binary
}

const isolatedElectron = `
import assert from 'node:assert/strict'
import { BrowserWindow as NativeWindow } from 'electron'
export { app, ipcMain, powerMonitor } from 'electron'
export const session = {}
export const shell = { openExternal: () => assert.fail('External navigation is forbidden') }
export const dialog = { showMessageBox: () => assert.fail('Native prompts are forbidden') }
export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: () => Buffer.from('fixture-only'),
  decryptString: () => assert.fail('Login must start with an empty profile'),
}
export function BrowserWindow(options) {
  assert.equal(options.show, false)
  const owner = new NativeWindow({ ...options, show: false, focusable: false, skipTaskbar: true })
  owner.show = () => { owner.showRequested = true }
  owner.focus = () => assert.fail('The hidden login must not take focus')
  return owner
}
`

const shell = `
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
export function runDesktop(distribution) {
  void app.whenReady().then(async () => {
    assert.equal(app.isPackaged, false)
    assert.equal(resolve(app.getPath('userData')), resolve(process.argv[3]))
    const blocked = []
    session.defaultSession.webRequest.onBeforeRequest((request, reply) => {
      const allowed = request.url.startsWith('file:') || request.url === 'about:blank'
      if (!allowed) blocked.push(request.resourceType)
      reply({ cancel: !allowed })
    })
    const signedIn = Promise.withResolvers()
    let login
    app.once('browser-window-created', (_event, window) => {
      login = window
      window.webContents.once('preload-error', (_event, _path, error) => signedIn.reject(error))
      window.webContents.once('did-finish-load', () => {
        signedIn.resolve(window.webContents.executeJavaScript("globalThis.myarthub.login('https://shenqivip.com', 'sk-local-test-fixture')"))
      })
    })
    const [, result] = await Promise.all([distribution.beforeStart(), signedIn.promise])
    assert.match(result.account.id, /^key:[a-f0-9]{64}$/)
    assert.equal(result.credential, undefined)
    assert.equal(login.showRequested, true)
    assert.equal(login.isVisible(), false)
    // The real shell performs asynchronous setup before allocating its workspace window.
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(BrowserWindow.getAllWindows().length, 1, 'login must survive the asynchronous shell handoff')
    assert.equal(login.isDestroyed(), false)
    const workspace = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true })
    distribution.onWindow(workspace, {})
    assert.equal(login.isDestroyed(), true)
    assert.deepEqual(BrowserWindow.getAllWindows(), [workspace])
    await workspace.loadURL('about:blank')
    assert.equal(workspace.isDestroyed(), false)
    assert.equal(workspace.isVisible(), false)
    assert.deepEqual(blocked, [])
    console.log('login-window-lifetime: passed')
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
}
`

test('real Electron keeps a window alive between product sign-in and the official workspace handoff', { timeout: 45000 }, async t => {
  const executable = await localElectron()
  const temp = await mkdtempDisposable(join(tmpdir(), 'prism-login-window-'))
  t.after(() => temp.remove())
  const fixture = temp.path
  const root = join(fixture, 'lib')
  await mkdir(root)
  await mkdir(join(fixture, 'resources'))
  for (const name of ['icon.ico', 'icon.png']) {
    await copyFile(new URL('../resources/' + name, import.meta.url), join(fixture, 'resources', name))
  }
  const profile = join(fixture, 'profile')
  const entry = join(root, 'entry.mjs')
  await mkdir(profile)
  const { metafile } = await build({
    entryPoints: [main], metafile: true,
    bundle: true, platform: 'node', format: 'esm', outfile: entry, external: ['electron'], logLevel: 'silent',
    // Match the production ESM entry for the account profile's CommonJS YAML dependency.
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    plugins: [{
      name: 'login-window-boundaries',
      setup(builder) {
        const boundaries = new Map([
          ['../../desktop/src/main.ts', shell],
          ['isolated-electron', isolatedElectron],
          ['./network.mjs', `
            import assert from 'node:assert/strict'
            export class ProductNetwork {
              async initialize() { return this }
              async fetch(url, options) {
                assert.equal(url, 'https://shenqivip.com/client-gateway/windows/v1/models')
                assert.equal(options.method, 'GET')
                assert.equal(options.headers.authorization, 'Bearer sk-local-test-fixture')
                return Response.json({ data: [{ id: 'gpt-4o', supported_endpoint_types: ['openai'] }] })
              }
            }
          `],
          ['./services.mjs', `
            import assert from 'node:assert/strict'
            export async function createMyArtHubServices({ account, catalog }) {
              assert.equal(account.credential, 'sk-local-test-fixture')
              assert.equal(catalog.defaults.text, 'gpt-4o')
              return { context: { home: process.env.DSH_HOME, profile: process.env.DSH_HOME + '/profiles/desktop' }, onWindow() {} }
            }
          `],
          ['undici', `export function fetch() { throw new Error('No network requests are allowed') }`],
        ])
        builder.onResolve({ filter: /^electron$/ }, args => args.importer === main
          ? { path: 'isolated-electron', namespace: 'login-window-boundary' } : undefined)
        builder.onResolve({ filter: /.*/ }, args => boundaries.has(args.path)
          ? { path: args.path, namespace: 'login-window-boundary' } : undefined)
        builder.onLoad({ filter: /.*/, namespace: 'login-window-boundary' }, args => ({
          contents: boundaries.get(args.path), loader: 'js',
        }))
      },
    }],
  })
  for (const boundary of ['isolated-electron', '../../desktop/src/main.ts', './network.mjs', './services.mjs']) {
    assert.ok(Object.hasOwn(metafile.inputs, 'login-window-boundary:' + boundary), 'Missing test isolation for ' + boundary)
  }
  await build({
    entryPoints: [fileURLToPath(new URL('../src/login-preload.mjs', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', outfile: join(root, 'login-preload.cjs'),
    external: ['electron'], logLevel: 'silent',
  })
  await copyFile(new URL('../src/index.html', import.meta.url), join(root, 'index.html'))
  const env = {
    SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, DISPLAY: process.env.DISPLAY,
    HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, DSH_HOME: join(profile, 'home'),
    TEMP: fixture, TMP: fixture, TMPDIR: fixture, NODE_ENV: 'test', CI: '1',
  }
  assert.deepEqual(await readdir(profile), [])
  const child = spawn(executable, [
    fileURLToPath(new URL('./fixtures/login-window-lifetime.mjs', import.meta.url)), entry, profile,
    '--user-data-dir=' + profile, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
    '--no-proxy-server', '--disable-component-update', '--dns-prefetch-disable', '--disable-sync',
  ], { cwd: fixture, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  const deadline = setTimeout(() => child.kill(), 30000)
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
    assert.equal(code, 0, output)
    assert.match(output, /login-window-lifetime: passed/, 'Electron exited before the workspace handoff:\n' + output)
  } finally {
    clearTimeout(deadline)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      await new Promise(resolve => child.once('close', resolve))
    }
  }
})
