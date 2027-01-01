/** Preserve user-installed profile dependencies and bundles while ensuring the owned distribution is present. */
import { randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, lstat, open, readlink, readFile, writeFile, symlink, unlink, rename, realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { isMap, isSeq, isScalar, parseDocument } from 'yaml'

const product = '@myarthub/desktop-plugin'
const remote = 'ds-harness-remote'
const ownedBundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', product]
const backupName = 'cordis.patch.myarthub-legacy.backup'

async function readManifest(filename) {
  let stat
  try { stat = await lstat(filename, { bigint: true }) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  if (!stat.isFile()) throw new Error('工作区 package.json 不是普通文件，未修改')
  return { stat, bytes: await readFile(filename) }
}

function parseManifest({ bytes }) {
  // A truncated JSON string may end partway through a UTF-8 character.
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const source = decoder.decode(bytes, { stream: true })
  let value
  try { value = JSON.parse(source) }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    if (!error.message.startsWith('Unterminated string')) decoder.decode()
    // V8 reports a missing delimiter at the end offset, not always as "Unexpected end".
    const position = / at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(error.message)
    if (error.message === 'Unexpected end of JSON input' || Number(position?.[1]) === source.length) return null
    throw new Error('工作区 package.json 无法解析，请检查原文件后重试')
  }
  decoder.decode() // Never accept a complete JSON value followed by an incomplete character.
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value
}

async function requireUnchanged(filename, original) {
  const current = await readManifest(filename)
  if (!current || current.stat.dev !== original.stat.dev || current.stat.ino !== original.stat.ino ||
      current.stat.mtimeNs !== original.stat.mtimeNs || !current.bytes.equals(original.bytes)) {
    throw new Error('工作区 package.json 已变化，请重新检查后重试')
  }
}

/**
 * Before DSH applyRelease, set aside only a truncated or non-object profile manifest.
 * @param {string} profile The signed-in account's desktop profile directory.
 * @param {() => Promise<boolean>} confirm Ask once before changing the profile; only true authorizes recovery.
 * @returns {Promise<boolean>} True to continue (including absent or valid), false to stop on refusal.
 * Read errors, ambiguous syntax, backup failures and concurrent edits reject startup.
 */
export async function recoverProductProfile(profile, confirm) {
  const filename = join(profile, 'package.json')
  const original = await readManifest(filename)
  if (!original || parseManifest(original) !== null) return true
  if (await confirm() !== true) return false
  await requireUnchanged(filename, original)

  const folder = await mkdtemp(join(profile, '.myarthub-profile-backup-'))
  const backup = join(folder, 'package.json')
  await writeFile(backup, original.bytes, { flag: 'wx', mode: 0o600, flush: true })
  if (!(await readFile(backup)).equals(original.bytes)) throw new Error('工作区清单备份校验失败，原文件已保留')

  // A rename captures even a replacement racing the last check. Never unlink the live path.
  await requireUnchanged(filename, original)
  const retired = join(folder, 'retired')
  await rename(filename, retired)
  try { await requireUnchanged(retired, original) }
  catch (error) {
    // Restore only into a vacant name. On conflict both files remain available.
    await link(retired, filename)
    await unlink(retired)
    throw error
  }
  await unlink(retired)
  if (await readManifest(filename)) throw new Error('工作区 package.json 已重新创建，未覆盖新文件，请重试')
  return true
}

async function writeManifest(filename, original, manifest) {
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  if (original?.bytes.equals(bytes)) return requireUnchanged(filename, original)
  const temporary = filename + '.' + randomUUID() + '.tmp'
  const file = await open(temporary, 'wx', 0o600)
  let renamed = false
  try {
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally { await file.close() }
    if (!original) {
      await link(temporary, filename)
      return
    }
    await requireUnchanged(filename, original)
    await rename(temporary, filename)
    renamed = true
  } finally {
    if (!renamed) await unlink(temporary)
  }
}

export function mergeProfile(current, pluginDirectory, remoteDirectory) {
  const selected = current?.dsh?.profile?.bundles
  const remoteEnabled = remoteDirectory && (!Object.hasOwn(current?.dependencies ?? {}, remote)
    || !Array.isArray(selected) || selected.includes(remote))
  const bundles = remoteEnabled ? [...ownedBundles.slice(0, -1), remote, product] : ownedBundles
  return { name: 'myarthub-profile', private: true, ...current,
    dependencies: { ...current?.dependencies, [product]: 'file:' + pluginDirectory,
      ...(remoteDirectory ? { [remote]: 'file:' + remoteDirectory } : {}) },
    dsh: { ...current?.dsh, profile: { ...current?.dsh?.profile,
      bundles: [...bundles, ...new Set((current?.dsh?.profile?.bundles ?? []).filter(name => !bundles.includes(name)))] } } }
}
/** Link only the reserved owned package. Refresh a stale link after relocation; never replace a real user directory. */
export async function ensureOwnedPluginLink(profile, pluginDirectory) {
  await ensureBundleLink(profile, product, pluginDirectory)
}

async function ensureBundleLink(profile, name, pluginDirectory) {
  const parts = name.split('/'), scope = join(profile, 'node_modules', ...parts.slice(0, -1)), link = join(scope, parts.at(-1))
  await mkdir(scope, { recursive: true })
  let backup
  try {
    const info = await lstat(link)
    if (!info.isSymbolicLink()) {
      if (name !== remote || !info.isDirectory()) throw new Error('Prism Dock 预装插件位置被已有目录占用: ' + name)
      const existing = JSON.parse(await readFile(join(link, 'package.json'), 'utf8'))
      if (existing.name !== remote) throw new Error('Remote 安装位置包含其他包，原目录已保留')
      const accountProfile = await realpath(profile), actual = await realpath(link)
      if (!actual.startsWith(accountProfile + sep)) throw new Error('Remote 安装目录超出当前账号 profile，原目录已保留')
      backup = join(await mkdtemp(join(accountProfile, '.myarthub-remote-backup-')), 'package')
      await rename(link, backup)
    } else {
      if (resolve(await readlink(link)) === resolve(pluginDirectory)) return
      await unlink(link)
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  try { await symlink(pluginDirectory, link, process.platform === 'win32' ? 'junction' : 'dir') }
  catch (error) {
    if (backup) await rename(backup, link)
    throw error
  }
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function generatedRow(row) {
  if (exactKeys(row, ['id', 'disabled'])) {
    return ['agent-default-model', 'desktop-product-telemetry', 'ui-settings-account'].includes(row.id) && row.disabled === true
  }
  if (exactKeys(row, ['id', 'config'])) {
    return row.id === 'product-analytics' && exactKeys(row.config, ['enabled']) && row.config.enabled === false
  }
  if (!exactKeys(row, ['insert']) || !Array.isArray(row.insert) || row.insert.length !== 1) return false
  const entry = row.insert[0]
  if (exactKeys(entry, ['id', 'name'])) return entry.id === 'myarthub-client' && entry.name === product
  return exactKeys(entry, ['id', 'name', 'config'])
    && entry.id === 'myarthub-default-model' && entry.name === product + '/default-model'
    && entry.config !== null && typeof entry.config === 'object' && !Array.isArray(entry.config)
}

function literalNode(node) {
  if (node === null) return true
  if (node.anchor || node.tag || node.comment || node.commentBefore) return false
  if (isScalar(node)) return true
  if (isSeq(node)) return node.items.every(literalNode)
  if (isMap(node)) return node.items.every(pair => literalNode(pair.key) && literalNode(pair.value))
  return false
}

function migratedPatch(source) {
  if (source.startsWith('\uFEFF')) return '\uFEFF' + migratedPatch(source.slice(1))
  const document = parseDocument(source, { keepSourceTokens: true })
  if (document.errors.length) throw new Error('Prism Dock profile patch parse failed: ' + document.errors[0].message)
  const sequence = document.contents
  if (sequence === null || (isScalar(sequence) && sequence.value === null && sequence.source === '')) {
    const before = source.slice(0, document.range[1]), after = source.slice(document.range[1])
    return before + (before.endsWith('\n') || before.length === 0 ? '' : '\n') + '[]' + (after.startsWith('\n') ? '' : '\n') + after
  }
  if (!isSeq(sequence)) throw new Error('Prism Dock profile patch must be a YAML array')
  const matched = sequence.items.map(node => node !== null && literalNode(node) && generatedRow(node.toJSON()))
  sequence.items.forEach((node, index) => {
    const row = node?.toJSON()
    if (!Array.isArray(row?.insert) || matched[index]) return
    if (row.insert.some(entry => ['myarthub-default-model', 'myarthub-client'].includes(entry?.id))) {
      throw new Error('Prism Dock profile contains an edited reserved insert that would create a duplicate service; merge it into an id-targeted override before retrying. The original patch was preserved.')
    }
  })
  if (!matched.some(Boolean)) return source
  const removed = matched.map((value, index) => value && sequence.items[index].toJSON().insert?.[0]?.id !== 'myarthub-default-model')
  const ranges = []
  sequence.items.forEach((node, index) => {
    if (!matched[index] || removed[index]) return
    const config = node.toJSON().insert[0].config
    const ending = source.slice(node.range[0], node.range[1]).endsWith('\r\n') ? '\r\n'
      : source.slice(node.range[0], node.range[1]).endsWith('\n') ? '\n' : ''
    ranges.push([node.range[0], node.range[1], JSON.stringify({ id: 'myarthub-default-model', config }) + ending])
  })
  if (sequence.flow) {
    const firstRetained = removed.findIndex(value => !value)
    sequence.items.forEach((node, index) => {
      if (removed[index]) ranges.push([node.range[0], node.range[1]])
      if ((index > 0 && removed[index]) || (removed[0] && index === firstRetained)) {
        const comma = sequence.srcToken.items[index].start.find(token => token.type === 'comma')
        if (comma) ranges.push([comma.offset, comma.offset + comma.source.length])
      }
    })
    if (removed.every(Boolean)) {
      const trailing = sequence.srcToken.items.at(-1)
      if (!trailing.value) {
        const comma = trailing.start.find(token => token.type === 'comma')
        if (comma) ranges.push([comma.offset, comma.offset + comma.source.length])
      }
    }
  } else {
    sequence.items.forEach((node, index) => {
      if (!removed[index]) return
      const marker = sequence.srcToken.items[index].start.find(token => token.type === 'seq-item-ind')
      const lineStart = source.lastIndexOf('\n', marker.offset - 1) + 1
      ranges.push([lineStart, node.range[1]])
    })
    if (removed.every(Boolean)) ranges[0][2] = source.includes('\r\n') ? '[]\r\n' : '[]\n'
  }
  let result = source
  for (const [start, end, replacement = ''] of ranges.sort((left, right) => right[0] - left[0])) result = result.slice(0, start) + replacement + result.slice(end)
  return result
}

async function migrateUserPatch(profile) {
  const filename = join(profile, 'cordis.patch.yml')
  let original
  try { original = await readFile(filename) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    await writeFile(filename, '[]\n', { flag: 'wx', mode: 0o600 })
    return
  }
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original)
  const migrated = Buffer.from(migratedPatch(source))
  if (original.equals(migrated)) return
  const backup = join(profile, backupName)
  try { await writeFile(backup, original, { flag: 'wx', mode: 0o600 }) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (!(await readFile(backup)).equals(original)) throw new Error('Prism Dock profile migration backup already exists with different content; both files were preserved')
  }
  await writeFile(filename, migrated)
}

/**
 * Install the owned bundle below user settings and migrate only unchanged generated overrides.
 * @param {string} profile The existing desktop profile directory.
 * @param {string} pluginDirectory The shipped Prism Dock plugin package directory.
 * @param {string} [remoteDirectory] Fixed Remote package in the shipped runtime; no online installation.
 * @returns {Promise<void>} Resolves after preserving the original patch backup and ensuring the profile package/link.
 */
export async function ensureProductProfile(profile, pluginDirectory, remoteDirectory) {
  await mkdir(profile, { recursive: true })
  const filename = join(profile, 'package.json')
  const original = await readManifest(filename)
  const current = original && parseManifest(original)
  if (current === null) throw new Error('工作区 package.json 损坏，原文件已保留，请重新启动后确认恢复')
  const merged = mergeProfile(current, pluginDirectory, remoteDirectory)
  await migrateUserPatch(profile)
  await ensureOwnedPluginLink(profile, pluginDirectory)
  if (remoteDirectory) await ensureBundleLink(profile, remote, remoteDirectory)
  await writeManifest(filename, original, merged)
}
