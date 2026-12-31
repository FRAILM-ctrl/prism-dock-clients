/** Bundle the homepage only from a clean published main; desktop installers keep their own release manifest. */
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const { values } = parseArgs({ options: { out: { type: 'string' } } })
if (!values.out) throw new Error('Required: --out <new ignored output directory>')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const commit = git('rev-parse', 'HEAD')
if (git('status', '--porcelain')) throw new Error('Production homepage requires a clean source tree')
if (git('ls-remote', 'origin', 'refs/heads/main').split(/\s/u)[0] !== commit) throw new Error('Publish and merge homepage source to origin/main before building')
const output = resolve(values.out)
await mkdir(output)
await build({ entryPoints: [fileURLToPath(new URL('./worker.mjs', import.meta.url))],
  outfile: resolve(output, 'worker.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true,
  define: { __MYARTHUB_SITE_COMMIT__: JSON.stringify(commit) }, legalComments: 'eof' })
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const bundle = await readFile(resolve(output, 'worker.mjs'))
const config = JSON.parse(await readFile(new URL('./wrangler.jsonc', import.meta.url), 'utf8'))
const r2RouteExclusions = JSON.parse(await readFile(new URL('./r2-route-exclusions.json', import.meta.url), 'utf8'))
const manifest = { schemaVersion: 1, product: 'MyArtHub download homepage', createdAt: new Date().toISOString(),
  source: { commit, tree: git('rev-parse', 'HEAD^{tree}'), nativeTree: git('rev-parse', 'HEAD:native'), clean: true,
    sourceLockSha256: sha256(await readFile(new URL('../source-lock.json', import.meta.url))) },
  artifact: { file: 'worker.mjs', bytes: bundle.length, sha256: sha256(bundle) },
  configSha256: sha256(await readFile(new URL('./wrangler.jsonc', import.meta.url))), config, r2RouteExclusions }
await writeFile(resolve(output, 'deployment-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify({ commit, bytes: bundle.length, sha256: manifest.artifact.sha256, output }))
