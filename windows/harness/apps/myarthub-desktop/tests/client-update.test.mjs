import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { assertStableClientVersion, myArtHubUpdateConfiguration } from '../src/client-update-config.mjs'
import { createGiteeUpdateManifest } from '../scripts/prepare-gitee-update.mjs'

const require = createRequire(new URL('../../desktop/package.json', import.meta.url))
const { GenericProvider } = require('electron-updater/out/providers/GenericProvider.js')
const r2Root = 'https://download.myarthub.top'

test('stable manifest CLIs reject an older installer and preserve the existing output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-update-cli-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const filename = 'MyArtHub-0.1.12-windows-x64-unsigned.exe'
  const installer = join(root, filename)
  await writeFile(installer, 'Synthetic updater CLI bytes.\n')
  for (const name of ['prepare-client-update', 'prepare-gitee-update']) {
    const output = join(root, `${name}.yml`)
    const original = 'version: 0.1.12\n'
    await writeFile(output, original)
    const args = [fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url)), '--installer', installer,
      '--download-url', `${r2Root}/releases/0.1.12/abcdef12/${filename}`, '--out', output]
    const result = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
    assert.equal(result.error, undefined)
    assert.equal(result.signal, null)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Installer URL must match this product version/)
    assert.equal(await readFile(output, 'utf8'), original)
  }
})

test('new clients use the independent R2 stable feed', () => {
  assert.deepEqual(myArtHubUpdateConfiguration('0.1.11'), {
    publish: [{ provider: 'generic', url: `${r2Root}/updates/win-x64/`, channel: 'latest' }],
    extraMetadata: { dshDesktopUpdateChannel: 'stable' },
  })
})

test('preview clients use a separate beta feed and cache', () => {
  assert.deepEqual(myArtHubUpdateConfiguration('0.1.13-beta.1'), {
    publish: [{ provider: 'generic', url: `${r2Root}/preview/win-x64/`, channel: 'beta' }],
    extraMetadata: { dshDesktopUpdateChannel: 'stable' },
  })
})

test('old Gitee and new R2 clients resolve the same verified R2 installer', async t => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-r2-update-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const filename = 'MyArtHub-0.1.11-windows-x64-unsigned.exe'
  const installer = join(root, filename)
  const bytes = Buffer.from('Synthetic update package; not an executable.\n')
  await writeFile(installer, bytes)
  const url = `${r2Root}/releases/0.1.11/abcdef12/${filename}`
  const now = new Date('2026-11-01T00:00:00Z')
  const metadata = parse(await createGiteeUpdateManifest({ version: '0.1.11', installer, downloadUrl: url, now }))
  assert.equal(metadata.version, '0.1.11')
  assert.equal(metadata.path, url)
  assert.equal(metadata.releaseDate, now.toISOString())
  assert.deepEqual(metadata.files, [{ url, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') }])
  for (const feed of [
    'https://gitee.com/myarthub/myarthub-harness/raw/updates/win-x64/',
    `${r2Root}/updates/win-x64/`,
  ]) {
    const provider = new GenericProvider({ provider: 'generic', url: feed }, { channel: 'latest' }, { platform: 'win32' })
    assert.equal(provider.resolveFiles(metadata)[0].url.href, url)
  }
})

test('R2 update metadata rejects another origin, version, mutable path or filename', async t => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-r2-update-reject-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const filename = 'MyArtHub-0.1.11-windows-x64-unsigned.exe'
  const installer = join(root, filename)
  await writeFile(installer, 'Synthetic update bytes.\n')
  const valid = `${r2Root}/releases/0.1.11/abcdef12/${filename}`
  for (const url of [
    valid.replace('https:', 'http:'), valid.replace('download.myarthub.top', 'download.myarthub.top.example.org'),
    valid.replace('https://', 'https://name:password@'), valid + '?token=private', valid + '#fragment',
    valid.replace('/0.1.11/', '/0.1.12/'), valid.replace('/abcdef12/', '/latest/'),
    valid.replace(filename, 'other.exe'), valid.replace('/releases/', '/private/'),
  ]) await assert.rejects(createGiteeUpdateManifest({ version: '0.1.11', installer, downloadUrl: url }))
  await assert.rejects(createGiteeUpdateManifest({ version: '0.1.11', installer,
    downloadUrl: `https://gitee.com/myarthub/myarthub-harness/releases/download/v0.1.12/${filename}` }))
})

test('Gitee metadata hashes actual installer bytes and identifies the independent product version', async t => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-update-test-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const installer = join(root, 'MyArtHub-0.1.10.exe')
  const bytes = Buffer.from('Isolated synthetic installer fixture; not an executable.\n')
  await writeFile(installer, bytes)
  const url = 'https://gitee.com/myarthub/myarthub-harness/releases/download/v0.1.10/MyArtHub-0.1.10.exe'
  const now = new Date('2026-10-30T00:00:00Z')
  const manifest = parse(await createGiteeUpdateManifest({ version: '0.1.10', installer, downloadUrl: url, now }))
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  assert.equal(manifest.version, '0.1.10')
  assert.deepEqual(manifest.files, [{ url, size: bytes.length, sha512 }])
  assert.equal(manifest.path, url)
  assert.equal(manifest.sha512, sha512)
  assert.equal(manifest.releaseDate, now.toISOString())
  await assert.rejects(createGiteeUpdateManifest({ version: '0.1.10', installer,
    downloadUrl: 'https://download.deepseek.com/installer.exe' }), /MyArtHub Gitee repository/)
  await assert.rejects(createGiteeUpdateManifest({ version: '0.1.10', installer,
    downloadUrl: url.replace('MyArtHub-0.1.10.exe', 'wrong.exe') }), /filename/)
})

test('stable product updates reject kernel prerelease and malformed versions', () => {
  assert.equal(assertStableClientVersion('0.1.9'), '0.1.9')
  for (const version of ['0.2.1-rc.5', 'v0.1.10', '01.1.10', '', undefined]) {
    assert.throws(() => assertStableClientVersion(version), /stable product version/)
  }
})
