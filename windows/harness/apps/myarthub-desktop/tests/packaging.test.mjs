import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { createElectronBuilderConfig } from '../../desktop/scripts/electron-builder-config.mjs'
import { FOCUS_PATCH_REVISION, PATCHED_ELECTRON_VERSION } from '../../desktop/packaging/electron-focus-patch/patch.ts'
import { writeDesktopRuntime } from '../../desktop/lib/types/runtime-tree.js'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../desktop/lib/types/host-protocol.js'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const productVersion = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8')).version
const kernel = JSON.parse(await readFile(join(appRoot, 'source-lock.json'), 'utf8')).version
const nodeVersion = JSON.parse(await readFile(new URL('../../../scripts/primary-runtime/lock.json', import.meta.url), 'utf8')).nodeVersion

const remoteLock = JSON.parse(await readFile(join(appRoot, 'remote-lock.json'), 'utf8'))
async function fixture(version = kernel, remoteVersion = remoteLock.version, omit = '') {
  const directory = join(appRoot, '.desktop-build', 'packaging-tests')
  await mkdir(directory, { recursive: true })
  const root = await mkdtemp(join(directory, 'case-'))
  const runtime = join(root, 'dsh')
  const external = join(root, 'runtime')
  const electron = join(root, 'electron')
  async function file(path, content) {
    await mkdir(resolve(path, '..'), { recursive: true })
    await writeFile(path, content)
  }
  const shared = ['@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop-host']
  for (const name of shared) {
    await file(join(runtime, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, type: 'module' }))
  }
  const host = join(runtime, 'node_modules', '@deepseek-ai/dsh-desktop-host', 'lib')
  await file(join(host, '..','cordis.patch.yml'), '[]')
  await file(join(host, 'index.js'), '// Inert test fixture.\n')
  await file(join(host, 'cli.js'), '// Inert test fixture.\n')
  await file(join(runtime, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-runtime', version }))
  await file(join(runtime, 'node_modules/ds-harness-remote/package.json'), JSON.stringify({ name: 'ds-harness-remote', version: remoteVersion }))
  await file(join(runtime, 'node_modules/ds-harness-remote/dist/index.js'), '// inert Remote fixture')
  await file(join(runtime, 'node_modules/ds-harness-remote/LICENSE'), 'MIT fixture')
  await file(join(runtime, 'myarthub-remote.json'), JSON.stringify({ ...remoteLock, sourceArchiveVerified: true }))
  await file(join(runtime, 'node_modules/sharp/index.js'), '// sealed fixture')
  const native = join(runtime, 'node_modules/@img/sharp-win32-x64')
  await file(join(native, 'package.json'), JSON.stringify({ name: '@img/sharp-win32-x64', exports: { './sharp.node': './lib/sharp.node' } }))
  await file(join(native, 'lib/sharp.node'), 'inert fixture')
  if (omit !== 'vips') await file(join(native, 'lib/libvips.dll'), 'inert fixture')
  writeDesktopRuntime(runtime, {
    schemaVersion: 1, version, hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION, nodeVersion, pnpmVersion: '11.28.5',
  }, shared, { platform: 'win32', arch: 'x64' })
  await file(join(external, 'versions.json'), JSON.stringify({ schemaVersion: 1, node: nodeVersion, pnpm: '11.28.5' }))
  await file(join(external, 'primary-runtime', 'runtime.json'), JSON.stringify({
    desktopVersion: productVersion, platform: 'win32', arch: 'x64', node: nodeVersion, pnpm: '11.28.5',
    python: '3.12.14', pythonPackages: { numpy: '2.3.5' },
  }))
  for (const path of ['bin/node.cmd', 'cli/bin/dsh.cmd', 'cli/command-manager.js', 'cli/command-path.ps1',
    'primary-runtime/dependencies/node/bin/node.exe', 'primary-runtime/dependencies/pnpm/bin/pnpm.mjs',
    'primary-runtime/dependencies/python/python.exe']) await file(join(external, path), 'inert fixture\n')
  await file(join(electron, 'electron.exe'), 'inert fixture\n')
  await file(join(electron, 'version'), PATCHED_ELECTRON_VERSION)
  if (omit !== 'receipt') await file(electron + '.focus.json', JSON.stringify({
    schemaVersion: 1, platform: 'win32', arch: 'x64', version: PATCHED_ELECTRON_VERSION,
    revision: FOCUS_PATCH_REVISION, sha256: createHash('sha256').update('inert fixture\n').digest('hex'),
  }))
  return {
    root, runtime, external, electron,
    environment: {
      MYARTHUB_DESKTOP_RUNTIME_DIR: runtime,
      MYARTHUB_DESKTOP_EXTERNAL_RUNTIME_DIR: external,
      MYARTHUB_DESKTOP_ELECTRON_DIR: electron,
      MYARTHUB_DESKTOP_OUTPUT_DIR: join(root, 'output'),
    },
  }
}

test('an unsigned distribution can explicitly omit mandatory policy without inventing a service origin', () => {
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'top.myarthub.desktop.preview',
    DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_TARGET_PLATFORM: 'win32',
    DSH_DESKTOP_TARGET_ARCH: 'x64',
  }, 'win32', 'x64', undefined, undefined, { policy: false })
  assert.equal(config.publish, null)
  assert.equal(Object.hasOwn(config.extraMetadata, 'dshMandatoryUpdatePolicy'), false)
  assert.equal(config.nsis.oneClick, false)
  assert.ok(config.nsis.include.replaceAll('\\', '/').endsWith('apps/desktop/scripts/installer.nsh'))
})

test('the ordinary upstream distribution still requires its mandatory policy configuration', () => {
  assert.throws(() => createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: 'com.example.ordinary',
    DSH_DESKTOP_UNSIGNED: '1',
  }, 'win32', 'x64'), /DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN/)
})

test('Prism Dock uses its own Windows identity and no published update source', async () => {
  const f = await fixture()
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const before = await readFile(join(f.runtime, 'desktop-runtime.json'), 'utf8')
  const config = await createMyArtHubBuilderConfig({
    ...f.environment,
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
    DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN: 'https://download.deepseek.com',
    DSH_DESKTOP_BUILD_VERSION: '99.0.0',
  })
  assert.equal(config.extraMetadata.name, '@prism-dock/desktop')
  assert.equal(config.extraMetadata.version, productVersion)
  assert.equal(config.extraMetadata.main, 'lib/main.mjs')
  assert.equal(config.productName, 'Prism Dock')
  assert.equal(config.appId, 'com.shenqivip.prismdock.harness')
  assert.deepEqual(config.protocols,[{name:'Prism Dock',schemes:['prism-dock']}])
  assert.equal(config.artifactName,'Prism-Dock-${version}-windows-${arch}-unsigned.${ext}')
  const require=createRequire(new URL('../package.json',import.meta.url))
  const {AppInfo}=require('app-builder-lib/out/appInfo.js')
  const appInfo=new AppInfo({metadata:config.extraMetadata,config,devMetadata:{}})
  assert.notEqual(appInfo.updaterCacheDirName,'@myarthubdesktop-updater')
  assert.equal(config.publish, null)
  assert.equal(config.extraMetadata.dshDesktopUpdateChannel, 'stable')
  assert.equal(Object.hasOwn(config.extraMetadata, 'dshMandatoryUpdatePolicy'), false)
  assert.equal(config.win.forceCodeSigning, false)
  assert.ok(config.artifactName.includes('unsigned'))
  assert.equal(config.electronDist, f.electron)
  assert.equal(config.directories.output, f.environment.MYARTHUB_DESKTOP_OUTPUT_DIR)
  assert.ok(config.files.includes('!node_modules/**/*'))
  assert.ok(config.files.some(entry => entry.to === 'dsh' && entry.from === f.runtime))
  assert.ok(config.files.some(entry => entry.to === 'renderer' && entry.from.endsWith(join('desktop', 'renderer'))))
  assert.ok(config.extraResources.some(entry => entry.to === 'runtime' && entry.from === f.external))
  assert.ok(config.extraResources.some(entry => entry.to === 'myarthub-plugin'))
  assert.deepEqual(config.extraResources.find(entry => entry.to === 'pet-packs'), {
    from: join(appRoot, 'resources', 'pet-packs'), to: 'pet-packs', filter: ['dsh-dafeiyu.zip', 'LICENSE.txt'],
  })
  assert.ok(config.nsis.include.endsWith(join('myarthub-desktop', 'resources', 'official-installer.nsh')))
  for (const hook of ['beforeBuild', 'beforePack', 'afterPack', 'afterSign']) assert.equal(typeof config[hook], 'function')
  assert.equal(await readFile(join(f.runtime, 'desktop-runtime.json'), 'utf8'), before)
})

test('MyArtHub requires explicit prepared input and never defaults to the legacy cache', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  await assert.rejects(createMyArtHubBuilderConfig({}), /MYARTHUB_DESKTOP_RUNTIME_DIR/)
  const f = await fixture()
  const raw = join(f.root, 'unsealed')
  await mkdir(raw)
  await assert.rejects(createMyArtHubBuilderConfig({ ...f.environment, MYARTHUB_DESKTOP_RUNTIME_DIR: raw }), /desktop-runtime.json/)
})

test('an incomplete Studio decoder is rejected even when that incomplete tree was sealed', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const f = await fixture(kernel, remoteLock.version, 'vips')
  await assert.rejects(createMyArtHubBuilderConfig(f.environment), /sharp runtime/)
})

test('an absent, mismatched or stale Windows focus record cannot approve an Electron input', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const unprepared = await fixture(kernel, remoteLock.version, 'receipt')
  await assert.rejects(createMyArtHubBuilderConfig(unprepared.environment), /focus\.json/)
  const f = await fixture()
  const filename = f.electron + '.focus.json'
  const record = JSON.parse(await readFile(filename, 'utf8'))
  for (const change of [{ version: '1.0.0' }, { arch: 'arm64' }, { revision: 'previous' }]) {
    await writeFile(filename, JSON.stringify({ ...record, ...change }))
    await assert.rejects(createMyArtHubBuilderConfig(f.environment), /focus preparation/)
  }
  await writeFile(filename, JSON.stringify(record))
  await writeFile(join(f.electron, 'electron.exe'), 'a different fixture')
  await assert.rejects(createMyArtHubBuilderConfig(f.environment), /focus preparation/)
})

test('packaging refuses a sealed runtime containing an unpinned Remote version', async () => {
  const f = await fixture(kernel, '0.6.4')
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  await assert.rejects(createMyArtHubBuilderConfig(f.environment), { message: 'MyArtHub requires bundled Remote ' + remoteLock.version + ' from its verified npm archive' })
})

test('MyArtHub rejects changed sealed bytes before handing a runtime to electron-builder', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const f = await fixture()
  await writeFile(join(f.runtime, 'node_modules', '@deepseek-ai/dsh-desktop-host', 'lib', 'index.js'), 'changed\n')
  await assert.rejects(createMyArtHubBuilderConfig(f.environment), /integrity verification failed/)
})

test('MyArtHub refuses a different kernel generation even when its inventory is valid', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const f = await fixture('0.2.1-alpha.1')
  await assert.rejects(createMyArtHubBuilderConfig(f.environment), error => error.message.includes('expected ' + kernel))
})

test('MyArtHub requires the official command runtime layout and a new output directory', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const f = await fixture()
  await mkdir(f.environment.MYARTHUB_DESKTOP_OUTPUT_DIR)
  await assert.rejects(createMyArtHubBuilderConfig(f.environment), /output.*must not exist/i)
  const incomplete = join(f.root, 'incomplete-runtime')
  await mkdir(incomplete)
  await assert.rejects(createMyArtHubBuilderConfig({
    ...f.environment, MYARTHUB_DESKTOP_OUTPUT_DIR: join(f.root, 'another-output'), MYARTHUB_DESKTOP_EXTERNAL_RUNTIME_DIR: incomplete,
  }), /versions.json|node.cmd/)
})

test('MyArtHub refuses external runtime source staging that would register recursive cleanup', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const outside = await mkdtemp(join(tmpdir(), 'myarthub-packaging-outside-'))
  await assert.rejects(createMyArtHubBuilderConfig({ MYARTHUB_DESKTOP_RUNTIME_DIR: outside }), /inside apps.myarthub-desktop/)
})

test('output path aliases cannot place builder output inside sealed prepared inputs', async () => {
  const { createMyArtHubBuilderConfig } = await import('../electron-builder.config.mjs')
  const f = await fixture()
  const alias = join(f.root, 'output-alias')
  await symlink(f.runtime, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(createMyArtHubBuilderConfig({
    ...f.environment, MYARTHUB_DESKTOP_OUTPUT_DIR: join(alias, 'new-output'),
  }), /outside the prepared inputs/)
})

test('the packaging check validates explicit inputs without write or child-process permission', async () => {
  const f = await fixture()
  const script = join(appRoot, 'scripts', 'package-windows.mjs')
  const checked = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', script, '--check'], {
    cwd: appRoot, encoding: 'utf8', env: { ...process.env, ...f.environment }, windowsHide: true,
  })
  assert.equal(checked.status, 0, checked.stderr)
  const summary = JSON.parse(checked.stdout)
  assert.equal(summary.version, productVersion)
  assert.equal(summary.kernel, kernel)
  assert.equal(summary.publish, false)
  assert.equal(summary.updateFeed, null)
  assert.equal(summary.updateChannel, null)
  assert.equal(summary.mandatoryPolicy, false)
  assert.equal(summary.packaged, false)
})

test('the packaging entry rejects unprepared input and the removed template-generation mode', () => {
  const script = join(appRoot, 'scripts', 'package-windows.mjs')
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MYARTHUB_DESKTOP_')))
  for (const [args, expected] of [[['--check'], /MYARTHUB_DESKTOP_RUNTIME_DIR/], [['--prepare-only'], /Unknown option.*prepare-only/]]) {
    const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', script, ...args], {
      cwd: appRoot, encoding: 'utf8', env: environment, windowsHide: true,
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, expected)
  }
})

test('the installer entry validates sealed inputs instead of silently using a legacy installer', () => {
  const script = join(appRoot, 'scripts', 'package-windows.mjs')
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('MYARTHUB_DESKTOP_')))
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', script], {
    cwd: appRoot, encoding: 'utf8', windowsHide: true, env: environment,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /MYARTHUB_DESKTOP_RUNTIME_DIR/)
})

test('the retired manual executable-resource editor refuses execution without write permission', () => {
  const script = join(appRoot, 'scripts', 'finish-win-resources.mjs')
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', script], {
    cwd: appRoot, encoding: 'utf8', windowsHide: true,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /retired.*package:win/s)
})

test('unsigned packaging removes inherited signing identities and certificate credentials', async () => {
  const { unsignedPackagingEnvironment } = await import('../scripts/package-windows.mjs')
  const input = {
    PATH: 'retained-path',
    MYARTHUB_DESKTOP_RUNTIME_DIR: 'retained-runtime',
    CSC_LINK: 'certificate.pfx',
    CSC_KEY_PASSWORD: 'private',
    WIN_CSC_LINK: 'windows-certificate.pfx',
    WIN_CSC_KEY_PASSWORD: 'private-windows',
    csc_link: 'case-insensitive-certificate.pfx',
    DSH_DESKTOP_WINDOWS_TOKEN_PIN: 'private-pin',
    DSH_DESKTOP_WINDOWS_CER_FILE: 'token.cer',
    CSC_IDENTITY_AUTO_DISCOVERY: 'true',
  }
  const environment = unsignedPackagingEnvironment(input)
  assert.deepEqual(environment, {
    PATH: 'retained-path',
    MYARTHUB_DESKTOP_RUNTIME_DIR: 'retained-runtime',
    ELECTRON_BUILDER_7Z_FILTER: 'BCJ',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  })
  assert.equal(input.CSC_LINK, 'certificate.pfx')
})
