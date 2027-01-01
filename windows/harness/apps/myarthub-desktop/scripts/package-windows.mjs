/** Package explicit prepared resources with the official pinned Desktop installer. */
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { access, readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { parseArgs } from 'node:util'
import { createMyArtHubBuilderConfig } from '../electron-builder.config.mjs'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const upstreamRequire = createRequire(new URL('../../desktop/package.json', import.meta.url))

/** Derive a child environment that cannot discover inherited signing certificates. */
export function unsignedPackagingEnvironment(environment) {
  const retained = Object.fromEntries(Object.entries(environment)
    .filter(([name]) => !/^(?:CSC_|WIN_CSC_|DSH_DESKTOP_WINDOWS_)/iu.test(name)))
  return { ...retained, ELECTRON_BUILDER_7Z_FILTER: 'BCJ', CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
}

async function main() {
  const { values } = parseArgs({ options: {
    check: { type: 'boolean', default: false },
    dir: { type: 'boolean', default: false },
    runtime: { type: 'string' },
    'external-runtime': { type: 'string' },
    electron: { type: 'string' },
    out: { type: 'string' },
  } })
  const environment = { ...process.env }
  for (const [option, name] of [
    ['runtime', 'MYARTHUB_DESKTOP_RUNTIME_DIR'], ['external-runtime', 'MYARTHUB_DESKTOP_EXTERNAL_RUNTIME_DIR'],
    ['electron', 'MYARTHUB_DESKTOP_ELECTRON_DIR'], ['out', 'MYARTHUB_DESKTOP_OUTPUT_DIR'],
  ]) if (values[option] !== undefined) environment[name] = values[option]
  const config = await createMyArtHubBuilderConfig(environment)
  if (values.check) {
    const lock = JSON.parse(await readFile(join(packageRoot, 'source-lock.json'), 'utf8'))
    console.log(JSON.stringify({ version: config.extraMetadata.version, kernel: lock.version, electronBuilder: '26.17.0',
      output: config.directories.output, publish: false, updateFeed: config.publish?.[0]?.url ?? null,
      updateChannel: config.publish?.[0]?.channel ?? null, mandatoryPolicy: false, packaged: false }))
    return
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('MyArtHub Windows packaging requires a Windows x64 build host')
  for (const file of ['main.mjs', 'transfer-worker.cjs', 'preload.cjs', 'login-preload.cjs', 'index.html', 'network-preload.cjs', 'network.html', 'pet-preload.cjs', 'pet.html', 'pet.css', 'operation-report-worker.js', 'preload-app.cjs',
    'preload-mandatory.cjs', 'preload-platform-account.cjs', 'preload-update-dialog.cjs', 'preload-welcome.cjs', 'welcome/welcome.js']) {
    await access(join(packageRoot, 'lib', file))
  }
  const cli = upstreamRequire.resolve('electron-builder/cli.js')
  const child = spawn(process.execPath, [cli, '--win', '--x64', '--publish', 'never',
    '--config', join(packageRoot, 'electron-builder.config.mjs'), ...(values.dir ? ['--dir'] : [])], {
    cwd: packageRoot, stdio: 'inherit', windowsHide: true,
    env: unsignedPackagingEnvironment(environment),
  })
  process.exitCode = await new Promise((resolvePromise, reject) => {
    child.once('error', reject)
    child.once('exit', code => resolvePromise(code ?? 1))
  })
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
