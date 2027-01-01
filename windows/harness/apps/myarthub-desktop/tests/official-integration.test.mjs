import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import vm from 'node:vm'
import { build } from 'esbuild'
import { parse } from 'yaml'
import * as profileApi from '../src/profile.mjs'
import { productLocale } from '../src/product-identity.mjs'
import { resolveDesktopLocale } from '../../desktop/src/locale.ts'
import { applyEntryPatches } from '../../../vendor/include/lib/index.js'

const base = '@deepseek-ai/dsh-base'
const web = '@deepseek-ai/dsh-web-app'
const product = '@myarthub/desktop-plugin'
test('the Windows product and its plugin only link available supported workspace packages', async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const manifest = async directory => JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  const { importers } = parse(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'))
  const { overrides } = parse(await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8'))
  for (const name of ['apps/myarthub-desktop', 'packages/myarthub/client']) {
    const directory = join(root, name)
    const pkg = await manifest(directory)
    const declared = { ...pkg.peerDependencies, ...pkg.dependencies, ...pkg.devDependencies }
    const resolved = { ...importers[name].dependencies, ...importers[name].devDependencies }
    for (const [id, specifier] of Object.entries(declared)) {
      if (!specifier.startsWith('workspace:')) continue
      const { version } = resolved[id] ?? {}
      assert.match(version, /^link:/, id)
      const override = overrides[id]
      if (override?.startsWith('link:')) {
        assert.equal(resolved[id].specifier, version, id)
        assert.equal(join(directory, version.slice(5)), join(root, override.slice(5)), id)
      } else assert.equal(resolved[id].specifier, specifier, id)
      assert.doesNotMatch(version, /\/experimental\//, id)
      assert.equal((await manifest(join(directory, version.slice(5)))).name, id)
    }
    for (const [id, dep] of Object.entries(resolved)) {
      if (dep.specifier.startsWith('workspace:')) assert.equal(declared[id], dep.specifier, id)
    }
  }
})

test('native tray, About and quit copy retain the chosen language and do not change upstream dictionaries', () => {
  for (const language of ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
    const original = resolveDesktopLocale(language)
    const { id, messages } = productLocale(original)
    assert.equal(id, original.id)
    assert.equal(messages.aboutProduct, 'Prism Dock')
    for (const name of ['openApplication','quitApplication','quitTitle','aboutMenu']) {
      assert.equal(messages[name], original.messages[name].replace('DeepSeek Harness','Prism Dock'))
    }
    assert.equal(original.messages.aboutProduct, 'DeepSeek Harness')
  }
})
const legacyRows = [
  { id: 'agent-default-model', disabled: true },
  { insert: [{ id: 'myarthub-default-model', name: '@myarthub/desktop-plugin/default-model', config: { provider: 'myarthub-responses', model: 'gpt-5.1' } }] },
  { id: 'desktop-product-telemetry', disabled: true },
  { id: 'product-analytics', config: { enabled: false } },
  { id: 'ui-settings-account', disabled: true },
  { insert: [{ id: 'myarthub-client', name: product }] },
]

async function fixture(patch, manifest = {}) {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-official-profile-'))
  const profile = join(root, 'profile')
  const plugin = join(root, 'plugin')
  await mkdir(profile)
  await mkdir(plugin)
  await writeFile(join(plugin, 'marker'), 'owned-plugin')
  await writeFile(join(profile, 'package.json'), JSON.stringify(manifest))
  if (patch !== undefined) await writeFile(join(profile, 'cordis.patch.yml'), patch)
  return { root, profile, plugin }
}

async function ensure(profile, plugin) {
  assert.equal(typeof profileApi.ensureProductProfile, 'function', 'the official profile must install the product bundle independently of its user patch')
  await profileApi.ensureProductProfile(profile, plugin)
}

test('account context keeps the existing hashed account home and persistent browser partition', async () => {
  const api = await import('../src/account-paths.mjs').catch(error => {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return {}
    throw error
  })
  assert.equal(typeof api.resolveAccountContext, 'function', 'account paths must be shared by the official-shell integration')
  const userData = join(tmpdir(), 'existing-myarthub')
  const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  const directory = join(userData, 'accounts', hash)
  assert.deepEqual(api.resolveAccountContext(userData, 'abc'), {
    directory,
    home: join(directory, 'dsh-home'),
    profile: join(directory, 'dsh-home', 'profiles', 'desktop'),
    partition: 'persist:myarthub-' + hash,
  })
})

test('official empty user patch does not suppress the product bundle or discard installed plugins', async () => {
  const { profile, plugin } = await fixture('[]\n', {
    name: 'personal-profile',
    dependencies: { 'personal-plugin': '1.2.3' },
    dsh: { custom: true, profile: { bundles: ['personal-bundle', web, base], custom: 'kept' } },
  })
  await ensure(profile, plugin)
  const manifest = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'personal-profile')
  assert.equal(manifest.dependencies['personal-plugin'], '1.2.3')
  assert.equal(manifest.dependencies[product], 'file:' + plugin)
  assert.equal(manifest.dsh.custom, true)
  assert.equal(manifest.dsh.profile.custom, 'kept')
  assert.deepEqual(manifest.dsh.profile.bundles, [base, web, product, 'personal-bundle'])
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), '[]\n')
  assert.equal(await readFile(join(profile, 'node_modules', '@myarthub', 'desktop-plugin', 'marker'), 'utf8'), 'owned-plugin')
})

test('product bundle configures its defaults below the user patch', async () => {
  const patches = parse(await readFile(new URL('../../../packages/myarthub/client/cordis.patch.yml', import.meta.url), 'utf8'))
  const { data: rows } = applyEntryPatches([
    { id: 'agent-default-model', name: 'default-model', config: { provider: 'deepseek', model: 'deepseek-chat' } },
    { id: 'desktop-product-telemetry', name: 'telemetry' },
    { id: 'product-analytics', name: 'analytics', config: { enabled: true } },
    { id: 'ui-settings-account', name: 'account' },
    { id: 'ui-account-notifications', name: '@deepseek-ai/dsh-client-ui-account-notifications' },
  ], [...patches, { id: 'myarthub-default-model', config: { provider: 'personal', model: 'custom' } }], () => {})
  assert.equal(rows.find(row => row.id === 'agent-default-model').disabled, true)
  assert.equal(rows.find(row => row.id === 'desktop-product-telemetry').disabled, true)
  assert.equal(rows.find(row => row.id === 'product-analytics').disabled, true)
  assert.equal(rows.find(row => row.id === 'product-analytics').config.enabled, false)
  assert.equal(rows.find(row => row.id === 'ui-settings-account').disabled, true)
  assert.equal(rows.find(row => row.id === 'ui-account-notifications').disabled, true)
  assert.equal(rows.find(row => row.id === 'myarthub-client').name, product)
  assert.deepEqual(rows.find(row => row.id === 'myarthub-default-model').config, { provider: 'personal', model: 'custom' })
})

test('legacy generated JSON rows move out of the user patch only after an exact original-byte backup', async () => {
  const original = Buffer.from(JSON.stringify(legacyRows))
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  assert.deepEqual(await readFile(join(profile, 'cordis.patch.myarthub-legacy.backup')), original)
  assert.deepEqual(parse(await readFile(join(profile, 'cordis.patch.yml'), 'utf8')), [
    { id: 'myarthub-default-model', config: { provider: 'myarthub-responses', model: 'gpt-5.1' } },
  ])
  await ensure(profile, plugin)
  assert.deepEqual(await readFile(join(profile, 'cordis.patch.myarthub-legacy.backup')), original)
})

test('migration leaves user YAML bytes, comments and edited product rows unchanged', async () => {
  const owned = '- id: agent-default-model\r\n  disabled: true\r\n'
  const user = '# personal selection\r\n- id: myarthub-default-model\r\n  config: {provider: personal, model: custom}\r\n\r\n# keep exact spacing\r\n- id: product-analytics\r\n  config: { enabled: true, custom: 1 }\r\n'
  const { profile, plugin } = await fixture(owned + user)
  await ensure(profile, plugin)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), user)
  assert.equal(await readFile(join(profile, 'cordis.patch.myarthub-legacy.backup'), 'utf8'), owned + user)
})

test('migration removes selected JSON rows without reserializing retained entries', async () => {
  const retained = '{ "id": "user-row", "config": { "enabled": true } }'
  const original = '[\n' + JSON.stringify(legacyRows[0]) + ',\n' + retained + ',\n' + JSON.stringify(legacyRows[5]) + '\n]\n'
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  const migrated = await readFile(join(profile, 'cordis.patch.yml'), 'utf8')
  assert.ok(migrated.includes(retained))
  assert.deepEqual(parse(migrated), [{ id: 'user-row', config: { enabled: true } }])
})

test('unrelated inserted rows and edited id-targeted overrides stay in the user patch', async () => {
  const rows = [
    { insert: [{ id: 'my-personal-default', name: '@myarthub/desktop-plugin/default-model', config: { provider: 'myarthub-responses', model: 'gpt-5.1' } }] },
    { id: 'agent-default-model', disabled: true, config: { custom: true } },
  ]
  const original = JSON.stringify(rows, null, 2)
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), original)
  await assert.rejects(lstat(join(profile, 'cordis.patch.myarthub-legacy.backup')), { code: 'ENOENT' })
})

test('a personal provider and reasoning preference survive converting the legacy default insert', async () => {
  const config = { provider: 'personal-provider', model: 'custom-model', reasoningEffort: 'high', custom: { enabled: true } }
  const { profile, plugin } = await fixture(JSON.stringify([
    { insert: [{ id: 'myarthub-default-model', name: '@myarthub/desktop-plugin/default-model', config }] },
  ]))
  await ensure(profile, plugin)
  assert.deepEqual(parse(await readFile(join(profile, 'cordis.patch.yml'), 'utf8')), [{ id: 'myarthub-default-model', config }])
})

test('edited reserved inserts that cannot be migrated losslessly stop before changing user files', async () => {
  for (const entry of [
    { id: 'myarthub-client', name: product, config: { custom: true } },
    { id: 'myarthub-default-model', name: '@myarthub/desktop-plugin/default-model', disabled: true, config: { provider: 'personal', model: 'custom' } },
    { id: 'myarthub-default-model', name: 'another-plugin', config: {} },
  ]) {
    const original = JSON.stringify([legacyRows[0], { insert: [entry] }])
    const { profile, plugin } = await fixture(original)
    await assert.rejects(ensure(profile, plugin), /duplicate|重复/i)
    assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), original)
    await assert.rejects(lstat(join(profile, 'cordis.patch.myarthub-legacy.backup')), { code: 'ENOENT' })
  }
})

test('an existing unequal backup stops migration without overwriting either file', async () => {
  const original = JSON.stringify(legacyRows)
  const { profile, plugin } = await fixture(original)
  await writeFile(join(profile, 'cordis.patch.myarthub-legacy.backup'), 'older-backup')
  await assert.rejects(ensure(profile, plugin), /backup|备份/i)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), original)
  assert.equal(await readFile(join(profile, 'cordis.patch.myarthub-legacy.backup'), 'utf8'), 'older-backup')
})

test('a previously created equal backup permits the interrupted migration to finish', async () => {
  const original = JSON.stringify(legacyRows)
  const { profile, plugin } = await fixture(original)
  await writeFile(join(profile, 'cordis.patch.myarthub-legacy.backup'), original)
  await ensure(profile, plugin)
  assert.deepEqual(parse(await readFile(join(profile, 'cordis.patch.yml'), 'utf8')), [
    { id: 'myarthub-default-model', config: { provider: 'myarthub-responses', model: 'gpt-5.1' } },
  ])
})

test('legacy personal default values become a user override without inserting a second service', async () => {
  const original = JSON.stringify([legacyRows[1]])
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  const patches = parse(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'))
  const { data: composed } = applyEntryPatches([
    { id: 'myarthub-default-model', name: '@myarthub/desktop-plugin/default-model', config: {} },
  ], patches, () => {})
  assert.equal(composed.length, 1)
  assert.deepEqual(composed[0].config, { provider: 'myarthub-responses', model: 'gpt-5.1' })
  await ensure(profile, plugin)
  assert.deepEqual(parse(await readFile(join(profile, 'cordis.patch.yml'), 'utf8')), patches)
})

test('migration refuses malformed user YAML without replacing it', async () => {
  const original = '- id: [broken'
  const { profile, plugin } = await fixture(original)
  await assert.rejects(ensure(profile, plugin), /parse|解析|unexpected/i)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), original)
})

test('migration keeps a valid empty array when the old flow sequence has a trailing comma', async () => {
  const original = '[' + JSON.stringify(legacyRows[0]) + ',]\n'
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  assert.deepEqual(parse(await readFile(join(profile, 'cordis.patch.yml'), 'utf8')), [])
})

test('migration rejects non-UTF8 user bytes instead of replacing them during backup or rewrite', async () => {
  const original = Buffer.concat([Buffer.from('- id: agent-default-model\n  disabled: true\n# '), Buffer.from([0xff]), Buffer.from('\n')])
  const { profile, plugin } = await fixture(original)
  await assert.rejects(ensure(profile, plugin), /UTF-?8|encoded data/i)
  assert.deepEqual(await readFile(join(profile, 'cordis.patch.yml')), original)
})

test('migration keeps explicit YAML document markers around the emptied patch', async () => {
  const original = '---\n- id: agent-default-model\n  disabled: true\n...\n'
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), '---\n[]\n...\n')
})

test('an empty official patch becomes a YAML array without moving an explicit document end', async () => {
  const { profile, plugin } = await fixture('---\n...\n')
  await ensure(profile, plugin)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), '---\n[]\n...\n')
})

test('migration retains a UTF8 byte-order mark around a removed block row', async () => {
  const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('- id: agent-default-model\n  disabled: true\n')])
  const { profile, plugin } = await fixture(original)
  await ensure(profile, plugin)
  assert.deepEqual(await readFile(join(profile, 'cordis.patch.yml')), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('[]\n')]))
})

test('migration preserves unrelated YAML anchors and aliases while removing an owned row', async () => {
  const owned = '- id: agent-default-model\n  disabled: true\n'
  const user = '- id: personal-one\n  config: &settings {enabled: true}\n- id: personal-two\n  config: *settings\n'
  const { profile, plugin } = await fixture(owned + user)
  await ensure(profile, plugin)
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), user)
})

async function loadPreload(entry, { url = 'dsh-app://app/', mainFrame = true, argv = [] } = {}) {
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../src/' + entry, import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent',
  })
  const exposed = {}
  const calls = []
  const ipc = new EventEmitter()
  ipc.invoke = async (...args) => { calls.push(args); return { channel: args[0] } }
  ipc.send = (...args) => { calls.push(args) }
  const style = { colorScheme: 'dark', setProperty(name, value) { this[name] = value } }
  const document = { readyState: 'loading', documentElement: { dataset: {}, style, getAttribute: () => null } }
  const context = {
    require: name => {
      assert.equal(name, 'electron')
      return {
        contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value } },
        ipcRenderer: ipc,
        webUtils: { getPathForFile: file => file.hostPath },
      }
    },
    process: { platform: 'linux', isMainFrame: mainFrame, argv },
    location: new URL(url), URL, document, navigation: { addEventListener() {} },
    window: { addEventListener() {}, removeEventListener() {} },
    console,
  }
  vm.runInNewContext(compiled.outputFiles[0].text, context, { filename: entry })
  return { exposed, calls, ipc, document }
}

test('combined preload keeps official local-file and browser bridges beside the restricted product API', async () => {
  const { exposed, calls, document } = await loadPreload('preload.mjs')
  assert.equal(exposed.__DSH_HOST_PATHS__?.pathFor({ hostPath: 'C:\\work\\source.txt' }), 'C:\\work\\source.txt')
  assert.equal(document.documentElement.dataset.platform, 'linux')
  assert.match(document.documentElement.style['--dsh-windows-titlebar-height'], /^\d+px$/)
  assert.equal(typeof exposed.dshDesktopBoot?.ready, 'function')
  assert.equal(typeof exposed.dshDesktop?.browser?.acquire, 'function')
  await exposed.dshDesktop.browser.acquire('workspace-a')
  assert.ok(calls.some(call => call[0] === 'dsh-desktop:browser-acquire' && call[1] === 'workspace-a'))
  assert.equal(typeof exposed.myarthub?.state, 'function')
  assert.equal(exposed.myarthub.login, undefined)
  await exposed.myarthub.imageTask('session-a', 'task-a')
  const request = calls.find(call => call[0] === 'myarthub:action')
  assert.equal(request[1].action, 'image-task')
  assert.deepEqual({ ...request[1].value }, { sessionId: 'session-a', taskId: 'task-a' })
  assert.equal(exposed.myarthub.brandTheme, undefined)
  assert.equal(exposed.myarthub.approve, undefined)
  await exposed.myarthub.studio({ operation: 'generate', scheme:'light', options:{ n:2 } })
  assert.equal(calls.at(-1)[1].action, 'studio')
  assert.deepEqual({ ...calls.at(-1)[1].value }, { operation:'generate', scheme:'dark', options:{ n:2 } })
})

test('product updates retain the sidebar status bridge while hiding channel selection', async () => {
  const { exposed, calls, ipc } = await loadPreload('preload.mjs', { argv: ['--dsh-hide-component-update-entry'] })
  assert.equal(exposed.dshDesktop.updates?.channels, undefined)
  assert.equal(typeof exposed.dshDesktop.updates?.status, 'function')
  await exposed.dshDesktop.updates.status()
  assert.deepEqual(calls.at(-1), ['dsh-desktop:updates-status'])
  const received = []
  const unsubscribe = exposed.dshDesktop.updates.subscribe(value => received.push(value))
  ipc.emit('dsh-desktop:updates-presentation', { sender: 'private' }, { phase: 'available', version: '0.2.2' })
  assert.deepEqual(received, [{ phase: 'available', version: '0.2.2' }])
  unsubscribe()
  ipc.emit('dsh-desktop:updates-presentation', {}, { phase: 'ready', version: '0.2.2' })
  assert.equal(received.length, 1)
  await exposed.dshDesktop.updates.open()
  assert.deepEqual(calls.at(-1), ['dsh-desktop:updates-open'])
  assert.equal(typeof exposed.dshDesktop.browser.acquire, 'function')
  // Prism Dock does not ship an independent update feed for unsigned builds.
  assert.equal(exposed.myarthub.checkClientUpdate, undefined)
})

test('combined preload exposes no product account operations in guest frames or remote pages', async () => {
  for (const options of [
    { url: 'dsh-app://app/', mainFrame: false },
    { url: 'https://myarthub.top/' },
    { url: 'dsh-app://shell/' },
    { url: 'file:///C:/other/index.html' },
  ]) {
    const { exposed } = await loadPreload('preload.mjs', options)
    assert.equal(exposed.myarthub, undefined)
  }
})

test('product state subscriptions hide Electron events and release their listeners', async () => {
  const { exposed, ipc } = await loadPreload('preload.mjs')
  const received = []
  const unsubscribe = exposed.myarthub.onState((...args) => received.push(args))
  ipc.emit('myarthub:state', { sender: 'must-not-cross' }, { account: null })
  assert.equal(received.length, 1)
  assert.equal(received[0].length, 1)
  assert.deepEqual(received[0][0], { account: null })
  unsubscribe()
  ipc.emit('myarthub:state', {}, { account: 'late' })
  assert.equal(received.length, 1)
})

test('login preload accepts only site login, cancellation, network settings and state access', async () => {
  const url = 'file:///C:/MyArtHub/lib/index.html'
  const { exposed, calls } = await loadPreload('login-preload.mjs', {
    url, argv: ['electron', '--myarthub-login-document=' + url],
  })
  assert.deepEqual(Object.keys(exposed.myarthub ?? {}).sort(), ['cancel','login', 'onState', 'openNetworkSettings', 'state'])
  await exposed.myarthub.login('https://fixture.invalid', 'fixture-only')
  assert.equal(calls[0][0], 'myarthub:action')
  assert.equal(calls[0][1].action, 'login')
  assert.deepEqual({...calls[0][1].value}, {origin:'https://fixture.invalid',key:'fixture-only'})
  await exposed.myarthub.cancel()
  assert.equal(calls[1][1].action,'cancel-login')
})

test('login preload denies unrelated local files, subframes and undeclared documents', async () => {
  const declared = 'file:///C:/MyArtHub/lib/index.html'
  for (const options of [
    { url: 'file:///C:/other/index.html', argv: ['--myarthub-login-document=' + declared] },
    { url: declared, mainFrame: false, argv: ['--myarthub-login-document=' + declared] },
    { url: declared },
    { url: 'https://myarthub.top/', argv: ['--myarthub-login-document=https://myarthub.top/'] },
  ]) {
    const { exposed } = await loadPreload('login-preload.mjs', options)
    assert.equal(exposed.myarthub, undefined)
  }
})
