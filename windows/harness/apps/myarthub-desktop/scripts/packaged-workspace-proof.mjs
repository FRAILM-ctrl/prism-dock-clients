/** Exercise installed main/Host bytes with an isolated product plugin and a loopback TLS wire. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:https'
import { createServer as httpServer } from 'node:http'
import { connect } from 'node:net'
import { cp, copyFile, link, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveAccountContext } from '../src/account-paths.mjs'
import { productIdentity } from '../src/product-identity.mjs'
import { createImageWireFixture } from './image-wire-fixture.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const require = createRequire(import.meta.url)
const playwrightRoot = join(root, 'node_modules/.pnpm/playwright-core@1.61.1/node_modules/playwright-core')
const { _electron } = require(playwrightRoot)
const installation = resolve(process.argv[2] ?? join(homedir(), 'AppData/Local/Programs/MyArtHub'))
const sourcePlugin = resolve(process.argv[3] ?? join(installation, 'resources/myarthub-plugin'))
const output = await mkdtemp(process.env.MYARTHUB_WORKSPACE_PROOF_OUTPUT ?? join(homedir(), 'MyArtHubWorkspaceProof-'))
const carrier = join(output, 'carrier')
const resources = join(output, 'resources')
const archive = join(resources, 'app.asar')
const appData=join(output,'app-data')
const profile = join(appData, productIdentity.directory)
const executableName=productIdentity.name+'.exe'
const documents = join(output, 'documents')
const originalArchive = join(installation, 'resources/app.asar')
const requests = [], errors = []
const account = { credential: 'mahd_' + 'f'.repeat(43), account: {
  id: 'isolated-workspace-fixture', name: 'Workspace fixture', email: 'workspace@desktop.test.invalid',
}, expiresAt: '2099-01-01T00:00:00Z' }
const release = JSON.parse(await readFile(join(installation, 'resources/official-models.json'), 'utf8'))
const completion = 'Packaged MyArtHub fixture completed.'
const title = 'Packaged fixture title'
const referencePrompt = 'Draw a new image based on the attached image'
const referenceProof = process.env.MYARTHUB_WORKSPACE_PROOF_REFERENCE === '1'
const prompt = referenceProof ? referencePrompt : 'Generate two fixture images.'
const imageItems = referenceProof ? [{ operation: 'generate', prompt: 'Draw a new fixture illustration' }]
  : [{ prompt: 'First fixture image' }, { prompt: 'Second fixture image' }]
const referenceImage = fileURLToPath(new URL('../tests/proof-image.png', import.meta.url))
const imageWire = createImageWireFixture({ credential: account.credential, account: account.account, origin: 'https://myarthub.top',
  variantId: release.content.defaults.image, release, png: await readFile(join(installation, 'resources/icon.png')) })
const billingPath = '/api/desktop/billing-summary'
let conversationCalls = 0
const textIds = new Set()
const proof = { passed: false, installation, sourcePlugin, output, actualInstalledExecutable: true,
  actualAsarMainAndHost: true, productionOriginUnchanged: true, originalUserDataAccessed: false,
  fixtureOnly: true, paidCalls: 0, osProtocolRegistrationSuppressed: true }
await mkdir(resources)
await mkdir(carrier)
await mkdir(profile,{recursive:true})
await mkdir(documents)
const context = resolveAccountContext(profile, account.account.id)
await mkdir(context.home, { recursive: true })
await writeFile(join(context.home, 'cordis.patch.yml'), JSON.stringify([
  { id: 'workspace-controller', config: { documentsDirectory: documents } },
]))
await link(originalArchive, archive)
await symlink(join(installation, 'resources/app.asar.unpacked'), join(resources, 'app.asar.unpacked'), 'junction')
await symlink(join(installation, 'resources/runtime'), join(resources, 'runtime'), 'junction')
await copyFile(join(installation, 'resources/official-models.json'), join(resources, 'official-models.json'))
await copyFile(join(installation, 'resources/app-update.yml'), join(resources, 'app-update.yml'))
await cp(sourcePlugin, join(resources, 'myarthub-plugin'), {
  recursive: true, dereference: true, force: false, errorOnExist: true,
  filter: path => !path.split(/[\\/]/).includes('node_modules'),
})
for (const item of await readdir(installation, { withFileTypes: true })) {
  if (item.name === 'resources' || /uninstall/i.test(item.name)) continue
  await cp(join(installation, item.name), join(carrier, item.name), { recursive: true, dereference: true })
}
await mkdir(join(carrier, 'resources'))
const electronDist = require.resolve('electron/package.json', { paths: [join(root, 'apps/myarthub-desktop')] })
await copyFile(join(electronDist, '..', 'dist/resources/default_app.asar'), join(carrier, 'resources/default_app.asar'))
const originalHash = createHash('sha256').update(await readFile(originalArchive)).digest('hex')
proof.appAsarSha256 = originalHash
const keyFile = join(output, 'fixture.key'), certFile = join(output, 'fixture.crt')
const certificate = spawnSync(process.env.MYARTHUB_TEST_OPENSSL??(process.platform==='win32'?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl'), ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
  '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=myarthub.top'], { windowsHide: true })
assert.equal(certificate.status, 0, String(certificate.stderr))
let modelCalls = 0, fixtureFailure
const updateRequested = Promise.withResolvers()
const server = createServer({ key: await readFile(keyFile), cert: await readFile(certFile) }, async (request, response) => {
  try {
    const body = Buffer.concat(await Array.fromAsync(request))
    const path = new URL(request.url, 'https://myarthub.top').pathname
    const entry = { path, method: request.method }
    requests.push(entry)
    const json = (value, headers = {}) => {
      response.writeHead(200, { 'content-type': 'application/json', ...headers })
      response.end(JSON.stringify(value))
    }
    if(request.headers.host==='download.myarthub.top'){
      if(path==='/updates/win-x64/latest.yml'){
        response.writeHead(200,{'content-type':'application/yaml'})
        response.end('version: 0.2.0\nfiles:\n  - url: fixture.exe\n    sha512: '+Buffer.alloc(64).toString('base64')+'\n    size: 1\npath: fixture.exe\nsha512: '+Buffer.alloc(64).toString('base64')+'\n')
        updateRequested.resolve()
      }else{response.writeHead(200,{'content-type':'text/html'});response.end('<!doctype html>Network fixture')}
      return
    }
    assert.equal(request.headers.host, 'myarthub.top')
    if(path==='/api/live'){json({status:'ok'});return}
    if (path === '/api/assets' || path.startsWith('/api/asset-uploads/') ||
      path === '/api/desktop/browser-entry' || path === '/canvas') {
      await imageWire.handleNode(request, response, body)
      return
    }
    if (path === '/api/auth/sign-in/email') {
      assert.deepEqual(JSON.parse(body), { email: account.account.email, password: 'fixture-only' })
      json({}, { 'set-cookie': 'session=fixture; HttpOnly' })
    } else if (path === '/api/desktop/bootstrap') {
      assert.equal(request.headers.cookie, 'session=fixture')
      json(account)
    } else {
      assert.equal(request.headers.authorization, 'Bearer ' + account.credential)
      if (path === '/api/desktop/model-config') {
        assert.equal(new URL(request.url, 'https://myarthub.top').searchParams.get('clientVersion'), productIdentity.apiCompatibilityVersion)
        json({ release })
      }
      else if (path === billingPath) {
        entry.ids = JSON.parse(body)
        const { textRequestIds, imageTaskIds } = entry.ids
        assert.ok(textRequestIds.every(id => textIds.has(id)))
        const knownTasks = new Set([...imageWire.tasks.values()].map(record => record.task.id))
        assert.ok(imageTaskIds.every(id => knownTasks.has(id)))
        const receipts = [
          ...textRequestIds.map(id => ({ kind: 'text', id, chargedCny: id === 'fixture-title' ? '0.01' : '0.05' })),
          ...imageTaskIds.map(id => ({ kind: 'image', id, chargedCny: '0.07' })),
        ]
        json({ balanceCny: receipts.length ? referenceProof ? '24.82' : '24.75' : '25.00', receipts })
      } else if (path === '/api/desktop/quotes' || path.startsWith('/api/desktop/tasks') || path.startsWith('/api/desktop/assets/')) {
        if (path === '/api/desktop/tasks') await delay(200)
        await imageWire.handleNode(request, response, body)
      } else if (path === '/api/desktop/refresh') json({ expiresAt: account.expiresAt, account: account.account })
      else if (path === '/api/desktop/page-ticket') {
        entry.destination = JSON.parse(body).path
        assert.ok(['/images', '/videos', '/canvas'].includes(entry.destination))
        json({ ticket: 't'.repeat(43) })
      } else if (path === '/api/desktop/v1/responses') {
        modelCalls++
        const input = JSON.parse(body)
        entry.model = input.model
        const titleRequest = input.input.some(message => message.role === 'developer' &&
          typeof message.content === 'string' && message.content.startsWith('Create a concise title for an AI coding-assistant session'))
        entry.purpose = titleRequest ? 'session-title' : 'conversation'
        entry.tools = (input.tools ?? []).map(tool => tool.name)
        entry.syntheticPromptPresent = input.input.some(message => message.role === 'user' &&
          Array.isArray(message.content) && message.content.some(part => part.text === prompt))
        assert.equal(input.model, release.content.defaults.text)
        const requestId = titleRequest ? 'fixture-title' : 'fixture-turn-' + ++conversationCalls
        textIds.add(requestId)
        const text = titleRequest ? title : completion
        const tool = !titleRequest && conversationCalls === 1
        const item = tool ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'myarthub_generate_image',
          arguments: JSON.stringify({ items: imageItems, requestedCount: imageItems.length }) }
          : { type: 'message', id: 'msg_' + requestId, role: 'assistant', status: 'completed',
            content: [{ type: 'output_text', text, annotations: [] }] }
        const result = { id: 'resp_' + requestId, status: 'completed', output: [item],
          usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 5 } } }
        const event = (type, value) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`
        response.writeHead(200, { 'content-type': 'text/event-stream', 'x-oneapi-request-id': requestId })
        response.end(event('response.created', { response: { ...result, status: 'in_progress', output: [] } })
          + event('response.output_item.added', { output_index: 0, item: tool ? { ...item, arguments: '' } : { ...item, content: [] } })
          + (tool ? event('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: item.arguments })
            : event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text }))
          + event('response.output_item.done', { output_index: 0, item })
          + event('response.completed', { response: result }))
      } else throw new Error('Unexpected fixture route: ' + path)
    }
  } catch (error) {
    fixtureFailure = error.stack
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Fixture assertion failed' } }))
  }
})
await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept) })
const fixturePort = server.address().port
const proxySockets=new Set()
const proxy=httpServer((_request,response)=>{response.writeHead(502);response.end()})
proxy.on('connect',(request,socket,head)=>{
  if(!['myarthub.top:443','download.myarthub.top:443'].includes(request.url)){socket.destroy();return}
  const upstream=connect(fixturePort,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket)})
  for(const stream of [socket,upstream]){proxySockets.add(stream);stream.once('close',()=>proxySockets.delete(stream))}
  upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy())
})
await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve))
const proxyPort=proxy.address().port
await writeFile(join(profile,'network.json'),JSON.stringify({version:1,mode:'manual',host:'127.0.0.1',port:proxyPort}))
const bootstrap = join(output, 'bootstrap.cjs')
const guard = join(output, 'network-guard.cjs')
const networkLog = join(output, 'network.jsonl')
await writeFile(guard, `
const net = require('node:net');
const tls = require('node:tls');
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const log = value => fs.appendFileSync(${JSON.stringify(networkLog)}, JSON.stringify({ pid: process.pid, ...value }) + '\\n');
const local = host => ['127.0.0.1', 'localhost', '::1'].includes(host);
const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === 'object' ? first : typeof first === 'string' && Number.isNaN(Number(first))
    ? { path: first } : { port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
  const host = options.host ?? options.hostname ?? 'localhost';
  if (!options.path && !local(host)) {
    log({ blocked: true, transport: 'socket', host });
    throw new Error('External socket denied by packaged proof');
  }
  if (!options.path) log({ localConnection: true, host, port: options.port });
  return socketConnect.apply(this, args);
};
const connect = net.connect;
net.connect = net.createConnection = function (...args) {
  const options = typeof args[0] === 'object' ? args[0] : { port: args[0], host: typeof args[1] === 'string' ? args[1] : 'localhost' };
  if (!options.path && !local(options.host ?? options.hostname ?? 'localhost')) {
    log({ blocked: true, transport: 'tcp', host: options.host ?? options.hostname });
    throw new Error('External network denied by packaged proof');
  }
  return connect.apply(this, args);
};
const secureConnect = tls.connect;
tls.connect = function (...args) {
  const options = typeof args[0] === 'object' ? args[0] : undefined;
  if (options?.host === 'myarthub.top' && Number(options.port) === 443) {
    log({ fixtureRedirect: true, host: 'myarthub.top', port: ${fixturePort} });
    const next = { ...options, host: '127.0.0.1', port: ${fixturePort}, servername: 'myarthub.top',
      ca: require('node:fs').readFileSync(${JSON.stringify(certFile)}), rejectUnauthorized: true };
    return secureConnect.call(this, next, ...args.slice(1));
  }
  if (!options || !local(options.host ?? options.hostname ?? 'localhost')) {
    log({ blocked: true, transport: 'tls', host: options?.host ?? options?.hostname });
    throw new Error('External TLS denied by packaged proof');
  }
  return secureConnect.apply(this, args);
};
syncBuiltinESMExports();
`)
await writeFile(bootstrap, `
require(${JSON.stringify(guard)});
const { app, shell, session } = require('electron');
const fs = require('node:fs');
app.setPath('appData', ${JSON.stringify(appData)});
app.setPath('userData', ${JSON.stringify(profile)});
Object.defineProperty(app, 'isPackaged', { value: true });
app.getAppPath = () => ${JSON.stringify(archive)};
app.getVersion = () => JSON.parse(fs.readFileSync(${JSON.stringify(join(archive, 'package.json'))}, 'utf8')).version;
app.setAsDefaultProtocolClient = () => false;
Object.defineProperty(process, 'resourcesPath', { value: ${JSON.stringify(resources)} });
globalThis.__workspaceProofLinks = [];
globalThis.__workspaceProofBlockedRenderer = [];
shell.openExternal = async value => { globalThis.__workspaceProofLinks.push(value); };
app.on('session-created', value => {
value.setCertificateVerifyProc((request,reply)=>reply(['myarthub.top','download.myarthub.top'].includes(request.hostname)?0:request.errorCode));
value.webRequest.onBeforeRequest((details, reply) => {
  const url = new URL(details.url);
  if(['myarthub.top','download.myarthub.top'].includes(url.hostname)) {
    value.resolveProxy(details.url).then(proxy=>{const allowed=proxy==='PROXY 127.0.0.1:${proxyPort}';if(!allowed)globalThis.__workspaceProofBlockedRenderer.push(url.origin);reply({cancel:!allowed})}).catch(()=>reply({cancel:true}));return;
  }
  const cancel = !['dsh-app:', 'file:', 'devtools:', 'data:', 'about:', 'chrome:'].includes(url.protocol) && !['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (cancel) globalThis.__workspaceProofBlockedRenderer.push(url.origin);
  reply({ cancel });
});});
process.env.NODE_OPTIONS = '--require ' + JSON.stringify(${JSON.stringify(guard)});
process.env.DSH_DESKTOP_OPEN_DEVTOOLS = '0';
app.on('will-quit', event => { event.preventDefault(); app.exit(process.exitCode ?? 0); });
fs.writeFileSync(${JSON.stringify(join(output, 'isolation-ready.json'))}, JSON.stringify({ userData: app.getPath('userData'), resources: process.resourcesPath, packaged: app.isPackaged }));
import(require('node:url').pathToFileURL(${JSON.stringify(join(originalArchive, 'lib/main.mjs'))}).href);
`)
let electronApp, page
try {
  const env = { ...process.env, DSH_DESKTOP_OPEN_DEVTOOLS: '0' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  electronApp = await _electron.launch({
    executablePath: join(carrier, executableName),
    args: ['-r', join(playwrightRoot, 'lib/server/electron/loader.js'), bootstrap],
    artifactsDir: output, env, timeout: 120000,
  })
  console.log('Actual installed EXE connected: ' + output)
  const isolated = JSON.parse(await readFile(join(output, 'isolation-ready.json'), 'utf8'))
  assert.deepEqual(isolated, { userData: profile, resources, packaged: true })
  proof.isolationEstablishedBeforeProductImport = true
  assert.equal(createHash('sha256').update(await readFile(join(carrier, executableName))).digest('hex'),
    createHash('sha256').update(await readFile(join(installation, executableName))).digest('hex'))
  proof.executableCopiedByteIdentically = true
  electronApp.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page = await electronApp.firstWindow()
  const settingsWindow=electronApp.waitForEvent('window',{predicate:candidate=>candidate!==page,timeout:15000})
  await page.locator('#network').click()
  const settings=await settingsWindow
  await settings.locator('#source').filter({hasText:'手动代理'}).waitFor({timeout:15000})
  const networkState=await settings.evaluate(()=>window.myarthubNetwork.read())
  assert.equal(networkState.activeSource,'manual');assert.equal(networkState.password,undefined)
  await settings.locator('#detect').click()
  await settings.waitForFunction(()=>document.getElementById('result').textContent.split('HTTP 200').length===3,{},{timeout:20000})
  await settings.screenshot({path:join(output,'packaged-network-settings.png')})
  proof.preLoginNetworkSettings=true;proof.fixedDiagnosticsViaProxy=true
  await settings.close()
  await page.locator('#email').fill(account.account.email)
  await page.locator('#password').fill('fixture-only')
  const workspace = electronApp.waitForEvent('window', { predicate: candidate => candidate !== page, timeout: 120000 })
  await page.locator('#submit').click()
  page = await workspace
  await page.waitForURL('dsh-app://app/', { timeout: 120000 })
  await page.locator('.mah-account').waitFor({ timeout: 120000 })
  const preview = page.getByRole('button', { name: /^(继续|Continue)$/ })
  if (await preview.count()) await preview.first().click()
  await page.locator('[data-composer-input][contenteditable=true]').waitFor({ timeout: 120000 })
  proof.facts = await page.evaluate(() => ({
    brand: document.querySelector('.mah-brand')?.textContent,
    account: typeof window.myarthub?.state, image: typeof window.myarthub?.imageTask,
    entries: [...document.querySelectorAll('button')].map(button => button.getAttribute('aria-label')).filter(Boolean),
    stableOrigin: location.origin,
  }))
  assert.equal(proof.facts.brand, 'MyArtHub')
  assert.equal(proof.facts.account, 'function')
  assert.equal(proof.facts.image, 'function')
  proof.projectedAccount = await page.evaluate(async () => (await window.myarthub.state()).account)
  assert.deepEqual(proof.projectedAccount, account.account)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.locator('body:not([data-ds-dark-theme])').waitFor()
  await page.locator('.mah-account').click()
  const accountMenu = page.getByRole('menu').filter({ hasText: account.account.name })
  await accountMenu.waitFor()
  const menuColor = () => accountMenu.evaluate(menu => {
    const surface = menu.closest('[data-menu-material]')
    return getComputedStyle(surface.firstElementChild).backgroundColor
  })
  proof.accountMenuBackground = await menuColor()
  assert.match(proof.accountMenuBackground, /^rgb\(/, 'account popup background must be opaque')
  await page.screenshot({ path: join(output, 'packaged-account.png') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('body[data-ds-dark-theme]').waitFor()
  proof.darkAccountMenuBackground = await menuColor()
  assert.match(proof.darkAccountMenuBackground, /^rgb\(/, 'dark account popup background must be opaque')
  assert.notEqual(proof.darkAccountMenuBackground, proof.accountMenuBackground)
  await page.screenshot({ path: join(output, 'packaged-account-dark.png') })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.keyboard.press('Escape')
  for (const label of [/^(图像|Images)$/, /^(视频|Video)$/, /^(画布|Canvas)$/]) {
    await page.getByRole('button', { name: label }).click()
    await page.waitForTimeout(300)
  }
  await page.waitForTimeout(300)
  proof.browserEntries = requests.filter(entry => entry.path === '/api/desktop/page-ticket').map(entry => entry.destination)
  assert.deepEqual(proof.browserEntries, ['/images', '/videos', '/canvas'])
  proof.externalLinks = await electronApp.evaluate(() => globalThis.__workspaceProofLinks)
  assert.equal(proof.externalLinks.length, 3)
  assert.ok(proof.externalLinks.every(url => url.startsWith('https://myarthub.top/api/desktop/browser-entry?ticket=')))
  const bill = page.locator('[data-composer-dock] .mah-billing-dock')
  // The empty composer has no Session scope until the first message is submitted.
  await page.waitForFunction(async () => (await window.myarthub.state()).balanceCny === '25.00', {}, { timeout: 15000 })
  if (referenceProof) await page.locator('input[type="file"]').first().setInputFiles(referenceImage)
  await page.locator('[data-composer-input]').fill(prompt)
  await page.getByRole('button', { name: /^(发送消息|Send message)$/ }).click()
  await page.getByText(completion, { exact: true }).first().waitFor({ timeout: 90000 })
  await page.getByRole('button', { name: /^(发送消息|Send message)$/ }).waitFor({ timeout: 60000 })
  assert.equal(fixtureFailure, undefined)
  await bill.getByText(referenceProof ? /^(余额|Balance) ¥24\.82$/ : /^(余额|Balance) ¥24\.75$/).waitFor({ timeout: 15000 })
  await bill.getByText(referenceProof ? /^(本对话消耗|Conversation spend) ¥0\.18$/ : /^(本对话消耗|Conversation spend) ¥0\.25$/).waitFor({ timeout: 15000 })
  assert.match(await page.locator('[data-composer-dock]').innerText(), /缓存|Cache/i)
  proof.billingDock = await bill.innerText()
  await page.screenshot({ path: join(output, 'packaged-workspace.png') })
  await page.waitForFunction(() => document.visibilityState === 'visible', {}, { polling: 100, timeout: 15000 })
  proof.native = await electronApp.evaluate(({ app, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('dsh-app:'))
    return { packaged: app.isPackaged, appPath: app.getAppPath(), resources: process.resourcesPath,
      userData: app.getPath('userData'), visible: window.isVisible(), title: window.getTitle(),
      sandbox: window.webContents.getLastWebPreferences().sandbox }
  })
  assert.equal(proof.native.packaged, true)
  assert.equal(proof.native.userData, profile)
  assert.equal(proof.native.resources, resources)
  assert.equal(proof.native.sandbox, true)
  assert.equal(proof.native.visible, true)
  assert.equal(proof.native.title, 'MyArtHub')
  await page.waitForFunction(expected => document.title.startsWith(expected), title)
  const textRequests = requests.filter(entry => entry.path === '/api/desktop/v1/responses')
  const conversationRequests = textRequests.filter(entry => entry.purpose === 'conversation')
  const titleRequests = textRequests.filter(entry => entry.purpose === 'session-title')
  assert.equal(conversationRequests.length, 2, 'One model call before the image tool and one final answer')
  const billingQueries = requests.filter(entry => entry.path === billingPath)
  assert.equal(billingQueries.length, 2, 'One wallet read on login and one combined read for the entire turn')
  assert.deepEqual(billingQueries[0].ids, { textRequestIds: [], imageTaskIds: [] })
  assert.deepEqual(new Set(billingQueries[1].ids.textRequestIds), new Set(['fixture-title', 'fixture-turn-1', 'fixture-turn-2']))
  assert.deepEqual(new Set(billingQueries[1].ids.imageTaskIds),
    new Set(imageItems.map((_, index) => 'fixture-task-' + (index + 1))))
  assert.deepEqual(imageWire.rejections, [])
  if (referenceProof) {
    const uploads = imageWire.requests.filter(entry => entry.method === 'POST' && entry.path === '/api/assets')
    assert.equal(uploads.length, 1)
    assert.equal(uploads[0].file.sha256, createHash('sha256').update(await readFile(referenceImage)).digest('hex'))
    for (const path of ['/api/desktop/quotes', '/api/desktop/tasks']) {
      const matching = imageWire.requests.filter(entry => entry.path === path && entry.method === 'POST')
      assert.equal(matching.length, 1)
      assert.deepEqual(matching[0].body.parameters.assetIds, ['fixture-uploaded-1'])
    }
    const journal = join(context.directory, 'operations')
    const records = await Promise.all((await readdir(journal)).filter(name => name.endsWith('.json'))
      .map(async name => JSON.parse(await readFile(join(journal, name), 'utf8'))))
    const receipt = records.find(record => record.taskId === 'fixture-task-1')
    assert.equal(receipt?.operation, 'generate')
    proof.referenceUpload = { sha256: uploads[0].file.sha256, assetId: 'fixture-uploaded-1', operation: receipt.operation }
  }
  assert.equal(titleRequests.length, 1, 'The second request is the official session-title helper')
  assert.equal(conversationRequests[0].syntheticPromptPresent, true)
  assert.ok(conversationRequests[0].tools.includes('myarthub_generate_image'), 'Actual product image tool is registered')
  assert.deepEqual(titleRequests[0].tools, [])
  assert.equal(modelCalls, 3)
  proof.imageToolRegistered = true
  proof.pageTitle = await page.title()
  proof.blockedRendererOrigins = await electronApp.evaluate(() => globalThis.__workspaceProofBlockedRenderer)
  proof.sessionCreatedAndTextCompleted = true
  proof.modelCalls = modelCalls
  await page.getByRole('button', { name: /^(插件|Plugins)$/ }).click()
  await page.locator('[data-plugin-package="ds-harness-remote"][data-plugin-status="running"]').waitFor({ timeout: 30000 })
  await page.getByText(/正在同步本页面的插件|Syncing plugins on this page/i).waitFor({ state: 'hidden', timeout: 30000 })
  assert.equal(await page.locator('[data-client-sync-failure]').count(), 0)
  await page.screenshot({ path: join(output, 'plugins.png') })
  proof.pluginPageSynced = true
  const marketplace = '[data-plugin-package="@deepseek-ai/dsh-experimental-plugin-market-bundle"]'
  const marketplaceSwitch = page.locator(marketplace).getByRole('switch')
  for (const [before, after] of [['false', 'true'], ['true', 'false']]) {
    assert.equal(await marketplaceSwitch.getAttribute('aria-checked'), before)
    await marketplaceSwitch.click()
    await page.locator(marketplace + ' [role="switch"][aria-checked="' + after + '"]').waitFor({ timeout: 20000 })
    await page.getByText(/正在同步本页面的插件|Syncing plugins on this page/i).waitFor({ state: 'hidden', timeout: 20000 })
    assert.equal(await page.locator('[data-client-sync-failure]').count(), 0)
  }
  proof.marketplaceToggle = true
  await page.evaluate(() => { void window.myarthub.checkClientUpdate() })
  let updateDeadline
  try {
    await Promise.race([updateRequested.promise,new Promise((_,reject)=>{updateDeadline=setTimeout(()=>reject(new Error('Stable updater did not request latest.yml')),15000)})])
  }finally{clearTimeout(updateDeadline)}
  assert.ok(!requests.some(entry=>entry.path.endsWith('/beta.yml')))
  proof.stableUpdateCheckViaProxy = true
  proof.workflowPassed = true
} catch (error) {
  proof.failure = error.stack
  process.exitCode = 1
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
    await writeFile(join(output, 'failure.html'), await page.content().catch(() => '')).catch(() => {})
  }
} finally {
  if (electronApp) await electronApp.close().catch(error => { proof.shutdownError = error.message })
  for(const socket of proxySockets)socket.destroy()
  await new Promise(resolve=>proxy.close(resolve))
  server.closeAllConnections()
  await new Promise(accept => server.close(accept))
  proof.archiveUnchanged = createHash('sha256').update(await readFile(originalArchive)).digest('hex') === originalHash
  proof.requests = requests
  proof.consoleErrors = errors
  proof.fixtureFailure = fixtureFailure
  proof.network = (await readFile(networkLog, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  proof.explainedConsoleErrors = errors.filter(message =>
    /^Error occurred in handler for 'dsh-desktop:mandatory-status': Error: No handler registered for 'dsh-desktop:mandatory-status'\n/.test(message))
    .map(message => ({ message, reason: 'Official mandatory-update preload requests an optional policy handler; this distribution disables that policy.' }))
  proof.unexpectedConsoleErrors = errors.filter(message => !proof.explainedConsoleErrors.some(entry => entry.message === message))
  if (proof.workflowPassed) {
    try {
      const sessionsDirectory = join(context.home, 'storages/session_projcache/sessions')
      const sessions = (await readdir(sessionsDirectory)).filter(name => name.endsWith('.json'))
      assert.equal(sessions.length, 1, 'Only the synthetic session exists in its private profile')
      const session = JSON.parse(await readFile(join(sessionsDirectory, sessions[0]), 'utf8')).record
      const expectedCwd = join(documents, 'deepseek-harness/default-workspace')
      assert.equal(session.identity.cwd, expectedCwd)
      assert.equal(session.rows.workingDirectory.val, expectedCwd)
      assert.deepEqual(session.rows.turnOutline.val.turns.map(turn => ({ prompt: turn.prompt, response: turn.response })),
        [{ prompt, response: completion }])
      proof.isolatedSession = { file: sessions[0], cwd: session.identity.cwd,
        prompt, response: completion, title: session.rows.title.val, turns: session.rows.sessionStats.val.turns }
      assert.equal(proof.archiveUnchanged, true)
      assert.equal(proof.shutdownError, undefined)
      assert.equal(proof.fixtureFailure, undefined)
      assert.deepEqual(proof.unexpectedConsoleErrors, [])
      // The bundled marketplace may probe its registries in the background. The fixture blocks these connections.
      const marketplaceHosts = new Set(['registry.npmjs.org', 'registry.npmmirror.com', 'dsh.r2049.cn'])
      assert.deepEqual(proof.network.filter(entry => entry.blocked && !marketplaceHosts.has(entry.host)), [])
      assert.deepEqual(proof.blockedRendererOrigins, [])
      assert.ok(proof.network.filter(entry => entry.localConnection).every(entry => ['127.0.0.1', 'localhost', '::1'].includes(entry.host)))
      proof.passed = true
    } catch (error) { proof.failure = error.stack; process.exitCode = 1 }
  }
  await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n')
  console.log(JSON.stringify({ passed: proof.passed, output, modelCalls, failure: proof.failure }))
}
