/** Read the build's pinned, data-only ZIPs without installing or extracting them. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, parse, relative, sep } from 'node:path'
import { fromFdPromise } from 'yauzl'
import { actionEntry } from './pet-actions.mjs'
import { mergeActions, validatePetMedia } from './pet-library.mjs'
import { readPetArchive } from './pet-store.mjs'

const layouts = [
  ['dsh-blue-fat-fish-pet', 'grid', 'dsh-blue-fat-fish-pet-main/'],
  ['dsh-dafeiyu', 'frames', 'dsh-dafeiyu-main/'],
  ['dsh-pet', 'video', 'dsh-pet-main/dsh-pet/'],
]
const hash = data => createHash('sha256').update(data).digest('hex')
const reader = file => fromFdPromise(file.fd, { autoClose: false, strictFileNames: true, validateEntrySizes: true })

function check(ok) {
  if (!ok) throw new Error('Invalid bundled companion')
}

function same(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

async function inspect(path) {
  let current = parse(path).root
  for (const part of path.slice(current.length).split(sep).slice(0, -1)) {
    current = join(current, part)
    const info = await lstat(current)
    check(info.isDirectory() && !info.isSymbolicLink())
  }
  const info = await lstat(path, { bigint: true })
  check(info.isFile() && info.nlink === 1n && info.size > 0n && info.size <= 1024n ** 3n)
  check(relative(path, await realpath(path)) === '')
  return info
}

// One descriptor per operation. No archive handle survives a toggle or logout.
async function withFile(path, read) {
  const before = await inspect(path)
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    check(same(before, await file.stat({ bigint: true })))
    const result = await read(file, before)
    check(same(before, await inspect(path)) && same(before, await file.stat({ bigint: true })))
    return result
  } finally { await file.close() }
}

async function readPack(path, sha256, kind, wrapper, budget) {
  return withFile(path, async (file, identity) => {
    const sha = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false, end: Number(identity.size) - 1 })) sha.update(chunk)
    check(sha.digest('hex') === sha256.toLowerCase())
    const zip = await reader(file)
    const seen = new Set(), dirs = [], names = []
    const pack = await readPetArchive(zip, async entry => {
      const name = entry.fileName, directory = name.endsWith('/')
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000
      check(!entry.isEncrypted() && [0, 8].includes(entry.compressionMethod) && !(entry.externalFileAttributes & 0x408))
      check(directory || !(entry.externalFileAttributes & 0x10))
      check(!mode || mode === (directory ? 0x4000 : 0x8000))
      check(!seen.has(name.toLowerCase()) && entry.fileNameRaw.equals(Buffer.from(name)))
      seen.add(name.toLowerCase())
      const header = await zip.readLocalFileHeaderPromise(entry)
      check(header.fileName.equals(entry.fileNameRaw) && header.generalPurposeBitFlag === entry.generalPurposeBitFlag &&
        header.compressionMethod === entry.compressionMethod)
      if (directory) {
        check(!entry.uncompressedSize)
        dirs.push(name)
        return
      }
      names.push(name)
      budget -= entry.uncompressedSize
      check(budget >= 0)
      const asset = name.startsWith(wrapper) ? name.slice(wrapper.length) : name
      if (kind === 'grid') check(/^(?:assets\/pets\/blue-fat-fish\/)?(?:pet\.json|atlas\.png)$/.test(asset))
      else check(asset.startsWith('assets/') && !asset.includes('/assets/') && actionEntry(asset)?.kind === kind)
    })
    check(dirs.every(dir => names.some(name => name.startsWith(dir))))
    if (kind === 'grid') check(names.length === 2 && pack.appearance === 'blue-fat-fish')
    check(pack.actions.size <= 256)
    // Keep only the action index and hashes. Recheck the bytes on every lazy read.
    for (const [key, { read, ms }] of pack.actions) {
      const digests = (await read()).map(block => {
        validatePetMedia(kind, block)
        return hash(block)
      })
      pack.actions.set(key, { kind, ms, read: () => withFile(path, async (current, info) => {
        check(same(info, identity))
        const blocks = await read(await reader(current))
        check(blocks.every((block, i) => hash(block) === digests[i]))
        return blocks
      }) })
    }
    return { pack, budget }
  })
}

/**
 * @param {string} resourcesPath Absolute local resources directory from the main process.
 * @param {Record<string,{zipSha256:string}>} trusted Pins from the bundled module only.
 * @returns {Promise<object>} Playback data. Missing or invalid declared resources fail the whole set.
 */
export async function readBundledPet(resourcesPath, trusted) {
  check(typeof resourcesPath === 'string' && isAbsolute(resourcesPath) && !/^[\\/]{2}/.test(resourcesPath))
  if (process.platform === 'win32') check(/^[a-z]:[\\/]/i.test(resourcesPath))
  check(resourcesPath.slice(parse(resourcesPath).root.length).split(/[\\/]/).every(part =>
    part && !/[. ]$|\.asar$|[:\x00-\x1f]/i.test(part)))
  const actions = new Map()
  let grid, budget = 640 * 1024 ** 2
  for (const [id, kind, wrapper] of layouts) {
    if (!Object.hasOwn(trusted, id)) continue
    const pin = trusted[id]?.zipSha256
    check(typeof pin === 'string' && /^[a-f0-9]{64}$/i.test(pin))
    const result = await readPack(join(resourcesPath, 'pet-packs', id + '.zip'), pin, kind, wrapper, budget)
    budget = result.budget
    if (result.pack.rows) grid = result.pack
    mergeActions(actions, result.pack.actions)
  }
  for (const key of Object.keys(grid?.rows ?? {})) actions.delete(key)
  check((grid || actions.has('idle')) && actions.size <= 256)
  return { builtin: true, appearance: 'blue-fat-fish', ...grid, actions }
}
