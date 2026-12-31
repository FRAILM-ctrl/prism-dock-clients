import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, realpath, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { ensureProductProfile, mergeProfile } from '../src/profile.mjs'

const remote = 'ds-harness-remote'

test('bundled Remote is loaded once while keeping user bundles and installed dependency metadata', () => {
  const current = { dependencies: { [remote]: '0.6.5', custom: '1.2.3' },
    dsh: { profile: { bundles: [remote, 'custom', remote] } } }
  const merged = mergeProfile(current, 'C:/bundle/product', 'C:/bundle/remote')
  assert.equal(merged.dsh.profile.bundles.filter(name => name === remote).length, 1)
  assert.equal(merged.dependencies[remote], 'file:C:/bundle/remote')
  assert.equal(merged.dependencies.custom, '1.2.3')
  assert.ok(merged.dsh.profile.bundles.indexOf(remote) < merged.dsh.profile.bundles.indexOf('@myarthub/desktop-plugin'))
  assert.deepEqual(mergeProfile(merged, 'C:/bundle/product', 'C:/bundle/remote'), merged)
  assert.equal(current.dependencies[remote], '0.6.5')
})

test('Remote preinstallation and relocation preserve account authorization and user disabled configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-bundled-remote-'))
  const profile = join(root, 'account', 'profiles', 'desktop'), product = join(root, 'product')
  const first = join(root, 'remote-1'), next = join(root, 'remote-2')
  await mkdir(profile, { recursive: true }); await mkdir(product); await mkdir(first); await mkdir(next)
  const userPatch = '- id: ds-harness-remote\n  disabled: true\n  config:\n    deviceName: My existing computer\n'
  await writeFile(join(profile, 'cordis.patch.yml'), userPatch)
  await writeFile(join(root, 'account', 'authorization-fixture'), 'opaque-existing-authorization')
  await ensureProductProfile(profile, product, first)
  assert.equal(await realpath(join(profile, 'node_modules', remote)), await realpath(first))
  await ensureProductProfile(profile, product, next)
  assert.equal(await realpath(join(profile, 'node_modules', remote)), await realpath(next))
  assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), userPatch)
  assert.equal(await readFile(join(root, 'account', 'authorization-fixture'), 'utf8'), 'opaque-existing-authorization')
})

test('owned Remote defaults enable only the DSH Host and retain upstream connection service', async () => {
  const rows = parse(await readFile(new URL('../../../packages/myarthub/client/cordis.patch.yml', import.meta.url), 'utf8'))
  const row = rows.find(row => row.id === remote)
  assert.ok(row, 'the product layer must override the bundled Remote defaults')
  assert.equal(row.config.role, 'host')
  assert.equal(row.config.serverUrl, 'https://dsh.r2049.cn')
  assert.equal(row.config.hostControl.enabled, true, 'phone access to this Harness Host must be enabled')
  for (const key of ['codex', 'cursor', 'acp', 'terminal', 'remoteTools']) assert.equal(row.config[key].enabled, false, key)
})

test('a Remote disabled in plugin management remains disabled across restarts', () => {
  const current = { dependencies: { [remote]: '0.6.5' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@myarthub/desktop-plugin'] } } }
  const merged = mergeProfile(current, 'C:/bundle/product', 'C:/bundle/remote')
  assert.ok(!merged.dsh.profile.bundles.includes(remote))
  assert.ok(!mergeProfile(merged, 'C:/bundle/product', 'C:/bundle/remote').dsh.profile.bundles.includes(remote))
})

test('a normal hoisted manual install is backed up before switching to the bundled package', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-manual-remote-'))
  const profile = join(root, 'profile'), product = join(root, 'product'), bundled = join(root, 'bundled')
  const manual = join(profile, 'node_modules', remote)
  await mkdir(manual, { recursive: true }); await mkdir(product); await mkdir(bundled)
  await writeFile(join(manual, 'package.json'), JSON.stringify({name:remote,version:'0.6.4'}))
  await writeFile(join(manual, 'personal-source-marker'), 'preserve this installed package')
  await writeFile(join(profile, 'package.json'), JSON.stringify({dependencies:{[remote]:'0.6.4'},dsh:{profile:{bundles:[remote]}}}))
  await ensureProductProfile(profile, product, bundled)
  assert.equal(await realpath(manual), await realpath(bundled))
  const backup = (await readdir(profile)).find(name => name.startsWith('.myarthub-remote-backup-'))
  assert.ok(backup)
  assert.equal(await readFile(join(profile, backup, 'package', 'personal-source-marker'), 'utf8'), 'preserve this installed package')
})
