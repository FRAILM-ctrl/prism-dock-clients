/** Compose product services with the current official shell and sandboxed preloads. */
import { build } from 'esbuild'
import { mkdir, copyFile, cp, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { buildBrowserFactory } from './build-client.mjs'
const root = fileURLToPath(new URL('..', import.meta.url))
const official = fileURLToPath(new URL('../../desktop', import.meta.url))
const manifest = JSON.parse(await readFile(root + '/package.json', 'utf8'))
await mkdir(root + '/lib', { recursive: true })
await build({ entryPoints: [root + '/src/main.mjs'], outfile: root + '/lib/main.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['electron'],
  define: {
    'globalThis.__MYARTHUB_FIXTURE_ORIGIN__': process.argv.includes('--fixture') ? JSON.stringify('http://127.0.0.1:43995') : 'undefined',
    'process.env.DSH_CLIENT_VERSION': JSON.stringify(manifest.version),
  },
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" } })
await build({ entryPoints: [root + '/src/preload.mjs'], outfile: root + '/lib/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
await build({ entryPoints: [root + '/src/login-preload.mjs'], outfile: root + '/lib/login-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
await build({ entryPoints: [root + '/src/network-preload.mjs'], outfile: root + '/lib/network-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
await build({ entryPoints: [root + '/src/studio-confirm-preload.mjs'], outfile: root + '/lib/studio-confirm-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
await build({ entryPoints: [root + '/src/pet-preload.cjs'], outfile: root + '/lib/pet-preload.cjs',
  bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] })
for (const asset of ['pet.html','pet.css']) {
  await copyFile(root + '/src/' + asset, root + '/lib/' + asset)
}
await copyFile(root + '/src/studio-confirm.html', root + '/lib/studio-confirm.html')
for (const name of ['preload-app', 'preload-mandatory', 'preload-platform-account', 'preload-update-dialog', 'preload-welcome']) {
  await build({ entryPoints: [official + '/src/' + name + '.ts'], outfile: root + '/lib/' + name + '.cjs',
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
}
await cp(official + '/lib/native',root+'/lib/native',{recursive:true})
await cp(official + '/lib/welcome', root + '/lib/welcome', { recursive: true })
await copyFile(official + '/lib/operation-report-worker.js', root + '/lib/operation-report-worker.js')
await cp(official + '/renderer', root + '/renderer', { recursive: true })
await cp(official + '/scripts/node-bin', root + '/scripts/node-bin', { recursive: true })
for (const entry of ['plugin', 'default-model']) await build({ entryPoints: [root + '/src/' + entry + '.mjs'], outfile: root + '/lib/' + entry + '.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node24', banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }, plugins: [{ name: 'shared-host-capabilities', setup(build) {
    build.onResolve({ filter: /^@deepseek-ai\// }, args => args.path.startsWith('@deepseek-ai/dsh-llm-pi-ai/src/') ? undefined : { path: args.path, external: true })
  } }] })
await copyFile(root + '/src/index.html', root + '/lib/index.html')
await copyFile(root + '/src/transfer-worker.cjs', root + '/lib/transfer-worker.cjs')
await build({ entryPoints: [root + '/src/usage-worker.mjs'], outfile: root + '/lib/usage-worker.mjs',
  bundle: true, platform: 'node', target: 'node24', format: 'esm' })
await copyFile(root + '/src/network.html', root + '/lib/network.html')
await buildBrowserFactory(root + '/lib')
const plugin = root + '/../../packages/myarthub/client/lib'
await mkdir(plugin, { recursive: true })
for (const name of ['plugin.mjs', 'default-model.mjs', 'client.js']) await copyFile(root + '/lib/' + name, plugin + '/' + name)
