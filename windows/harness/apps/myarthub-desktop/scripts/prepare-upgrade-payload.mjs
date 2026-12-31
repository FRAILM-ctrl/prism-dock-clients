/** Assemble the locked Windows upgrade payload without deleting existing files. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { access, cp, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { parseArgs } from 'node:util'
import { pipeline } from 'node:stream/promises'
import extractZip from 'extract-zip'
import { x as extractTar } from 'tar'
import Papa from 'papaparse'

function isPythonTestPath(path) {
  const [distribution, ...segments] = path.split('/')
  return ['numpy', 'pandas'].includes(distribution) && segments.includes('tests')
}

function filteredRecord(csv) {
  const { data, errors } = Papa.parse(csv, { delimiter: ',', skipEmptyLines: true })
  if (errors.length || !data.length || !data.every(row => row.length === 3 && row[0])) {
    throw new Error('primary runtime: invalid wheel RECORD')
  }
  return `${Papa.unparse(data.filter(([path]) => !isPythonTestPath(path)), { newline: '\n' })}\n`
}

async function unpackWheel(archive, destination) {
  const require = createRequire(import.meta.url)
  const zipRequire = createRequire(require.resolve('extract-zip'))
  const yauzl = zipRequire('yauzl')
  const zip = await promisify(yauzl.open)(archive, { lazyEntries: true })
  const extract = async entry => {
    if (isPythonTestPath(entry.fileName)) return
    const [directory, scheme] = entry.fileName.split('/')
    if (directory?.endsWith('.data') && scheme !== '' && scheme !== 'scripts') {
      throw new Error(`primary runtime: wheel requires unsupported installation paths: ${entry.fileName}`)
    }
    const path = resolve(destination, entry.fileName)
    const within = relative(destination, path)
    if (isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`)) {
      throw new Error(`primary runtime: invalid wheel path: ${entry.fileName}`)
    }
    const mode = (entry.externalFileAttributes >>> 16) & 0o170000
    if (mode === 0o120000) throw new Error(`primary runtime: wheel symlink unsupported: ${entry.fileName}`)
    if (entry.fileName.endsWith('/')) { await mkdir(path, { recursive: true }); return }
    await mkdir(dirname(path), { recursive: true })
    const stream = await promisify(zip.openReadStream.bind(zip))(entry)
    await pipeline(stream, createWriteStream(path, { flags: 'wx' }))
  }
  await new Promise((resolve, reject) => {
    zip.once('error', reject)
    zip.once('end', resolve)
    zip.on('entry', entry => {
      void extract(entry).then(() => zip.readEntry()).catch(error => { zip.close(); reject(error) })
    })
    zip.readEntry()
  })
}

async function assertAbsent(path) {
  try { await access(path) } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw new Error(`primary runtime: preserving existing path: ${path}`)
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This payload builder requires Windows x64')
  const root = fileURLToPath(new URL('../../..', import.meta.url))
  const require = createRequire(import.meta.url)
  const { downloadPrimaryRuntimeAsset, primaryRuntimePayloadDigest, smokePrimaryRuntime } =
    await import('../../../scripts/primary-runtime/prepare.ts')
  const { parsePrimaryRuntime, workspaceDependencyPaths } =
    await import('../../../packages/skill/tool-workspace-dependencies/src/index.ts')
  const lock = JSON.parse(await readFile(join(root, 'scripts', 'primary-runtime', 'lock.json'), 'utf8'))
  const desktop = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const pnpmManifestPath = require.resolve('pnpm')
  const { version: pnpm } = JSON.parse(await readFile(pnpmManifestPath, 'utf8'))
  const source = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (source.packageManager !== `pnpm@${pnpm}`) throw new Error('primary runtime: installed pnpm does not match source packageManager')
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/(?:KEY|SECRET|TOKEN|PASSWORD)/iu.test(name)))
  const electronNode = execFileSync(require('electron'), ['-p', 'process.versions.node'], {
    encoding: 'utf8', env: { ...environment, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true,
  }).trim()
  const {values}=parseArgs({options:{out:{type:'string'}}})
  const output = values.out===undefined?join(root, '.data', 'myarthub-runtime-rc2-win-x64'):resolve(values.out)
  const cache = join(root, '.data', 'primary-runtime-downloads')
  for (const name of ['primary-runtime', 'office-skills', 'versions.json']) await assertAbsent(join(output, name))
  await mkdir(output, { recursive: true })
  // Retain preparation evidence beside the final payload, never inside shipped resources.
  const staging = await mkdtemp(output + '.assembly-')
  const payload = join(staging, 'primary-runtime')
  const dependencies = join(payload, 'dependencies')
  await mkdir(dependencies, { recursive: true })
  const artifact = lock.targets['win-x64']
  const nodeName = `node-v${lock.nodeVersion}-${artifact.nodeArchive}`
  console.log(`Preparing Node ${lock.nodeVersion}, Python ${lock.pythonVersion}, pnpm ${pnpm}`)
  const nodeArchive = await downloadPrimaryRuntimeAsset(
    `https://nodejs.org/dist/v${lock.nodeVersion}/${nodeName}`, artifact.nodeSha256, cache)
  const nodeStaging = join(staging, 'node-archive')
  await extractZip(nodeArchive, { dir: nodeStaging })
  const nodeSource = join(nodeStaging, nodeName.replace(/\.zip$/u, ''))
  const node = join(dependencies, 'node')
  await mkdir(join(node, 'bin'), { recursive: true })
  await cp(join(nodeSource, 'node.exe'), join(node, 'bin', 'node.exe'), { errorOnExist: true, force: false })
  await cp(join(nodeSource, 'LICENSE'), join(node, 'LICENSE'), { errorOnExist: true, force: false })
  await mkdir(join(node, 'node_modules'))
  await writeFile(join(node, 'node_modules', 'README.txt'),
    'Reserved for bundled Node packages. pnpm uses its default installation directories.\n', { flag: 'wx' })
  await cp(dirname(pnpmManifestPath), join(dependencies, 'pnpm'), {
    recursive: true, dereference: true, errorOnExist: true, force: false,
  })
  const pythonName = `cpython-${lock.pythonVersion}+${lock.pythonRelease}-${artifact.pythonTarget}-install_only_stripped.tar.gz`
  const pythonArchive = await downloadPrimaryRuntimeAsset(
    `https://github.com/astral-sh/python-build-standalone/releases/download/${lock.pythonRelease}/${encodeURIComponent(pythonName)}`,
    artifact.pythonSha256, cache)
  await extractTar({ file: pythonArchive, cwd: dependencies })
  const manifest = parsePrimaryRuntime({
    desktopVersion: desktop.version, platform: 'win32', arch: 'x64',
    payloadDigest: primaryRuntimePayloadDigest('win-x64', lock, pnpm),
    python: lock.pythonVersion, node: lock.nodeVersion, pnpm, pythonPackages: lock.pythonPackages,
  })
  const entries = workspaceDependencyPaths(payload, manifest)
  for (const wheel of [...artifact.wheels, ...lock.wheels]) {
    console.log(`Unpacking ${new URL(wheel.url).pathname.split('/').at(-1)}`)
    await unpackWheel(await downloadPrimaryRuntimeAsset(wheel.url, wheel.sha256, cache), entries.pythonPackages)
  }
  for (const name of ['numpy', 'pandas']) {
    const record = join(entries.pythonPackages, `${name}-${lock.pythonPackages[name]}.dist-info`, 'RECORD')
    await writeFile(record, filteredRecord(await readFile(record, 'utf8')))
  }
  await writeFile(join(payload, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
  const office = join(staging, 'office-skills')
  await cp(join(root, 'packages', 'skill', 'skill-office', 'assets'), office, {
    recursive: true, dereference: true, errorOnExist: true, force: false,
  })
  console.log('Running complete primary-runtime smoke')
  smokePrimaryRuntime(payload, environment)
  const pnpmVersion = execFileSync(entries.node, [entries.pnpm, '--version'], {
    encoding: 'utf8', env: environment, windowsHide: true,
  }).trim()
  assert.equal(pnpmVersion, pnpm)
  await rename(payload, join(output, 'primary-runtime'))
  await rename(office, join(output, 'office-skills'))
  await writeFile(join(output, 'versions.json'), `${JSON.stringify({ schemaVersion: 1, node: electronNode, pnpm }, null, 2)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ output, staging, manifest, electronNode, smoke: 'passed', oldPayloadsModified: false }, null, 2))
}

if (process.argv.includes('--self-test')) {
  assert.equal(isPythonTestPath('numpy/tests/test_core.py'), true)
  assert.equal(isPythonTestPath('pandas/core/tests/test_frame.py'), true)
  assert.equal(isPythonTestPath('numpy/testing/helpers.py'), false)
  assert.equal(isPythonTestPath('other/tests/keep.py'), false)
  const result = filteredRecord('numpy/tests/test.py,sha256=old,1\n"numpy/keep,comma.py",sha256=keep,2\nnumpy-2.3.5.dist-info/RECORD,,\n')
  assert.deepEqual(Papa.parse(result, { skipEmptyLines: true }).data, [
    ['numpy/keep,comma.py', 'sha256=keep', '2'], ['numpy-2.3.5.dist-info/RECORD', '', ''],
  ])
  assert.throws(() => filteredRecord('broken,row\n'), /invalid wheel RECORD/u)
  console.log('Payload filtering checks passed')
} else await main()
