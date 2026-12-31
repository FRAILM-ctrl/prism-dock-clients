/** Own Electron test instance: deterministic navigation failure, guarded recovery and stale Host events. */
import { app, BrowserWindow, safeStorage, dialog } from 'electron'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { AccountVault } from '../src/vault.mjs'
async function run() {
  const output = resolve(process.argv[2]); await mkdir(output, { recursive: true })
  const isolated = await mkdtemp(join(tmpdir(), 'myarthub-startup-fault-')); app.setPath('appData', isolated)
  const fixture = { credential: 'mahd_' + 'f'.repeat(43), account: { id: 'startup-fixture', name: '验收账号', email: 'fixture@desktop.test.invalid' }, expiresAt: '2099-01-01T00:00:00Z' }
  const release = JSON.parse(await readFile(new URL('../resources/official-models.json', import.meta.url), 'utf8'))
  const paths = [], hosts = []; let confirmations = 0, acceptRestart = 0
  const api = createServer((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname; paths.push(path)
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(path.endsWith('model-config') ? { release } : {}))
  })
  const page = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><div class="mah-account">Startup fixture workspace</div>') })
  await new Promise(resolve => api.listen(43995, '127.0.0.1', resolve))
  await new Promise(resolve => page.listen(0, '127.0.0.1', resolve))
  const good = `http://127.0.0.1:${page.address().port}/`
  class Host extends EventEmitter {
    constructor() { super(); this.connected = true; this.stdout = new PassThrough(); this.stderr = new PassThrough() }
    send(message) {
      if (message.type === 'quit-inspection') setImmediate(() => this.emit('message', { type: 'quit-inspection', requestId: message.requestId, activeTasks: hosts.length === 1, scheduledTasks: false }))
      if (message.type === 'shutdown') setImmediate(() => { this.connected = false; this.emit('exit', 0) })
    }
    kill() { this.connected = false; this.emit('exit', 0) }
  }
  childProcess.fork = () => {
    const host = new Host(); hosts.push(host)
    setTimeout(() => host.emit('message', { type: 'ready', url: hosts.length === 1 ? 'http://127.0.0.1:1/' : good }), 50)
    return host
  }
  syncBuiltinESMExports()
  dialog.showMessageBox = async () => { confirmations++; return { response: acceptRestart } }
  await app.whenReady()
  const data = join(isolated, 'MyArtHub-Desktop-Proof'); await mkdir(data, { recursive: true })
  await new AccountVault(join(data, 'account.enc'), safeStorage).save(fixture)
  app.on('will-quit', () => { api.close(); page.close(); app.exit(0) })
  const deadline = setTimeout(() => app.exit(1), 30000)
  const wait = async predicate => {
    for (let i = 0; i < 200; i++) { const result = await predicate(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 50)) }
    throw new Error('Startup fault qualification timed out')
  }
  await import('../lib/main.mjs')
  const window = await wait(() => BrowserWindow.getAllWindows()[0])
  const state = () => window.webContents.executeJavaScript('window.myarthub.state()')
  await wait(async () => (await state()).startup.stage === 'error')
  assert.equal(window.isMenuBarVisible(), false)
  const failed = window.contentView.children[0]; assert.ok(failed.getBounds().width > 0); assert.equal(failed.getVisible(), false)
  assert.equal(await window.webContents.executeJavaScript(`!document.getElementById('retry').classList.contains('hidden')`), true)
  await writeFile(join(output, 'failure-screen.png'), (await window.webContents.capturePage()).toPNG())
  await window.webContents.executeJavaScript('window.myarthub.retryWorkspace()')
  assert.equal(hosts.length, 1); assert.equal(confirmations, 1)
  acceptRestart = 1
  await window.webContents.executeJavaScript('window.myarthub.retryWorkspace()')
  await wait(async () => (await state()).startup.stage === 'ready')
  const view = window.contentView.children[0]; assert.ok(view.getVisible()); assert.ok(view.getBounds().width > 0)
  hosts[0].emit('message', { type: 'ready', url: 'http://127.0.0.1:1/' })
  assert.equal(window.contentView.children.length, 1)
  view.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
  assert.equal((await state()).startup.stage, 'error'); assert.equal(view.getVisible(), false)
  await window.webContents.executeJavaScript('window.myarthub.retryWorkspace()')
  await wait(async () => (await state()).startup.stage === 'ready')
  await window.webContents.executeJavaScript('window.myarthub.logout()')
  hosts[2].emit('message', { type: 'ready', url: good })
  assert.equal(window.contentView.children.length, 0); assert.equal((await state()).account, null)
  assert.ok(paths.every(path => !/completions|responses|messages|tasks|quotes/.test(path)))
  const proof = { paidCalls: 0, navigationFailureVisible: true, positiveBoundsBeforeNavigation: true, restartRequiresActiveTaskConfirmation: true, recoveryVisible: true, rendererFailureRecovered: true, staleEventsIgnored: true, logoutIsolation: true, menuBarHidden: true }
  await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(JSON.stringify(proof))
  clearTimeout(deadline); app.quit()
}
void run().catch(error => { console.error(error.stack); app.exit(1) })
