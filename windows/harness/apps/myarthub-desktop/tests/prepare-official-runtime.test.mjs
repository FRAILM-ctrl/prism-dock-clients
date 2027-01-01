import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyDesktopRuntime } from '../../desktop/lib/types/runtime-tree.js'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../desktop/lib/types/host-protocol.js'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const productVersion = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8')).version
const kernel = JSON.parse(await readFile(join(appRoot, 'source-lock.json'), 'utf8')).version
const nodeVersion = JSON.parse(await readFile(new URL('../../../scripts/primary-runtime/lock.json', import.meta.url), 'utf8')).nodeVersion

async function fixture({ leafVersion = kernel, missing = false } = {}) {
  const fixtures = join(appRoot, '.desktop-build', 'runtime-preparation-tests')
  await mkdir(fixtures, { recursive: true })
  const root = await mkdtemp(join(fixtures, 'case-'))
  const source = join(root, 'source')
  const externalSource = join(root, 'external')
  const plugin = join(root, 'plugin')
  const stage = join(root, 'prepared')
  const put = async (base, name, contents) => {
    const path = join(base, name)
    await mkdir(resolve(path, '..'), { recursive: true })
    await writeFile(path, typeof contents === 'string' ? contents : JSON.stringify(contents))
  }
  const packages = {
    '@deepseek-ai/dsh': { version: kernel, dependencies: {
      '@deepseek-ai/dsh-test-leaf': 'workspace:*', '@deepseek-ai/dsh-test-nested': 'workspace:*',
    } },
    '@deepseek-ai/dsh-desktop-host': { version: kernel },
    '@deepseek-ai/dsh-test-leaf': { version: leafVersion, dependencies: missing ? { 'missing-runtime-dependency': '^1' } : {} },
    '@deepseek-ai/cordis': { version: '4.0.0' },
    '@deepseek-ai/libreoffice-kit': { version: '0.1.5', optionalDependencies: { '@deepseek-ai/libreoffice-kit-win32-x64': '0.1.5' } },
    '@deepseek-ai/libreoffice-kit-win32-x64': { version: '0.1.5' },
    '@deepseek-ai/libreoffice-kit-wasm': { version: '0.1.5' },
    '@myarthub/desktop-plugin': { version: '0.0.1' },
  }
  for (const [name, metadata] of Object.entries(packages)) {
    await put(source, 'node_modules/' + name + '/package.json', {
      name, ...metadata, scripts: { prepack: 'not executed' }, devDependencies: { unused: '*' },
    })
    await put(source, 'node_modules/' + name + '/lib/index.js', '// inert fixture\n')
  }
  await put(source, 'node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-test-nested/package.json', {
    name: '@deepseek-ai/dsh-test-nested', version: kernel,
  })
  await put(source, 'node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-test-nested/lib/index.js', '// nested fixture\n')
  await put(source,'node_modules/@deepseek-ai/dsh-desktop-host/cordis.patch.yml','[]')
  await put(source, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js', '// inert fixture\n')
  await put(source, 'node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js', '// inert fixture\n')
  await put(source, 'node_modules/@deepseek-ai/libreoffice-kit-win32-x64/prebuilds.json', {})
  await put(source, 'node_modules/@myarthub/desktop-plugin/lib/stale.mjs', '// must not ship\n')
  await put(plugin, 'package.json', { name: '@myarthub/desktop-plugin', version: '0.1.2', type: 'module' })
  await put(plugin, 'cordis.patch.yml', '[]\n')
  for (const id of ['en','zh','ja','es','fr','de','ru','pt']) {
    await put(plugin, 'locale/' + id + '.json', { meta: { title: 'Prism Dock', description: 'fixture-' + id } })
  }
  await put(plugin, 'locale/unused.json', {})
  for (const name of ['plugin.mjs', 'default-model.mjs', 'client.js']) await put(plugin, 'lib/' + name, 'current-' + name)
  await put(externalSource, 'versions.json', { schemaVersion: 1, node: nodeVersion, pnpm: '11.28.5' })
  await put(externalSource, 'primary-runtime/runtime.json', {
    desktopVersion: productVersion, platform: 'win32', arch: 'x64', node: nodeVersion, pnpm: '11.28.5',
    python: '3.12.14', pythonPackages: { numpy: '2.3.5' },
  })
  for (const name of ['node/bin/node.exe', 'pnpm/bin/pnpm.mjs', 'python/python.exe']) {
    await put(externalSource, 'primary-runtime/dependencies/' + name, 'inert fixture\n')
  }
  return { root, source, externalSource, stage, plugin, put }
}

test('runtime preparation seals the pinned kernel and replaces the cached plugin with current built resources', async () => {
  const f = await fixture()
  const { prepareOfficialRuntime } = await import('../scripts/prepare-official-runtime.mjs')
  const result = await prepareOfficialRuntime(f)
  const dsh = join(f.stage, 'dsh')
  const descriptor = await verifyDesktopRuntime(dsh, kernel, { platform: 'win32', arch: 'x64' })
  assert.equal(result.runtime, dsh)
  assert.equal(descriptor.sharedPackages.some(pkg=>pkg.name==='@deepseek-ai/libreoffice-kit-wasm'),false)
  assert.equal(result.externalRuntime, join(f.stage, 'runtime'))
  assert.equal(result.smokeTested, false)
  assert.equal(descriptor.release.hostProtocolVersion, DESKTOP_HOST_PROTOCOL_VERSION)
  assert.equal(descriptor.release.nodeVersion, nodeVersion)
  assert.ok(descriptor.sharedPackages.some(entry => entry.name === '@deepseek-ai/cordis' && entry.version === '4.0.0'))
  assert.equal(descriptor.sharedPackages.some(entry => entry.name === '@deepseek-ai/dsh-test-nested'), false)
  await access(join(dsh, 'node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-test-nested/lib/index.js'))
  assert.equal(await readFile(join(dsh, 'node_modules/@myarthub/desktop-plugin/lib/plugin.mjs'), 'utf8'), 'current-plugin.mjs')
  const locales = join(dsh, 'node_modules/@myarthub/desktop-plugin/locale')
  assert.equal(JSON.parse(await readFile(join(locales, 'zh.json'), 'utf8')).meta.description, 'fixture-zh')
  await assert.rejects(access(join(locales, 'unused.json')), { code: 'ENOENT' })
  await assert.rejects(access(join(dsh, 'node_modules/@myarthub/desktop-plugin/lib/stale.mjs')), { code: 'ENOENT' })
  const transformed = JSON.parse(await readFile(join(dsh, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
  assert.equal(transformed.scripts, undefined)
  assert.deepEqual(transformed.devDependencies, { unused: '*' })
  const launcher = await readFile(join(f.stage, 'runtime/cli/bin/dsh.cmd'), 'utf8')
  assert.match(launcher, /Prism Dock\.exe/)
  assert.doesNotMatch(launcher, /DeepSeek Harness\.exe/)
  const pathScript = await readFile(join(f.stage, 'runtime/cli/command-path.ps1'), 'utf8')
  assert.match(pathScript, /Software\\PrismDock\\Command/)
  for (const name of ['bin/node.cmd', 'cli/command-manager.js']) await access(join(f.stage, 'runtime', name))
  assert.equal(await readFile(join(f.source, 'node_modules/@myarthub/desktop-plugin/lib/stale.mjs'), 'utf8'), '// must not ship\n')
  await f.put(dsh, 'node_modules/@deepseek-ai/dsh/lib/index.js', 'tampered\n')
  await assert.rejects(verifyDesktopRuntime(dsh, kernel, { platform: 'win32', arch: 'x64' }), /integrity verification failed/)
})

test('runtime preparation refuses an existing stage without changing its files', async () => {
  const f = await fixture()
  await f.put(f.stage, 'retain.txt', 'retain existing evidence')
  const { prepareOfficialRuntime } = await import('../scripts/prepare-official-runtime.mjs')
  await assert.rejects(prepareOfficialRuntime(f), /stage.*must not exist/i)
  assert.equal(await readFile(join(f.stage, 'retain.txt'), 'utf8'), 'retain existing evidence')
  await assert.rejects(access(join(f.stage, 'dsh')), { code: 'ENOENT' })
})

test('runtime preparation rejects stale release leaves before creating a stage', async () => {
  const f = await fixture({ leafVersion: '0.2.1-alpha.1' })
  const { prepareOfficialRuntime } = await import('../scripts/prepare-official-runtime.mjs')
  await assert.rejects(prepareOfficialRuntime(f), error => /dsh-test-leaf.*0\.2\.1-alpha\.1/.test(error.message) && error.message.includes(kernel))
  await assert.rejects(access(f.stage), { code: 'ENOENT' })
})

test('runtime preparation rejects an incomplete required dependency closure', async () => {
  const f = await fixture({ missing: true })
  const { prepareOfficialRuntime } = await import('../scripts/prepare-official-runtime.mjs')
  await assert.rejects(prepareOfficialRuntime(f), /missing-runtime-dependency.*missing/)
  await assert.rejects(access(f.stage), { code: 'ENOENT' })
})

test('runtime preparation rejects a stage alias into its source', async () => {
  const f = await fixture()
  const alias = join(f.root, 'source-alias')
  await symlink(f.source, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const { prepareOfficialRuntime } = await import('../scripts/prepare-official-runtime.mjs')
  await assert.rejects(prepareOfficialRuntime({ ...f, stage: join(alias, 'new-stage') }), /outside.*inputs/i)
})
