/** Generate local stable metadata for R2 clients and the legacy Gitee feed. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assertStableClientVersion } from '../src/client-update-config.mjs'
import { MYARTHUB_DOWNLOAD_ORIGIN, MYARTHUB_UPDATE_REPOSITORY } from '../download-site/archived-origins.mjs'

/**
 * Hash an existing installer and bind its download URL to the stable product version.
 * @param options Version, local installer, public R2 or legacy Gitee release URL and release time.
 * @returns YAML accepted by both installed generic-provider configurations.
 */
export async function createClientUpdateManifest({ version, installer, downloadUrl, now = new Date() }) {
  assertStableClientVersion(version)
  const url = new URL(downloadUrl)
  const r2Prefix = `/releases/${version}/`
  const r2 = url.origin === MYARTHUB_DOWNLOAD_ORIGIN && url.pathname.startsWith(r2Prefix)
    && /^[a-f0-9]{8,40}\/[^/]+\.exe$/iu.test(url.pathname.slice(r2Prefix.length))
  const legacyPrefix = `${MYARTHUB_UPDATE_REPOSITORY}/releases/download/v${version}/`
  const legacy = url.href.startsWith(legacyPrefix) && /^[^/]+\.exe$/iu.test(url.href.slice(legacyPrefix.length))
  if ((!r2 && !legacy) || url.username || url.password || url.search || url.hash) {
    throw new Error('Installer URL must match this product version in MyArtHub R2 or the MyArtHub Gitee repository')
  }
  const path = resolve(installer)
  const info = await stat(path)
  if (!info.isFile() || info.size === 0 || !basename(path).toLowerCase().endsWith('.exe')) {
    throw new Error('Installer must be an existing nonempty .exe file')
  }
  if (decodeURIComponent(url.pathname.split('/').at(-1)) !== basename(path)) {
    throw new Error('Installer filename must match the download URL')
  }
  const digest = createHash('sha512')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  const sha512 = digest.digest('base64')
  const quoted = JSON.stringify(url.href)
  return `version: ${JSON.stringify(version)}\nfiles:\n  - url: ${quoted}\n    sha512: ${sha512}\n    size: ${info.size}\npath: ${quoted}\nsha512: ${sha512}\nreleaseDate: ${JSON.stringify(now.toISOString())}\n`
}

/**
 * Write a new local latest.yml; uploading artifacts and promoting feeds are separate operations.
 * @param args CLI options for installer, public download URL and new output file.
 * @returns Completion after the metadata file is written without replacing existing output.
 */
export async function prepareClientUpdate(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    installer: { type: 'string' }, 'download-url': { type: 'string' }, out: { type: 'string' },
  } })
  if (!values.installer || !values['download-url'] || !values.out) {
    throw new Error('Required: --installer <existing.exe> --download-url <public release URL> --out <new latest.yml>')
  }
  const product = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const manifest = await createClientUpdateManifest({
    version: product.version, installer: values.installer, downloadUrl: values['download-url'],
  })
  const output = resolve(values.out)
  await writeFile(output, manifest, { encoding: 'utf8', flag: 'wx' })
  console.log(`Prepared MyArtHub ${product.version} update metadata: ${output}`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepareClientUpdate()
