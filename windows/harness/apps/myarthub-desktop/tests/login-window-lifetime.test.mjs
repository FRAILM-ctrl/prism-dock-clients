import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const shell = `
import assert from 'node:assert/strict'
import { app, BrowserWindow } from 'electron'
export function runDesktop(distribution) {
  void app.whenReady().then(async () => {
    let login
    app.once('browser-window-created', (_event, window) => {
      login = window
      window.webContents.once('did-finish-load', () => {
        void window.webContents.executeJavaScript("globalThis.myarthub.login('https://shenqivip.com', 'sk-local-test-fixture')")
          .catch(error => { console.error(error); app.exit(1) })
      })
    })
    await distribution.beforeStart()
    // The real shell performs asynchronous setup before allocating its workspace window.
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(BrowserWindow.getAllWindows().length, 1, 'login must survive the asynchronous shell handoff')
    assert.equal(login.isDestroyed(), false)
    const workspace = new BrowserWindow({ show: false })
    distribution.onWindow(workspace, {})
    assert.equal(login.isDestroyed(), true)
    assert.deepEqual(BrowserWindow.getAllWindows(), [workspace])
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(workspace.isDestroyed(), false)
    console.log('login-window-lifetime: passed')
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
}
`

test('real Electron keeps a window alive between product sign-in and the official workspace handoff', { timeout: 45000 }, async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'myarthub-login-window-'))
  const root = join(fixture, 'lib')
  await mkdir(root)
  await mkdir(join(fixture, 'resources'))
  for (const name of ['icon.ico', 'icon.png']) {
    await copyFile(new URL('../resources/' + name, import.meta.url), join(fixture, 'resources', name))
  }
  const profile = join(fixture, 'profile')
  const entry = join(root, 'entry.mjs')
  await mkdir(profile)
  await build({
    entryPoints: [fileURLToPath(new URL('../src/main.mjs', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', outfile: entry, external: ['electron'], logLevel: 'silent',
    plugins: [{
      name: 'login-window-boundaries',
      setup(builder) {
        const boundaries = new Map([
          ['../../desktop/src/main.ts', shell],
          ['./prism-catalog.mjs', 'export async function fetchLoginCatalog() { return {models:[]} }'],
          ['./sign-in.mjs', `export async function signIn() { return {
            origin:'https://shenqivip.com',credential: 'sk-local-test-fixture', account: { id: 'fixture-account' }
          } }`],
          ['./services.mjs', `export async function createMyArtHubServices() { return {
            context: { home: 'fixture-home' }, onWindow() {}
          } }`],
          ['undici', `export function fetch() { throw new Error('No network requests are allowed') }`],
        ])
        builder.onResolve({ filter: /.*/ }, args => boundaries.has(args.path)
          ? { path: args.path, namespace: 'login-window-boundary' } : undefined)
        builder.onLoad({ filter: /.*/, namespace: 'login-window-boundary' }, args => ({
          contents: boundaries.get(args.path), loader: 'js',
        }))
      },
    }],
  })
  await build({
    entryPoints: [fileURLToPath(new URL('../src/login-preload.mjs', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', outfile: join(root, 'login-preload.cjs'),
    external: ['electron'], logLevel: 'silent',
  })
  await copyFile(new URL('../src/index.html', import.meta.url), join(root, 'index.html'))
  const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, DSH_HOME: join(profile,'home') }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), [
    fileURLToPath(new URL('./fixtures/login-window-lifetime.mjs', import.meta.url)), entry, profile, '--user-data-dir=' + profile, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
  ], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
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
