/** Materialize the verified dependency closure as a prepared runtime for the original Host. */
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile, cp, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const builder = createRequire(createRequire(require.resolve('electron-builder')).resolve('app-builder-lib'))
const asar = builder('@electron/asar')
const repository = fileURLToPath(new URL('../../..', import.meta.url))
const archive = resolve(process.argv[2])
const destination = join(repository, '.data', 'myarthub-dsh-runtime')
await mkdir(destination, { recursive: true })
asar.extractAll(archive, destination)
await writeFile(join(destination, 'package.json'), JSON.stringify({ name: 'myarthub-prepared-dsh-runtime', private: true, version: '0.1.0' }))
await cp(join(repository, 'packages', 'myarthub', 'client'), join(destination, 'node_modules', '@myarthub', 'desktop-plugin'), { recursive: true, filter: path => !path.includes('node_modules') })
await access(join(destination, 'node_modules', '@deepseek-ai', 'cordis-plugin-group', 'lib', 'index.js'))
await access(join(destination, 'node_modules', '@myarthub', 'desktop-plugin', 'cordis.patch.yml'))
console.log(JSON.stringify({ preparedRuntime: destination, upstreamSourcePatched: false }))
