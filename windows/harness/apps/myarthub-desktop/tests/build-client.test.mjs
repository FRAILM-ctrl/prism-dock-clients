import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { readClientBuildRecord, writeClientBuildRecord } from '../../../scripts/client-build-environment.ts'

// Run the real distribution config in a private tree. Neither tsdown nor the
// test writes to the working copy, even if other test files run concurrently.
async function fixture(t) {
  const tmp = await mkdtempDisposable(join(tmpdir(), 'prism client #'))
  t.after(() => tmp.remove())
  const app = join(tmp.path, 'apps/myarthub-desktop')
  const plugin = join(tmp.path, 'packages/myarthub/client')
  const config = join(plugin, 'tsdown.config.ts')
  const bundle = join(app, 'scripts/build-client.mjs')
  for (const dir of [plugin, join(app, 'scripts'), join(app, 'src')]) await mkdir(dir, { recursive: true })
  await copyFile(new URL('../../../packages/myarthub/client/tsdown.config.ts', import.meta.url), config)
  await copyFile(new URL('../scripts/build-client.mjs', import.meta.url), bundle)
  const modules = new Map(['tsdown', 'esbuild'].map(name => [name, import.meta.resolve(name)]))
  const dependency = registerHooks({ resolve(id, ctx, next) {
    const url = modules.get(id)
    if (url && ctx.parentURL?.startsWith(pathToFileURL(tmp.path).href + '/')) return { url, shortCircuit: true }
    return next(id, ctx)
  } })
  t.after(() => dependency.deregister())
  const { default: configure } = await import(pathToFileURL(config).href)
  const { buildBrowserFactory } = await import(pathToFileURL(bundle).href)
  const browser = join(plugin, 'lib/client.js')
  const input = join(app, 'src/client.mjs')
  await writeFile(input, "import css from './sample.css'; export {css}")
  await writeFile(join(app, 'src/sample.css'), '.prism { color: black }')
  return { root: tmp.path, configure, buildBrowserFactory, browser, input, app }
}

test('a clean DSH client pass fingerprints the same browser factory as desktop assembly', async t => {
  const { root, configure, buildBrowserFactory, browser, app } = await fixture(t)
  const host = await configure({ env: { DSH_BUILD_FACE: 'host' } })
  assert.equal(host.entry, '') // do not fall back to nonexistent lib/types/index.js
  await assert.rejects(readFile(browser), { code: 'ENOENT' })
  await configure({ env: { DSH_BUILD_FACE: 'client' } })
  const record = writeClientBuildRecord(root, { DSH_CLIENT_VERSION: 'test' })
  assert.equal(record.artifacts.fileCount, 1)
  const original = await readFile(browser, 'utf8')
  assert.match(original, /@myarthub\/desktop-plugin/)
  assert.match(original, /\.prism/)
  await buildBrowserFactory(join(app, 'lib'))
  await copyFile(join(app, 'lib/client.js'), browser)
  assert.deepEqual(readClientBuildRecord(root, record.environment), record)
})

test('a subsequent client pass replaces stale builds without blessing changed output', async t => {
  const { root, configure, browser, input } = await fixture(t)
  const client = { env: { DSH_BUILD_FACE: 'client' } }
  await configure(client)
  writeClientBuildRecord(root, {})
  await writeFile(input, "export const status = 'updated browser factory'")
  await configure(client)
  assert.match(await readFile(browser, 'utf8'), /updated browser factory/)
  assert.throws(() => readClientBuildRecord(root), /client artifacts differ/)
})
