/** Per-installation check time and isolated, user-requested Windows downloads. */
import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, mkdtemp, open, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { installerBytes } from './update-release.mjs'

function guard(condition) {
  if (!condition) throw new DOMException('Unsafe Prism Dock update path', 'SecurityError')
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}

async function directory(path) {
  const info = await lstat(path, { bigint: true })
  guard(info.isDirectory() && !info.isSymbolicLink() && relative(path, await realpath(path)) === '')
  return info
}

async function ensure(root) {
  await directory(root)
  const path = join(root, 'PrismDockUpdates')
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  await directory(path)
  return path
}

async function inspect(folder, name, identity) {
  guard(sameFile(folder.identity, await directory(folder.path)))
  const path = join(folder.path, name)
  const info = await lstat(path, { bigint: true })
  guard(info.isFile() && sameFile(identity, info) && relative(path, await realpath(path)) === '')
  return info
}

/**
 * Persist the start of an attempt, including a failed network check, before sending the GET.
 * @param {string} root Electron product profile.
 * @param {number} interval Minimum automatic interval, zero for manual checks.
 * @returns {Promise<number>} Remaining delay, or zero when this attempt owns the timestamp.
 */
export async function beginCheck(root, interval) {
  const path = await ensure(root)
  const marker = join(path, 'last-check')
  const info = await lstat(marker).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (info) {
    guard(info.isFile() && info.nlink === 1)
    const remaining = Math.ceil(info.mtimeMs) + interval - Date.now()
    if (interval && remaining > 0) return Math.min(interval, remaining)
  }
  const temporary = join(path, randomUUID() + '.tmp')
  const file = await open(temporary, 'wx', 0o600)
  try {
    await file.close()
    await directory(path)
    await rename(temporary, marker)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
  return 0
}

/**
 * @param {object} request Verified release, private session, profile, cancellation and progress sink.
 * @returns {Promise<object>} Main-process-only file identity. An existing EXE is never replaced.
 */
export async function saveInstaller({ root, session, release, signal, progress }) {
  const parent = await ensure(root)
  const path = await mkdtemp(join(parent, 'windows-'))
  const folder = { path, identity: await directory(path) }
  const name = randomUUID() + '.part'
  const partial = join(path, name)
  const target = join(path, release.filename)
  const file = await open(partial, 'wx', 0o600)
  const identity = await file.stat({ bigint: true })
  let published = false
  try {
    try {
      const hash = createHash('sha256')
      let written = 0
      for await (const chunk of installerBytes(session, release, signal)) {
        await file.writeFile(chunk)
        hash.update(chunk)
        written += chunk.byteLength
        progress(Math.floor(written * 100 / release.size))
      }
      if (hash.digest('hex') !== release.sha256) throw new DOMException('Installer digest mismatch', 'DataError')
      await file.sync()
    } finally {
      await file.close()
    }
    const info = await inspect(folder, name, identity)
    guard(info.nlink === 1n && info.size === BigInt(release.size))
    // Node writes the stream itself. Preserve Windows' Internet zone checks for a manual launch.
    if (process.platform === 'win32') {
      await writeFile(partial + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=' + release.url + '\r\n', { flag: 'wx' })
      guard((await inspect(folder, name, identity)).nlink === 1n)
    }
    signal.throwIfAborted()
    // NTFS link creation fails if the destination already exists. rename could overwrite it.
    await link(partial, target)
    published = true
  } finally {
    await inspect(folder, name, identity)
    await unlink(partial)
    if (!published) await rmdir(path).catch(() => undefined)
  }
  const final = await inspect(folder, release.filename, identity)
  guard(final.nlink === 1n && final.size === BigInt(release.size))
  return { folder, identity, release }
}

/**
 * @param {object} saved Main-process receipt from saveInstaller.
 * @param {AbortSignal} signal Workspace lifetime.
 * @returns {Promise<string>} Revalidated path for Explorer only, never for execution.
 */
export async function verifiedPath({ folder, identity, release }, signal) {
  const info = await inspect(folder, release.filename, identity)
  guard(info.nlink === 1n && info.size === BigInt(release.size))
  const path = join(folder.path, release.filename)
  const file = await open(path, 'r')
  try {
    guard(sameFile(identity, await file.stat({ bigint: true })))
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) hash.update(chunk)
    if (hash.digest('hex') !== release.sha256) throw new DOMException('Installer changed', 'DataError')
    const final = await inspect(folder, release.filename, identity)
    guard(final.nlink === 1n && info.ctimeNs === final.ctimeNs && final.size === info.size)
  } finally {
    await file.close()
  }
  signal.throwIfAborted()
  return path
}
