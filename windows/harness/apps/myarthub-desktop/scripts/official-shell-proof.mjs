/** Keyless verification of the actual official carrier through Playwright's Electron driver. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createImageWireFixture } from './image-wire-fixture.mjs'
import { resolveAccountContext } from '../src/account-paths.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const appRoot = resolve(fileURLToPath(new URL('../', import.meta.url)))
const require = createRequire(import.meta.url)
const playwrightRoot = join(root, 'node_modules/.pnpm/playwright-core@1.61.1/node_modules/playwright-core')
const { _electron } = require(playwrightRoot)
const electronLoader = join(playwrightRoot, 'lib/server/electron/loader.js')
const output = resolve(process.argv[2])
await mkdir(output, { recursive: true })
const profile = await mkdtemp(join(output, 'profile-'))
const documents = join(profile, 'documents')
await mkdir(documents)
const localFile = join(documents, 'official-path-fixture.txt')
await writeFile(localFile, 'Local file path fixture.\n', { flag: 'wx' })
const account = { credential: 'mahd_' + 'f'.repeat(43),
  account: { id: 'fixture-account', name: 'Fixture account', email: 'fixture@desktop.test.invalid' }, expiresAt: '2099-01-01T00:00:00Z' }
const context = resolveAccountContext(profile, account.account.id)
await mkdir(context.home, { recursive: true })
await writeFile(join(context.home, 'cordis.patch.yml'), JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: documents } }]))
const release = JSON.parse(await readFile(join(appRoot, 'resources/official-models.json'), 'utf8'))
const png = await readFile(join(appRoot, 'resources/icon.png'))
const wire = createImageWireFixture({ credential: account.credential, account: account.account, release, png,
  origin: 'http://127.0.0.1:43995', variantId: release.content.defaults.image, lostResult: true })
let modelCalls = 0
const server = createServer(async (request, response) => {
  const body = Buffer.concat(await Array.fromAsync(request))
  const path = new URL(request.url, wire.origin).pathname
  if (path === '/browser-proof') {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end('<!doctype html><title>Official guest fixture</title><h1>Isolated browser guest</h1>')
  } else if (path === '/api/auth/sign-in/email') {
    assert.deepEqual(JSON.parse(body), { email: account.account.email, password: 'fixture-only' })
    response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'session=fixture; HttpOnly' }); response.end('{}')
  } else if (path === '/api/desktop/bootstrap') {
    assert.equal(request.headers.cookie, 'session=fixture')
    response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(account))
  } else if (path === '/api/desktop/v1/responses') {
    modelCalls++
    const item = { type: 'message', id: 'msg_' + modelCalls, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Official shell fixture completed.', annotations: [] }] }
    const result = { id: 'resp_' + modelCalls, status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
    const event = (type, value) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(event('response.created', { response: { ...result, status: 'in_progress', output: [] } })
      + event('response.output_item.added', { output_index: 0, item: { ...item, content: [] } })
      + event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: item.content[0].text })
      + event('response.output_item.done', { output_index: 0, item })
      + event('response.completed', { response: result }))
  } else await wire.handleNode(request, response, body)
})
await new Promise((resolvePromise, reject) => { server.once('error', reject); server.listen(43995, '127.0.0.1', resolvePromise) })
let electronApp
let page
const consoleErrors = []
try {
  const env = { ...process.env, MYARTHUB_PROOF_PROFILE: profile, DSH_DESKTOP_OPEN_DEVTOOLS: '0' }
  delete env.ELECTRON_RUN_AS_NODE
  electronApp = await _electron.launch({ executablePath: process.env.MYARTHUB_PROOF_ELECTRON,
    args: ['-r', electronLoader, appRoot], artifactsDir: output, env, timeout: 120000 })
  console.log('Electron carrier connected')
  electronApp.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page = await electronApp.firstWindow()
  await page.locator('#email').fill(account.account.email)
  await page.locator('#password').fill('fixture-only')
  const workspaceReady = electronApp.waitForEvent('window', { predicate: window => window !== page, timeout: 120000 })
  await page.locator('#submit').click()
  page = await workspaceReady
  await page.waitForURL('dsh-app://app/', { timeout: 120000 })
  console.log('Official workspace document loaded')
  await page.locator('.mah-account').waitFor({ timeout: 120000 })
  const preview = page.getByRole('button', { name: /^(继续|Continue)$/ })
  if (await preview.count()) await preview.first().click()
  await page.locator('[data-composer-input][contenteditable=true]').waitFor({ timeout: 120000 })
  const bridges = await page.evaluate(() => ({
    nativeFile: typeof window.__DSH_HOST_PATHS__?.pathFor, picker: typeof window.__DSH_DIRECTORY_PICKER__?.pick,
    browser: typeof window.dshDesktop?.browser?.acquire, shortcuts: typeof window.dshDesktop?.shortcuts?.get,
    product: typeof window.myarthub?.imageTask, login: typeof window.myarthub?.login,
    platform: document.documentElement.dataset.platform,
  }))
  assert.deepEqual(bridges, { nativeFile: 'function', picker: 'function', browser: 'function', shortcuts: 'function',
    product: 'function', login: 'undefined', platform: 'win32' })
  if (process.argv.includes('--startup-only')) {
    const updates = await page.evaluate(() => ({
      componentHidden: window.dshDesktop.updates === undefined,
      productCheck: typeof window.myarthub.checkClientUpdate,
    }))
    assert.deepEqual(updates, { componentHidden: true, productCheck: 'function' })
    const productVersion = await electronApp.evaluate(({ app }) => app.getVersion())
    assert.equal(productVersion, '0.1.9')
    await page.locator('.mah-account').click()
    await page.getByText(/^(检查 MyArtHub 更新|Check MyArtHub updates)$/).waitFor({ timeout: 10000 })
    await page.screenshot({ path: join(output, 'startup.png') })
    const proof = { passed: true, carrier: 'official', productVersion, bridges, updates, consoleErrors,
      fixtureOnly: true, realProviderRequests: 0,
      tested: ['protected-login', 'workspace-startup', 'native-bridges', 'product-update-bridge', 'product-update-menu', 'hidden-component-update-entry'] }
    await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n')
    console.log(JSON.stringify(proof))
  } else {
  await electronApp.evaluate(({ BrowserWindow, shell, dialog }, selected) => {
    globalThis.proofLinks = []
    shell.openExternal = async url => { globalThis.proofLinks.push(url) }
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] })
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1280, height: 820 })
  }, documents)
  await page.evaluate(() => window.open('https://example.com/official-external-link'))
  await page.waitForTimeout(200)
  assert.deepEqual(await electronApp.evaluate(() => globalThis.proofLinks), ['https://example.com/official-external-link'])
  assert.equal(await page.evaluate(() => window.__DSH_DIRECTORY_PICKER__.pick()), documents)
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'proof-local-file'
    input.hidden = true
    document.body.append(input)
  })
  await page.locator('#proof-local-file').setInputFiles(localFile)
  assert.equal(await page.evaluate(() => window.__DSH_HOST_PATHS__.pathFor(document.querySelector('#proof-local-file').files[0])), localFile)
  await page.locator('#proof-local-file').evaluate(input => input.remove())
  const reservation = await page.evaluate(() => window.dshDesktop.browser.acquire('fixture-workspace'))
  assert.equal(typeof reservation.lease, 'string')
  assert.match(reservation.partition, /^dsh-sidebar-browser-/)
  const guest = await page.evaluate(async reservation => {
    const element = document.createElement('webview')
    element.dataset.sidebarBrowserFrame = 'webview'
    element.setAttribute('name', reservation.lease)
    element.setAttribute('partition', reservation.partition)
    element.setAttribute('src', 'about:blank#' + reservation.lease)
    element.style.cssText = 'position:fixed;right:16px;top:70px;width:400px;height:240px;z-index:9999'
    const ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Browser guest readiness timed out')), 20000)
      element.addEventListener('dom-ready', () => { clearTimeout(timeout); resolve() }, { once: true })
      element.addEventListener('did-fail-load', event => reject(new Error(event.errorDescription)), { once: true })
    })
    document.body.append(element)
    await ready
    await element.loadURL('http://127.0.0.1:43995/browser-proof')
    return element.executeJavaScript('({ title: document.title, product: typeof window.myarthub, node: typeof process })')
  }, reservation)
  assert.deepEqual(guest, { title: 'Official guest fixture', product: 'undefined', node: 'undefined' })
  await page.evaluate(async lease => {
    await window.dshDesktop.browser.release(lease)
    document.querySelector(`webview[name="${lease}"]`)?.remove()
  }, reservation.lease)
  await page.locator('[data-composer-input]').fill('Reply with a short fixture response.')
  await page.getByRole('button', { name: /^(发送消息|Send message)$/ }).click()
  await page.getByText('Official shell fixture completed.', { exact: true }).first().waitFor({ timeout: 60000 })
  await page.getByRole('button', { name: /^(发送消息|Send message)$/ }).waitFor({ timeout: 60000 })
  await page.screenshot({ path: join(output, 'official-workspace.png') })
  await electronApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setBounds({ width: 620, height: 760 }) })
  await page.screenshot({ path: join(output, 'official-workspace-compact.png') })
  const native = await electronApp.evaluate(({ BrowserWindow, session }, partition) => {
    const window = BrowserWindow.getAllWindows()[0]
    return { visible: window.isVisible(), title: window.getTitle(), bounds: window.getBounds(), preferences: window.webContents.getLastWebPreferences(),
      accountSession: window.webContents.session === session.fromPartition(partition) }
  }, context.partition)
  assert.equal(native.visible, true)
  assert.equal(native.accountSession, true)
  assert.equal(native.preferences.webviewTag, true)
  assert.equal(native.preferences.sandbox, true)
  assert.equal(native.title, 'MyArtHub')
  const pageTitle = await page.title()
  assert.match(pageTitle, /^Official shell fixture completed\./)
  const explainedConsoleErrors = consoleErrors
    .filter(message => message.includes("No handler registered for 'dsh-desktop:mandatory-status'"))
    .map(message => ({ message, reason: 'Official mandatory-update preload handles missing policy configuration; this distribution disables the official policy.' }))
  const unexpectedConsoleErrors = consoleErrors.filter(message => !explainedConsoleErrors.some(error => error.message === message))
  assert.deepEqual(unexpectedConsoleErrors, [])
  const proof = { carrier: 'official', bridges, native, modelCalls, requests: wire.requests.map(({ method, path }) => ({ method, path })),
    pageTitle, guest, consoleErrors, explainedConsoleErrors, unexpectedConsoleErrors, fixtureOnly: true, realProviderRequests: 0,
    tested: ['protected-login', 'account-session', 'stable-origin', 'native-bridges', 'external-link', 'directory-picker', 'local-file-path', 'isolated-browser-guest', 'text-completion', 'desktop-and-compact'] }
  await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n')
  console.log(JSON.stringify({ passed: true, output, modelCalls, consoleErrors }))
  }
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
    await writeFile(join(output, 'failure.html'), await page.content().catch(() => '')).catch(() => {})
  }
  await writeFile(join(output, 'failure.json'), JSON.stringify({ error: error.stack, consoleErrors }, null, 2) + '\n')
  throw error
} finally {
  if (electronApp) await electronApp.close()
  await new Promise(resolvePromise => server.close(resolvePromise))
}
