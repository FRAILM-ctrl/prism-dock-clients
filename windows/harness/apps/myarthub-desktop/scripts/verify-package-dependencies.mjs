/** Verify the published archive contains required workspace dependencies and peers. */
import { readFileSync, globSync, existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const builder = createRequire(createRequire(require.resolve('electron-builder')).resolve('app-builder-lib'))
const asar = builder('@electron/asar')
const yaml = require('yaml')
const repository = fileURLToPath(new URL('../../..', import.meta.url))
const directory = resolve(process.argv[2])
const archive = join(directory, 'resources', 'app.asar')
const modules = join(directory, 'resources', 'dsh-runtime', 'node_modules')
const shipped = existsSync(modules) ? new Set(readdirSync(modules).flatMap(name => name.startsWith('@') ? readdirSync(join(modules, name)).map(child => name + '/' + child) : [name])
  .filter(name => existsSync(join(modules, name, 'package.json')))) : new Set(asar.listPackage(archive).map(path => path.replaceAll('\\', '/'))
  .filter(path => /^\/node_modules\/(?:@[^/]+\/)?[^/]+\/package.json$/.test(path)).map(path => path.slice(14, -13)))
const patterns = yaml.parse(readFileSync(join(repository, 'pnpm-workspace.yaml'), 'utf8')).packages
const workspace = new Map()
for (const pattern of patterns.filter(pattern => !pattern.startsWith('!'))) {
  for (const path of globSync(pattern + '/package.json', { cwd: repository, exclude: path => path.includes('node_modules') })) {
    const manifest = JSON.parse(readFileSync(join(repository, path), 'utf8')); workspace.set(manifest.name, manifest)
  }
}
const entry = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const pending = Object.keys(entry.dependencies), visited = new Set(), missing = new Set()
while (pending.length) {
  const name = pending.pop(); if (visited.has(name)) continue; visited.add(name)
  const manifest = workspace.get(name); if (!manifest) continue
  if (!shipped.has(name)) missing.add(name)
  for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    if (workspace.has(dep) && !manifest.peerDependenciesMeta?.[dep]?.optional) pending.push(dep)
  }
}
if (missing.size) throw new Error('Required workspace packages missing from distribution: ' + [...missing].join(', '))
console.log(JSON.stringify({ verifiedRequiredWorkspacePackages: visited.size, shippedPackages: shipped.size }))
