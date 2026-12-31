/** Materialize the pinned Remote and its existing dependency closure into a new Desktop runtime. */
import { prepareRuntimeManifests } from '../../desktop/scripts/prepare-runtime-manifests.ts'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const lock = JSON.parse(await readFile(new URL('../remote-lock.json', import.meta.url), 'utf8'))
const metadata = async path => JSON.parse(await readFile(join(path, 'package.json'), 'utf8'))

/** Copy dependencies without absolute links or another copy of the Host's peer services. */
export async function prepareBundledRemote({ source, runtime, tarball, dependencySource = source }) {
  const digest = 'sha512-' + createHash('sha512').update(await readFile(tarball)).digest('base64')
  if (digest !== lock.integrity) throw new Error('Remote npm archive integrity does not match remote-lock.json')
  const extracted = await mkdtemp(join(tmpdir(), 'myarthub-pinned-remote-'))
  await promisify(execFile)('tar', ['-xzf', resolve(tarball), '-C', extracted], { windowsHide: true, timeout: 20000 })
  const publishedSource = join(extracted, 'package')
  const published = await metadata(publishedSource)
  if (published.name !== lock.package || published.version !== lock.version) throw new Error('Remote package does not match the pinned release')
  const target = join(runtime, 'node_modules', lock.package)
  if (existsSync(target)) throw new Error('Remote preparation requires a new runtime without an existing Remote package')
  const dependencies = new Map()
  async function copyPackage(from, to, ancestors = new Map(), resolutionSource = from) {
    const physical = await realpath(from), manifest = await metadata(physical)
    const key = manifest.name + '@' + manifest.version
    dependencies.set(key, { name: manifest.name, version: manifest.version, license: manifest.license ?? null })
    await mkdir(dirname(to), { recursive: true })
    await cp(physical, to, { recursive: true, dereference: true, force: false, errorOnExist: true,
      filter: path => relative(physical, path).split(/[\\/]/u)[0] !== 'node_modules' })
    const chain = new Map(ancestors).set(key, to)
    const require = createRequire(join(await realpath(resolutionSource), 'package.json'))
    const names = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})])
    for (const name of names) {
      const candidate = (require.resolve.paths(name) ?? []).map(root => join(root, name))
        .find(path => existsSync(join(path, 'package.json')))
      if (!candidate) {
        if (Object.hasOwn(manifest.optionalDependencies ?? {}, name)
          && name !== '@roamhq/wrtc' && !name.endsWith('-win32-x64')) continue
        throw new Error('Remote dependency is missing: ' + name)
      }
      const dependency = await metadata(candidate)
      const shared = join(runtime, 'node_modules', name)
      if (existsSync(join(shared, 'package.json')) && (await metadata(shared)).version === dependency.version) continue
      if (chain.has(name + '@' + dependency.version)) continue // Node resolves an ancestor's identical copy.
      await copyPackage(candidate, join(to, 'node_modules', name), chain)
    }
  }
  await copyPackage(publishedSource, target, new Map(), dependencySource)
  // Remote is added after the initial runtime pass. Seal the same metadata bytes electron-builder ships.
  await prepareRuntimeManifests(runtime)
  const manifest = await metadata(runtime)
  manifest.dependencies = { ...manifest.dependencies, [lock.package]: lock.version }
  await writeFile(join(runtime, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  const record = { ...lock, dependencies: [...dependencies.values()].sort((a, b) => a.name.localeCompare(b.name)),
    sourceArchiveVerified: true }
  await writeFile(join(runtime, 'myarthub-remote.json'), JSON.stringify(record, null, 2) + '\n')
  return record
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { source: { type: 'string' }, runtime: { type: 'string' }, tarball: { type: 'string' }, dependencySource: { type: 'string' } } })
  console.log(JSON.stringify(await prepareBundledRemote(values)))
}
