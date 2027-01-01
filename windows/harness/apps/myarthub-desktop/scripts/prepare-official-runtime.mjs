/** Seal an explicit cached closure in a new stage without installs, execution, or cleanup. */
import { existsSync } from 'node:fs'
import { access, copyFile, cp, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { SHIPPED_LOCALE_IDS } from '../../../scripts/shipped-locales.ts'
import { prepareRuntimeManifests } from '../../desktop/scripts/prepare-runtime-manifests.ts'
import { prepareDesktopCli } from '../../desktop/scripts/prepare-cli.ts'
import { desktopRuntimeFileExclusion } from '../../desktop/scripts/runtime-file-policy.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../desktop/lib/types/host-protocol.js'
import { parseDesktopRelease } from '../../desktop/lib/types/release.js'
import { writeDesktopRuntime, verifyDesktopRuntime } from '../../desktop/lib/types/runtime-tree.js'
import { DESKTOP_HOST_RUNTIME_FILES } from '../../desktop/lib/types/core-package-set.js'
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/lib/index.js'
import { officePackageDirectories, selectOfficeEngine } from '../../../scripts/libreoffice-packages.mjs'
import { productIdentity } from '../src/product-identity.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const desktopRoot = fileURLToPath(new URL('../../desktop', import.meta.url))
const pluginRoot = fileURLToPath(new URL('../../../packages/myarthub/client', import.meta.url))
const target = { platform: 'win32', arch: 'x64' }
const pluginName = '@myarthub/desktop-plugin'

function inside(root, path) {
  const suffix = relative(root, path)
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

async function directory(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${label} must name an explicit absolute directory`)
  const result = await realpath(path)
  if (!(await lstat(result)).isDirectory()) throw new Error(`${label} is not a directory`)
  return result
}

async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

async function packageDirectories(modules) {
  const paths = []
  for (const entry of await readdir(modules, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue
    const path = join(modules, entry.name)
    if (entry.name.startsWith('@')) {
      for (const child of await readdir(path, { withFileTypes: true })) {
        if (child.isDirectory() || child.isSymbolicLink()) paths.push(join(path, child.name))
      }
    } else paths.push(path)
  }
  return paths.filter(path => relative(modules, path).split(sep).join('/') !== pluginName)
}

async function verifyClosure(source, plugin, version) {
  const packages = await packageDirectories(join(source, 'node_modules'))
  const shared = new Map()
  const visited = new Set()
  async function visit(path, isPlugin = false) {
    const physical = await realpath(path)
    if (!isPlugin && !inside(source, physical)) throw new Error(`Runtime dependency is outside its source: ${path}`)
    if (visited.has(physical)) return
    visited.add(physical)
    const metadata = await json(join(physical, 'package.json'))
    if (typeof metadata.name !== 'string' || typeof metadata.version !== 'string') throw new Error(`Invalid package metadata: ${path}`)
    if (/^@deepseek-ai\/dsh(?:$|-)/u.test(metadata.name) && metadata.version !== version) {
      throw new Error(`Runtime package ${metadata.name}@${metadata.version} must match ${version}`)
    }
    // Lookup stays inside the supplied closure, even when checking the current external plugin.
    const require = createRequire(join(isPlugin ? source : physical, 'package.json'))
    const dependencies = new Set([
      ...Object.keys(metadata.dependencies ?? {}),
      ...Object.keys(metadata.optionalDependencies ?? {}),
      ...Object.keys(metadata.peerDependencies ?? {}),
    ])
    for (const name of dependencies) {
      const optional = Object.hasOwn(metadata.optionalDependencies ?? {}, name) || metadata.peerDependenciesMeta?.[name]?.optional === true
      const dependency = (require.resolve.paths(name) ?? []).map(root => join(root, name))
        .find(candidate => inside(source, candidate) && existsSync(join(candidate, 'package.json')))
      if (dependency === undefined) {
        if (optional) continue
        throw new Error(`Runtime dependency ${name} required by ${metadata.name} is missing`)
      }
      await visit(dependency)
    }
  }
  for (const path of packages) await visit(path)
  await visit(plugin, true)
  for (const path of await packageDirectories(join(source, 'node_modules'))) {
    const metadata = await json(join(path, 'package.json'))
    if (metadata.name.startsWith('@deepseek-ai/')) shared.set(metadata.name, metadata.version)
  }
  for (const name of ['@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop-host']) {
    if (shared.get(name) !== version) throw new Error(`Runtime closure is missing ${name}@${version}`)
  }
  return shared
}

async function newStage(requested, inputs) {
  if (typeof requested !== 'string' || !isAbsolute(requested)) throw new Error('stage must name an explicit absolute new directory')
  const normalized = resolve(requested)
  const stage = join(await realpath(dirname(normalized)), basename(normalized))
  if (!inside(await realpath(appRoot), stage)) throw new Error('stage must be inside apps/myarthub-desktop')
  if (inputs.some(input => inside(input, stage))) throw new Error('stage must be outside the prepared inputs')
  try { await lstat(stage) }
  catch (error) { if (error.code === 'ENOENT') return stage; throw error }
  throw new Error('stage must not exist; select a new directory and retain failed evidence')
}

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error(`Official CLI branding changed: ${before}`)
  return source.replace(before, after)
}

/**
 * Materialize and seal Windows x64 inputs for the official packaging adapter.
 * Source directories are read only; any failed stage is retained, never removed.
 * @param {{source: string, externalSource: string, stage: string, plugin?: string}} options Explicit prepared sources and a new stage.
 * @returns {Promise<object>} Qualified paths and an explicit non-execution qualification boundary.
 */
export async function prepareOfficialRuntime(options) {
  const source = await directory(options.source, 'source')
  const externalSource = await directory(options.externalSource, 'external-source')
  const plugin = await directory(options.plugin ?? pluginRoot, 'plugin')
  const stage = await newStage(options.stage, [source, externalSource, plugin])
  const lock = await json(join(appRoot, 'source-lock.json'))
  const product = await json(join(appRoot, 'package.json'))
  const versions = await json(join(externalSource, 'versions.json'))
  if (versions.schemaVersion !== 1) throw new Error('External versions.json must have schemaVersion 1')
  const release = parseDesktopRelease({
    schemaVersion: 1, version: lock.version, hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    nodeVersion: versions.node, pnpmVersion: versions.pnpm,
  })
  const payloadRoot = join(externalSource, 'primary-runtime')
  const payload = await readPrimaryRuntime(payloadRoot)
  if (payload.desktopVersion !== product.version || payload.platform !== target.platform || payload.arch !== target.arch
    || payload.node !== versions.node || payload.pnpm !== versions.pnpm || Object.keys(payload.pythonPackages).length === 0) {
    throw new Error('External primary-runtime metadata does not match this MyArtHub release')
  }
  const paths = workspaceDependencyPaths(payloadRoot, payload)
  for (const path of [paths.node, paths.pnpm, paths.python]) await access(path)
  const pluginMetadata = await json(join(plugin, 'package.json'))
  if (pluginMetadata.name !== pluginName) throw new Error('Current plugin has the wrong package identity')
  for (const name of ['plugin.mjs', 'default-model.mjs', 'client.js']) await access(join(plugin, 'lib', name))
  await access(join(plugin, 'cordis.patch.yml'))
  for (const key of SHIPPED_LOCALE_IDS) {
    const { meta } = await json(join(plugin, 'locale', key + '.json'))
    if (meta?.title !== productIdentity.name || !meta?.description?.trim()) throw new Error('Invalid desktop plugin locale: ' + key)
  }
  const shared = await verifyClosure(source, plugin, release.version)
  for (const name of DESKTOP_HOST_RUNTIME_FILES) await access(join(source, 'node_modules/@deepseek-ai/dsh-desktop-host', name))
  const office = await json(join(source, 'node_modules/@deepseek-ai/libreoffice-kit/package.json'))
  const officeEngine = selectOfficeEngine(office, target)
  for(const name of shared.keys()) if(desktopRuntimeFileExclusion(name,target,officeEngine)!==undefined) shared.delete(name)
  await officePackageDirectories(source, target)
  await access(join(source, `node_modules/@deepseek-ai/libreoffice-kit-${officeEngine}/prebuilds.json`))
  await access(join(desktopRoot, 'lib/command-manager-entry.js'))

  await mkdir(stage)
  const runtime = join(stage, 'dsh')
  const externalRuntime = join(stage, 'runtime')
  const modules = join(source, 'node_modules')
  await cp(modules, join(runtime, 'node_modules'), {
    recursive: true, dereference: true, force: false, errorOnExist: true,
    filter: path => {
      const name = relative(modules, path)
      return name !== join('@myarthub', 'desktop-plugin') && desktopRuntimeFileExclusion(name, target, officeEngine) === undefined
    },
  })
  const shippedPlugin = join(runtime, 'node_modules', pluginName)
  await mkdir(shippedPlugin, { recursive: true })
  for (const name of ['package.json', 'cordis.patch.yml']) await copyFile(join(plugin, name), join(shippedPlugin, name))
  await mkdir(join(shippedPlugin, 'locale'))
  for (const key of SHIPPED_LOCALE_IDS) {
    const file = join('locale', key + '.json')
    await copyFile(join(plugin, file), join(shippedPlugin, file))
  }
  await cp(join(plugin, 'lib'), join(shippedPlugin, 'lib'), { recursive: true, dereference: true, force: false, errorOnExist: true })
  await writeFile(join(runtime, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-desktop-runtime', private: true, type: 'module', version: release.version,
    dependencies: Object.fromEntries(shared),
  }, undefined, 2) + '\n', { flag: 'wx' })
  await cp(externalSource, externalRuntime, {
    recursive: true, dereference: true, force: false, errorOnExist: true,
    filter: path => !['bin', 'cli'].includes(relative(externalSource, path).split(sep)[0]),
  })
  await cp(join(desktopRoot, 'scripts/node-bin'), join(externalRuntime, 'bin'), { recursive: true, force: false, errorOnExist: true })
  const cli = join(externalRuntime, 'cli')
  prepareDesktopCli(cli, 'win32')
  const launcher = join(cli, 'bin/dsh.cmd')
  await writeFile(launcher, replaceOnce(await readFile(launcher, 'utf8'), 'DeepSeek Harness.exe', productIdentity.name+'.exe'))
  await copyFile(join(desktopRoot, 'lib/command-manager-entry.js'), join(cli, 'command-manager.js'))
  let commandPath = await readFile(join(desktopRoot, 'scripts/command-path.ps1'), 'utf8')
  commandPath = replaceOnce(commandPath, 'Software\\DeepSeekHarness\\Command', `Software\\${productIdentity.commandNamespace}\\Command`)
  commandPath = replaceOnce(commandPath, 'Global\\DeepSeekHarness.Command.', `Global\\${productIdentity.commandNamespace}.Command.`)
  await writeFile(join(cli, 'command-path.ps1'), commandPath, { flag: 'wx' })
  await prepareRuntimeManifests(runtime)
  writeDesktopRuntime(runtime, release, [...shared.keys()], target)
  const descriptor = await verifyDesktopRuntime(runtime, release.version, target)
  return { runtime, externalRuntime, kernel: release.version, sharedPackages: descriptor.sharedPackages.length, smokeTested: false }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, 'external-source': { type: 'string' }, stage: { type: 'string' }, plugin: { type: 'string' },
  } })
  console.log(JSON.stringify(await prepareOfficialRuntime({
    source: values.source, externalSource: values['external-source'], stage: values.stage, plugin: values.plugin,
  })))
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
