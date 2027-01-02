/** MyArtHub distribution settings over the pinned official Desktop packaging hooks. */
import { createHash } from 'node:crypto'
import { access, lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElectronBuilderConfig } from '../desktop/scripts/electron-builder-config.mjs'
import { FOCUS_PATCH_REVISION, PATCHED_ELECTRON_VERSION } from '../desktop/packaging/electron-focus-patch/patch.ts'
import { verifyDesktopRuntime } from '../desktop/lib/types/runtime-tree.js'
import { DESKTOP_HOST_RUNTIME_FILES } from '../desktop/lib/types/core-package-set.js'
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../packages/skill/tool-workspace-dependencies/lib/index.js'
import { myArtHubUpdateConfiguration } from './src/client-update-config.mjs'
import { productIdentity } from './src/product-identity.mjs'
import { trustedPetPacks } from './src/pet-bundle.mjs'

const appRoot = fileURLToPath(new URL('.', import.meta.url))
const upstreamRoot = fileURLToPath(new URL('../desktop/', import.meta.url))
const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url))
const upstreamRequire = createRequire(new URL('../desktop/package.json', import.meta.url))

function inside(root, path) {
  const suffix = relative(root, path)
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

async function explicitDirectory(environment, name) {
  const value = environment[name]
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error(`${name} must name an explicit absolute prepared directory`)
  const directory = await realpath(value)
  if (!(await lstat(directory)).isDirectory()) throw new Error(`${name} is not a directory`)
  return directory
}

async function newOutput(environment, inputs) {
  const requested = environment.MYARTHUB_DESKTOP_OUTPUT_DIR
  if (typeof requested !== 'string' || !isAbsolute(requested)) throw new Error('MYARTHUB_DESKTOP_OUTPUT_DIR must name an explicit absolute new output directory')
  const normalized = resolve(requested)
  const output = join(await realpath(dirname(normalized)), basename(normalized))
  if (inputs.some(root => inside(root, output))) throw new Error('Packaging output must be outside the prepared inputs')
  try { await lstat(output) }
  catch (error) { if (error.code === 'ENOENT') return output; throw error }
  throw new Error('Packaging output directory must not exist; select a fresh path')
}

/**
 * Verify the pinned kernel tree and derive an unsigned distribution using the MyArtHub R2 feed.
 * This function neither prepares dependencies nor starts electron-builder.
 * @param {NodeJS.ProcessEnv} environment Explicit MyArtHub prepared-input paths; inherited upstream release settings are ignored.
 * @returns {Promise<object>} Official hooks and MyArtHub files, identity and resource locations.
 */
export async function createMyArtHubBuilderConfig(environment = process.env) {
  const runtime = await explicitDirectory(environment, 'MYARTHUB_DESKTOP_RUNTIME_DIR')
  if (!inside(await realpath(appRoot), runtime)) {
    throw new Error('Prepared runtime must be inside apps/myarthub-desktop so the official hook needs no temporary copy or recursive cleanup')
  }
  const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
  const updates = myArtHubUpdateConfiguration(manifest.version)
  const companion = join(appRoot, 'resources', 'pet-packs')
  const archives = Object.keys(trustedPetPacks).map(id => id + '.zip')
  for (const [id, { zipSha256 }] of Object.entries(trustedPetPacks)) {
    const zip = join(companion, id + '.zip')
    if (!(await lstat(zip)).isFile() || createHash('sha256').update(await readFile(zip)).digest('hex') !== zipSha256) {
      throw new Error('Missing or changed offline companion data')
    }
  }
  if (!archives.length || !(await readFile(join(companion, 'LICENSE.txt'), 'utf8')).includes('MIT License')) {
    throw new Error('Offline companion artwork requires its license and attribution')
  }
  const lock = JSON.parse(await readFile(new URL('./source-lock.json', import.meta.url), 'utf8'))
  const descriptor = await verifyDesktopRuntime(runtime, lock.version, { platform: 'win32', arch: 'x64' })
  // The app does not ship a second copy of sharp. Never accidentally resolve
  // the builder's development dependency instead of the sealed Windows runtime.
  const requireRuntime = createRequire(join(runtime, 'package.json'))
  const native = join(runtime, 'node_modules', '@img', 'sharp-win32-x64')
  const nativeFiles = await readdir(join(native, 'lib'))
  if (!inside(runtime, await realpath(requireRuntime.resolve('sharp'))) ||
      !inside(native, await realpath(requireRuntime.resolve('@img/sharp-win32-x64/sharp.node'))) ||
      !nativeFiles.some(name => name.endsWith('.node')) || !nativeFiles.some(name => name.endsWith('.dll'))) {
    throw new Error('Studio requires a complete Windows x64 sharp runtime')
  }
  const remoteLock = JSON.parse(await readFile(new URL('./remote-lock.json', import.meta.url), 'utf8'))
  const remoteRoot = join(runtime, 'node_modules', remoteLock.package)
  const remotePackage = JSON.parse(await readFile(join(remoteRoot, 'package.json'), 'utf8'))
  const remoteRecord = JSON.parse(await readFile(join(runtime, 'myarthub-remote.json'), 'utf8'))
  if (remotePackage.name !== remoteLock.package || remotePackage.version !== remoteLock.version
    || remoteRecord.integrity !== remoteLock.integrity || remoteRecord.sourceArchiveVerified !== true) {
    throw new Error(`MyArtHub requires bundled Remote ${remoteLock.version} from its verified npm archive`)
  }
  await access(join(remoteRoot, 'dist', 'index.js'))
  await access(join(remoteRoot, 'LICENSE'))
  for (const file of DESKTOP_HOST_RUNTIME_FILES) await access(join(runtime, 'node_modules', '@deepseek-ai/dsh-desktop-host', file))
  const external = await explicitDirectory(environment, 'MYARTHUB_DESKTOP_EXTERNAL_RUNTIME_DIR')
  const versions = JSON.parse(await readFile(join(external, 'versions.json'), 'utf8'))
  if (versions.schemaVersion !== 1 || versions.node !== descriptor.release.nodeVersion || versions.pnpm !== descriptor.release.pnpmVersion) {
    throw new Error('External runtime versions do not match the sealed Desktop runtime')
  }
  const payloadRoot = join(external, 'primary-runtime')
  const payload = await readPrimaryRuntime(payloadRoot)
  if (payload.desktopVersion !== manifest.version || payload.platform !== 'win32' || payload.arch !== 'x64'
    || payload.node === undefined || payload.pnpm !== versions.pnpm || Object.keys(payload.pythonPackages).length === 0) {
    throw new Error('External primary-runtime metadata does not match the MyArtHub Windows release')
  }
  const paths = workspaceDependencyPaths(payloadRoot, payload)
  for (const path of [paths.node, paths.pnpm, paths.python, join(external, 'bin', 'node.cmd'),
    join(external, 'cli', 'bin', 'dsh.cmd'), join(external, 'cli', 'command-manager.js'), join(external, 'cli', 'command-path.ps1')]) await access(path)
  const electron = await explicitDirectory(environment, 'MYARTHUB_DESKTOP_ELECTRON_DIR')
  const focus = JSON.parse(await readFile(electron + '.focus.json', 'utf8'))
  if (focus.schemaVersion !== 1 || focus.platform !== 'win32' || focus.arch !== 'x64'
    || focus.version !== lock.electron || focus.version !== PATCHED_ELECTRON_VERSION
    || focus.revision !== FOCUS_PATCH_REVISION || (await readFile(join(electron, 'version'), 'utf8')).trim() !== focus.version
    || focus.sha256 !== createHash('sha256').update(await readFile(join(electron, 'electron.exe'))).digest('hex')) {
    throw new Error('Prepared Windows Electron does not match the official focus preparation record')
  }
  const output = await newOutput(environment, [runtime, external, electron])
  for (const name of ['electron-builder', 'app-builder-lib']) {
    if (upstreamRequire(name + '/package.json').version !== '26.17.0') throw new Error(`MyArtHub packaging requires ${name} 26.17.0`)
  }
  const config = createElectronBuilderConfig({
    DSH_DESKTOP_APP_ID: productIdentity.appId, DSH_DESKTOP_UNSIGNED: '1',
    DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64',
  }, 'win32', 'x64', runtime, lock.version, {
    policy: false,
    windowsInstaller: {
      directory: join(output, 'installer-ui'),
      icon: join(appRoot, 'resources', 'icon.png'),
      productName: productIdentity.name,
    },
  })
  return {
    ...config,
    productName: productIdentity.name,
    protocols: [{ name: productIdentity.name, schemes: [productIdentity.scheme] }],
    artifactName: 'Prism-Dock-${version}-windows-${arch}-unsigned.${ext}',
    directories: { ...config.directories, output, buildResources: output },
    electronDist: electron,
    npmRebuild: false,
    // electron-builder skips beforeBuild entirely when npmRebuild is false.
    beforePack: async context => {
      await config.beforeBuild()
      await config.beforePack(context)
    },
    extraMetadata: { ...config.extraMetadata, ...updates.extraMetadata, name: productIdentity.packageName, version: manifest.version, main: 'lib/main.mjs' },
    files: [
      'lib/**/*', 'package.json', '!node_modules/**/*',
      { from: join(upstreamRoot, 'renderer'), to: 'renderer', filter: ['**/*'] },
      ...config.files.filter(file => typeof file !== 'string'),
    ],
    asarUnpack: [...(config.asarUnpack ?? []), 'dsh/**/*', '**/dsh/**/*', 'lib/transfer-worker.cjs', 'lib/usage-worker.mjs'],
    extraResources: [
      { from: join(appRoot,'.desktop-build','media'), to: 'media', filter: ['bin/*.dll','bin/ffmpeg.exe','bin/ffprobe.exe','LICENSE.txt'] },
      { from: join(appRoot,'media-lock.json'), to:'media/media-lock.json' },
      { from: external, to: 'runtime', filter: ['**/*', '!.assembly-*', '!.assembly-*/**/*'] },
      { from: join(appRoot, 'resources', 'icon.png'), to: 'icon.png' },
      { from: companion, to: 'pet-packs', filter: [...archives, 'LICENSE.txt'] },
      { from: join(appRoot, 'resources', 'icon.ico'), to: 'tray.ico' },
      { from: join(appRoot, 'source-lock.json'), to: 'source-lock.json' },
      { from: join(appRoot, 'remote-lock.json'), to: 'remote-lock.json' },
      { from: join(repositoryRoot, 'packages', 'myarthub', 'client'), to: 'myarthub-plugin', filter: ['package.json', 'cordis.patch.yml', 'lib/**/*'] },
      { from: join(repositoryRoot, 'LICENSE'), to: 'licenses/DSH-LICENSE.txt' },
    ],
    win: { ...config.win, icon: join(appRoot, 'resources', 'icon.ico') },
    nsis: {
      ...config.nsis,
      include: join(appRoot, 'resources', 'official-installer.nsh'),
      installerIcon: join(appRoot, 'resources', 'icon.ico'),
      uninstallerIcon: join(appRoot, 'resources', 'icon.ico'),
      deleteAppDataOnUninstall: false,
    },
    publish: updates.publish,
  }
}

export default () => createMyArtHubBuilderConfig()
