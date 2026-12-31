/** Exercise the shipped original Host with synthetic authorization, without a model request. */
import { fork } from 'node:child_process'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureOwnedPluginLink } from '../src/profile.mjs'
const directory = resolve(process.argv[2])
const home = resolve(process.argv[3])
const runtime = join(directory, 'resources', 'dsh-runtime')
const content = JSON.parse(await readFile(join(directory, 'resources', 'official-models.json'), 'utf8')).content
const profilePath = join(home, 'profiles', 'desktop', 'package.json')
const profile = JSON.parse(await readFile(profilePath, 'utf8'))
if (!profile.dsh.profile.bundles.includes('@myarthub/desktop-plugin')) {
  profile.dsh.profile.bundles.push('@myarthub/desktop-plugin'); await writeFile(profilePath, JSON.stringify(profile))
}
await ensureOwnedPluginLink(join(home, 'profiles', 'desktop'), join(runtime, 'node_modules', '@myarthub', 'desktop-plugin'))
const child = fork(join(runtime, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js'),
  [runtime, join(home, 'profiles', 'desktop'), join(directory, 'resources', 'runtime', 'primary-runtime')],
  { execPath: join(directory, 'MyArtHub.exe'), execArgv: ['--import', new URL('./host-log-proof.mjs', import.meta.url).href], env: { ...process.env,
    MYARTHUB_PROOF_LOGGER_ENTRY: join(runtime, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
    ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
const scrub = text => text.replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]').replace(/Bearer\s+\S+/gi,'Bearer [redacted]')
let initialized = 0, ready = false, startupFailure = false
child.stdout.on('data', chunk => process.stdout.write(scrub(String(chunk))))
child.stderr.on('data', chunk => { const text = String(chunk); if (/myarthub-(?:client|default-model).*failed/.test(text)) startupFailure = true; process.stderr.write(scrub(text)) })
const timer = setTimeout(() => { console.error('Host proof deadline exceeded'); child.kill() }, 120000)
child.on('message', async message => {
  console.log(JSON.stringify({ hostMessage: message.type, action: message.action }))
  if (message.type === 'myarthub-request' && message.action === 'initialize') { initialized++; child.send({ type: 'myarthub-reply', requestId: message.requestId,
    value: { origin: 'http://127.0.0.1:1', access: 'synthetic-local-access', epoch: 'synthetic-epoch', content, manualDefault: false } }) }
  if (message.type === 'ready') {
    ready = true
    console.log(JSON.stringify({ packagedHostReady: true, myarthubInitializations: initialized, startupFailure, origin: new URL(message.url).origin, paidCalls: 0 }))
    child.send({ type: 'shutdown' })
  }
  if (message.type === 'fatal') console.error(scrub(JSON.stringify(message)))
})
child.on('exit', code => { clearTimeout(timer); console.log(JSON.stringify({ exit: code })); process.exitCode = !ready || initialized < 2 || startupFailure ? 1 : code ?? 1 })
