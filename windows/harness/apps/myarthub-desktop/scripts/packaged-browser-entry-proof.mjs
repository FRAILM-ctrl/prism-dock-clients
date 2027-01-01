/** Exercise shipped Host slots and the shipped preload without customer state or remote requests. */
import { app, BrowserWindow, ipcMain } from 'electron'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mergeProfile, ensureOwnedPluginLink } from '../src/profile.mjs'

app.disableHardwareAcceleration()
const directory = resolve(process.argv[2])
const output = resolve(process.argv[3])
const errors = [], consoleMessages = [], calls = [], blockedRequests = []
let child, window, hostUrl, stopping = false, step = 'prepare', initialized = 0
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const wait = async (predicate, label, milliseconds = 20000) => {
  const started = Date.now()
  while (Date.now() - started < milliseconds) {
    if (errors.length) throw new Error(errors.join('\n'))
    const value = await predicate()
    if (value) return value
    await pause(100)
  }
  throw new Error('Timed out: ' + label)
}
const scrub = value => String(value).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/[A-Za-z0-9_-]{40,}/g, '[redacted]')
const capture = async name => {
  const image = await wait(async () => {
    try {
      const result = await window.webContents.capturePage(undefined, { stayAwake: true, stayHidden: true })
      return result.isEmpty() ? false : result
    } catch { return false }
  }, 'nonempty screenshot ' + name, 10000)
  await writeFile(join(output, name + '.png'), image.toPNG())
}

async function qualify() {
  await mkdir(output, { recursive: true })
  const isolated = await mkdtemp(join(tmpdir(), 'myarthub-packaged-browser-'))
  app.setPath('userData', join(isolated, 'electron'))
  const home = join(isolated, 'dsh-home'), profile = join(home, 'profiles', 'desktop')
  const runtime = join(directory, 'resources', 'dsh-runtime')
  const plugin = join(runtime, 'node_modules', '@myarthub', 'desktop-plugin')
  const { content, version } = JSON.parse(await readFile(join(directory, 'resources', 'official-models.json'), 'utf8'))
  const selected = content.models.find(model => model.publicId === content.defaults.text)
  assert.ok(selected, 'Shipped default text model exists')
  await mkdir(profile, { recursive: true })
  await mkdir(join(isolated, 'documents'), { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify(mergeProfile(undefined, plugin)))
  await ensureOwnedPluginLink(profile, plugin)
  await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify([
    { id: 'workspace-controller', config: { documentsDirectory: join(isolated, 'documents') } },
  ]))
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'agent-default-model', disabled: true },
    { insert: [{ id: 'myarthub-default-model', name: '@myarthub/desktop-plugin/default-model', config: { provider: 'myarthub-' + selected.protocol, model: selected.publicId } }] },
    { id: 'desktop-product-telemetry', disabled: true },
    { id: 'product-analytics', config: { enabled: false } },
    { id: 'ui-settings-account', disabled: true },
    { insert: [{ id: 'myarthub-client', name: '@myarthub/desktop-plugin' }] },
  ]))
  step = 'start shipped Host'
  child = fork(join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js'),
    [runtime, profile, join(directory, 'resources', 'runtime', 'primary-runtime')], {
      execPath: join(directory, 'MyArtHub.exe'), execArgv: [], windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
  child.stdout.on('data', () => {})
  child.stderr.on('data', chunk => {
    const message = scrub(chunk)
    if (/myarthub-(?:client|default-model).*failed/.test(message)) errors.push(message.slice(0, 1000))
  })
  child.on('error', error => errors.push('Host process: ' + error.message))
  child.on('exit', code => { if (!stopping) errors.push('Host exited unexpectedly: ' + code) })
  child.on('message', message => {
    if (message.type === 'ready') hostUrl = message.url
    if (message.type === 'fatal') errors.push('Host fatal: ' + scrub(JSON.stringify(message)))
    if (message.type !== 'myarthub-request') return
    if (message.action === 'initialize') {
      initialized++
      child.send({ type: 'myarthub-reply', requestId: message.requestId, value: {
        origin: 'http://127.0.0.1:1', access: 'synthetic-local-access', epoch: 'synthetic-epoch', content, manualDefault: false,
      } })
    } else {
      errors.push('Unexpected Host native request: ' + message.action)
      child.send({ type: 'myarthub-reply', requestId: message.requestId, error: 'Unavailable in isolated browser-entry proof' })
    }
  })
  await wait(() => hostUrl, 'shipped Host ready', 100000)
  const allowed = new URL(hostUrl).origin
  assert.equal(new URL(hostUrl).hostname, '127.0.0.1')
  await app.whenReady()
  const state = { account: { id: 'synthetic-browser-proof', name: 'Browser entry proof', email: 'proof@example.invalid' },
    configVersion: version, tasks: [], brandTheme: true, startup: { stage: 'ready' }, notice: '' }
  ipcMain.handle('myarthub:action', async (event, input) => {
    assert.equal(event.sender, window.webContents)
    if (input.action === 'state') return state
    if (input.action === 'set-locale') return null
    if (input.action === 'open-browser-page') {
      assert.ok(['/images', '/videos', '/canvas'].includes(input.value.path))
      calls.push({ action: input.action, path: input.value.path })
      return { opened: true }
    }
    throw new Error('Unexpected renderer action: ' + input.action)
  })
  window = new BrowserWindow({ show: false, width: 1280, height: 850, webPreferences: {
    preload: join(directory, 'resources', 'app.asar', 'lib', 'preload.cjs'),
    partition: 'browser-entry-proof', contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
  } })
  window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    const local = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      ? ['127.0.0.1', 'localhost'].includes(url.hostname) : ['data:', 'blob:', 'about:', 'devtools:'].includes(url.protocol)
    if (!local) blockedRequests.push(url.origin + url.pathname)
    callback({ cancel: !local })
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== allowed) event.preventDefault() })
  window.webContents.on('render-process-gone', (_event, details) => errors.push('Renderer exited: ' + details.reason))
  window.webContents.on('preload-error', (_event, _path, error) => errors.push('Preload: ' + error.message))
  window.webContents.on('console-message', (_event, ...args) => {
    const message = typeof args[0] === 'object' ? args[0]?.message : args[1]
    if (typeof message !== 'string') return
    consoleMessages.push(scrub(message).slice(0, 1000))
    if (/slot entry crashed|TypeError|ReferenceError|Uncaught/i.test(message)) errors.push(scrub(message).slice(0, 1000))
  })
  step = 'load shipped plugin UI'
  await window.loadURL(hostUrl)
  await wait(() => window.webContents.executeJavaScript("Boolean(document.querySelector('.mah-account'))"), 'MyArtHub account slot')
  const nativeApi = await window.webContents.executeJavaScript("({openBrowserPage:typeof window.myarthub?.openBrowserPage,openPage:typeof window.myarthub?.openPage})")
  assert.equal(nativeApi.openBrowserPage, 'function')
  await wait(() => window.webContents.executeJavaScript("document.querySelector('[data-composer-input]')?.getAttribute('contenteditable') === 'true'"), 'workspace initialized')
  await wait(() => window.webContents.executeJavaScript(`(() => {
    if (!document.body.innerText.includes('\u9884\u89c8\u7248\u8bf4\u660e')) return true;
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === '\u7ee7\u7eed');
    if (button && !button.disabled) button.click();
    return false;
  })()`), 'preview notice dismissed')
  await pause(500)
  await capture('workspace-before')
  for (const [path, labels] of [['/videos', ['\u89c6\u9891', 'Video']], ['/canvas', ['\u753b\u5e03', 'Canvas']], ['/images', ['\u56fe\u50cf', 'Images']]]) {
    step = 'click ' + path
    const count = calls.length
    assert.equal(await window.webContents.executeJavaScript(`(() => {
      const labels = ${JSON.stringify(labels)};
      const button = [...document.querySelectorAll('button')].find(item => labels.includes(item.getAttribute('aria-label')));
      if (!button || button.disabled) return false;
      button.click(); return true;
    })()`), true, 'Visible navigation button for ' + path)
    await wait(() => calls.length > count, 'native IPC for ' + path)
    await wait(() => window.webContents.executeJavaScript("[...document.querySelectorAll('.mah-account-note')].some(item=>/Opened in the default browser|\u5df2\u5728\u9ed8\u8ba4\u6d4f\u89c8\u5668\u6253\u5f00/.test(item.textContent))"), 'successful open feedback')
    await pause(250)
    assert.equal(calls.length, count + 1, 'Exactly one native request per click')
    assert.equal(calls.at(-1).path, path)
    await capture('opened-' + path.slice(1))
  }
  assert.deepEqual(calls.map(call => call.path), ['/videos', '/canvas', '/images'])
  assert.equal(errors.length, 0)
  assert.ok(initialized >= 2, 'Both shipped MyArtHub Host plugins initialized')
  const proof = { passed: true, directory, isolated, realShippedHost: true, realShippedPlugin: true, realShippedPreload: true,
    browserLaunchMockedAtIpcBoundary: true, realBrowserOpened: false, paidCalls: 0, initialized, nativeApi, calls, errors, blockedRequests, consoleMessages }
  await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2))
  console.log(JSON.stringify({ passed: true, output, calls, initialized, paidCalls: 0 }))
}

async function main() {
  console.log(JSON.stringify({ proofStarted: true, directory, output }))
  let code = 1
  const deadline = setTimeout(() => {
    console.error('Packaged browser proof deadline at ' + step)
    stopping = true
    child?.kill()
    app.exit(1)
  }, 150000)
  try {
    await qualify()
    code = 0
  } catch (error) {
    console.error(error.stack)
    if (window && !window.isDestroyed()) {
    try { await capture('failure') } catch (_closed) { /* A closing window can no longer supply the diagnostic screenshot. */ }
    }
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'failure.json'), JSON.stringify({ step, message: error.message, calls, errors, consoleMessages, blockedRequests }, null, 2))
  } finally {
    stopping = true
    if (child && child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve))
      if (child.connected) child.send({ type: 'shutdown' })
      await Promise.race([exited, pause(3000)])
      if (child.exitCode === null) { child.kill(); await Promise.race([exited, pause(3000)]) }
    }
    window?.destroy()
    clearTimeout(deadline)
    app.exit(code)
  }
}
// Electron emits ready after its entry module finishes evaluation.
void main().catch(error => { console.error(error.stack); stopping = true; child?.kill(); app.exit(1) })
