/** Qualify the real packaged Host with an out-of-tree plugin and no customer state. */
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { DesktopParentAuthentication } from '../../desktop/src/parent-authentication.ts'
import { ensureProductProfile } from '../src/profile.mjs'
import { productIdentity } from '../src/product-identity.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'plugin-root': { type: 'string' }, output: { type: 'string' } },
})
const requested = process.env.MYARTHUB_PACKAGED_ROOT ?? positionals[0]
if (!requested) throw new Error('Set MYARTHUB_PACKAGED_ROOT or pass the actual packaged application directory')
const directory = resolve(requested)
const sourcePlugin = resolve(values['plugin-root'] ?? positionals[1] ?? join(directory, 'resources', 'myarthub-plugin'))
const output = values.output ? await mkdtemp(resolve(values.output) + '-')
  : await mkdtemp(join(homedir(), 'mah-proof-'))
const home = join(output, 'home')
const profile = join(home, 'profiles', 'desktop')
const plugin = join(output, 'resources', 'myarthub-plugin')
const documents = join(output, 'documents')
const executable = join(directory, productIdentity.name+'.exe')
const runtime = join(directory, 'resources', 'app.asar.unpacked', 'dsh')
const runtimePackage = name => join(runtime, 'node_modules', ...name.split('/'))
const events = [], diagnostics = [], unexpectedNativeRequests = []
const authentication = new DesktopParentAuthentication()
let child, exit, stopping = false, initialized = 0, ready, fatal, phase = 'prepare'
let stdout = '', stderr = ''
const scrub = value => String(value)
  .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
  .replace(/([?&](?:token|auth|access)=)[^&#\s]+/gi, '$1[redacted]')
const pause = milliseconds => new Promise(resolvePause => setTimeout(resolvePause, milliseconds))
const proof = {
  passed: false, directory, sourcePlugin, output,
  actualPackagedExecutable: true, actualAsarHost: true, archiveModified: false,
  externalPluginCopiedWithoutDependencies: true, originalProfileAccessed: false,
  realCredentialsUsed: false, paidCalls: 0, guiVerified: false,
}
async function wait(predicate, label, timeout = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const value = predicate()
    if (value) return value
    if (fatal) throw new Error(fatal)
    if (child && child.exitCode !== null) throw new Error('Host exited before ' + label + ': ' + child.exitCode)
    await pause(50)
  }
  throw new Error('Timed out: ' + label)
}
async function stop() {
  stopping = true
  if (!child || child.exitCode !== null) return
  if (child.connected) {
    try { child.send({ type: 'shutdown' }) } catch (_disconnected) { /* The exit promise owns a concurrent disconnect. */ }
  }
  await Promise.race([exit, pause(10000)])
  if (child.exitCode === null) {
    proof.forcedTestChildTermination = true
    child.kill()
    await exit
  }
}
try {
  await access(executable)
  await access(join(sourcePlugin, 'package.json'))
  await mkdir(documents)
  await cp(sourcePlugin, plugin, {
    recursive: true, dereference: true, force: false, errorOnExist: true,
    filter: path => !path.split(/[\\/]/).includes('node_modules'),
  })
  const pluginBytes = await readFile(join(plugin, 'package.json'))
  const manifest = JSON.parse(pluginBytes)
  assert.equal(manifest.name, '@myarthub/desktop-plugin')
  proof.pluginManifestSha256 = createHash('sha256').update(pluginBytes).digest('hex')
  proof.dependencies = Object.keys(manifest.dependencies ?? {})
  proof.peerDependencies = Object.keys(manifest.peerDependencies ?? {})
  await ensureProductProfile(profile, plugin)
  await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify([
    { id: 'workspace-controller', config: { documentsDirectory: documents } },
  ]))
  const release = JSON.parse(await readFile(join(directory, 'resources', 'official-models.json'), 'utf8'))
  const selected = release.content.models.find(model => model.kind === 'text' && model.publicId === release.content.defaults.text)
  assert.ok(selected, 'Shipped default text model exists')
  const logger = `
    const { LoggerService } = await import(${JSON.stringify(pathToFileURL(join(runtimePackage('@deepseek-ai/cordis'), 'lib', 'index.js')).href)});
    const original = LoggerService.prototype.exporter;
    LoggerService.prototype.exporter = function(exporter) {
      const result = original.call(this, exporter);
      original.call(this, { levels: { default: 0 }, export: message => {
        if (message.type !== 'error') return;
        const args = message.args.map(value => value instanceof Error ? value.stack ?? value.message : String(value));
        process.send?.({ type: 'proof-diagnostic', value: args.join(' ') });
      } });
      return result;
    };
  `
  phase = 'start actual packaged Host'
  child = fork(join(runtimePackage('@deepseek-ai/dsh-desktop-host'), 'lib', 'index.js'), [
    runtime, profile, join(directory, 'resources', 'runtime', 'primary-runtime'),
  ], {
    execPath: executable,
    execArgv: ['--expose-internals', '--import', 'data:text/javascript,' + encodeURIComponent(logger)],
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  exit = new Promise(resolveExit => child.once('exit', (code, signal) => {
    proof.exit = { code, signal }
    if (!stopping && !ready) fatal ??= 'Host exited during startup: ' + code
    resolveExit()
  }))
  child.stdout.on('data', chunk => { stdout += scrub(chunk) })
  child.stderr.on('data', chunk => { stderr += scrub(chunk) })
  child.on('error', error => { fatal ??= 'Host process: ' + error.message })
  child.on('message', message => {
    if (message.type === 'proof-diagnostic') { diagnostics.push(scrub(message.value)); return }
    if (message.type === 'starting') {
      void authentication.deliver(child).catch(error => { fatal = error.message })
      return
    }
    if (message.type === 'ready') { ready = message; events.push({ type: 'ready' }); return }
    if (message.type === 'fatal') { fatal = scrub(message.diagnostic ?? message.message); return }
    if (message.type === 'shutdown-complete') { proof.cleanShutdown = true; return }
    if (message.type !== 'myarthub-request') return
    events.push({ type: message.type, action: message.action })
    if (message.action === 'initialize') {
      initialized++
      child.send({ type: 'myarthub-reply', requestId: message.requestId, value: {
        origin: 'http://127.0.0.1:1', access: 'synthetic-local-access', epoch: 'synthetic-epoch',
        content: release.content, manualDefault: false,
      } })
    } else {
      unexpectedNativeRequests.push(message.action)
      child.send({ type: 'myarthub-reply', requestId: message.requestId, error: 'Disabled in the isolated packaged product proof' })
    }
  })
  await wait(() => ready, 'Host ready')
  proof.hostReady = true
  phase = 'actual authenticated session/create RPC'
  const origin = new URL(ready.url).origin
  assert.equal(new URL(origin).hostname, '127.0.0.1')
  const cookie = await authentication.readyCookie()
  const rpc = async (method, request) => {
    const rpcId = randomUUID()
    const response = await fetch(new URL('/api/' + method, origin), {
      method: 'POST',
      signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: request === undefined ? {} : { request } } }),
    })
    const envelope = await response.json()
    assert.equal(response.status, 200)
    assert.equal(envelope.rpcId, rpcId)
    assert.equal(envelope.result?.ok, true, method + ': ' + JSON.stringify(envelope.result?.error ?? envelope))
    return envelope.result.value
  }
  const created = await rpc('session/create', { cwd: documents })
  assert.equal(typeof created.sessionId, 'string')
  assert.ok(created.sessionId.length)
  proof.sessionCreated = created
  phase = 'actual default-model and provider catalog RPC'
  const catalog = await rpc('models/catalog')
  assert.equal(catalog.default.provider, 'myarthub-' + selected.protocol)
  assert.equal(catalog.default.model, selected.publicId)
  assert.ok(catalog.groups.some(group => group.id.startsWith('myarthub-') && group.models.length))
  proof.modelCatalog = {
    default: catalog.default,
    myarthubProviders: catalog.groups.filter(group => group.id.startsWith('myarthub-')).map(group => ({ id: group.id, models: group.models.length })),
  }
  assert.ok(initialized >= 2, 'Both actual MyArtHub Host plugins initialize')
  assert.deepEqual(unexpectedNativeRequests, [])
  assert.deepEqual(diagnostics, [], 'No Host service failed')
  proof.passed = true
} catch (error) {
  proof.failure = { phase, message: scrub(error.message), stack: scrub(error.stack) }
  process.exitCode = 1
} finally {
  await stop()
  proof.initialized = initialized
  proof.events = events
  proof.diagnostics = diagnostics
  proof.unexpectedNativeRequests = unexpectedNativeRequests
  if (proof.passed && (!proof.cleanShutdown || proof.exit?.code !== 0)) {
    proof.passed = false
    proof.failure = { phase: 'shutdown', message: 'Test Host did not finish a clean shutdown' }
    process.exitCode = 1
  }
  await writeFile(join(output, 'host.stdout.log'), stdout)
  await writeFile(join(output, 'host.stderr.log'), stderr)
  await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n')
  console.log(JSON.stringify({
    passed: proof.passed, output, hostReady: proof.hostReady ?? false,
    initialized, sessionCreated: Boolean(proof.sessionCreated),
    cleanShutdown: proof.cleanShutdown ?? false, paidCalls: 0, failure: proof.failure?.message,
  }))
}
