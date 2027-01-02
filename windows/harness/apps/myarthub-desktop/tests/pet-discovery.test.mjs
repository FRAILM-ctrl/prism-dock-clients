/** Synthetic dimensions and media signatures only. No playable artwork or plugin code. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { readBundledPet } from '../src/pet-discovery.mjs'
import { mediaSource, petPage } from '../src/pet-preview.mjs'
import { petStore } from '../src/pet-store.mjs'

const hash = data => createHash('sha256').update(data).digest('hex')
const json = value => Buffer.from(JSON.stringify(value))
const grid = 'dsh-blue-fat-fish-pet', frames = 'dsh-dafeiyu', video = 'dsh-pet'
const atlas = 'assets/pets/blue-fat-fish/'
const idle = 'assets/pet/idle_0/1.png', wave = 'assets/pet/wave_0/1.png'
const clip = 'assets/webm/待机呼吸休闲.webm'
const webm = Buffer.from('1a45dfa39f4282847765626d', 'hex')
const png = Buffer.alloc(33)
Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png)
png.writeUInt32BE(2, 16)
png.writeUInt32BE(1, 20)
const meta = { format: 'dsh-grid-v1', id: 'blue-fat-fish', image: 'atlas.png', columns: 2,
  cellWidth: 1, cellHeight: 1, actions: { idle: { frames: 2, durationMs: 60 } } }
const gridFiles = { 'pet.json': json(meta), 'atlas.png': png }
const prefixed = (prefix, files) => Object.fromEntries(Object.entries(files).map(([key, data]) => [prefix + key, data]))

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'pet28-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const resourcesPath = join(root, 'resources')
  const folder = join(resourcesPath, 'pet-packs')
  await mkdir(folder, { recursive: true })
  const trusted = {}
  const path = id => join(folder, id + '.zip')
  const put = async (id, files) => {
    const data = Buffer.isBuffer(files) ? files : Buffer.from(zipSync(files))
    await writeFile(path(id), data)
    trusted[id] = { ...trusted[id], zipSha256: hash(data) }
    return path(id)
  }
  const discover = () => readBundledPet(resourcesPath, trusted)
  return { root, resourcesPath, folder, trusted, put, discover }
}

test('no pins, unsupported IDs, sidecar claims and arbitrary ZIP names never authorize a pack', async t => {
  const { resourcesPath, folder, trusted, put, discover } = await setup(t)
  const path = await put(grid, gridFiles)
  await writeFile(join(folder, 'trusted.json'), json(trusted))
  for (const pins of [{}, { other: trusted[grid] }, { [grid]: { zipSha256: '0'.repeat(64) } }]) {
    await assert.rejects(readBundledPet(resourcesPath, pins))
  }
  await rename(path, join(folder, 'other.zip'))
  await assert.rejects(discover())
})

test('approved ZIP layouts play using the same rows, pose precedence and bytes as manual import', async t => {
  const { root, put, discover } = await setup(t)
  const archives = [
    await put(grid, prefixed(grid + '-main/' + atlas, gridFiles)),
    await put(frames, prefixed(frames + '-main/', { [idle]: png, [wave]: png, 'assets/pet/music_0/1.png': png })),
    await put(video, prefixed('dsh-pet-main/dsh-pet/', { [clip]: webm, 'assets/webm/点击回应-元气挥手.webm': webm })),
  ]
  const before = await readdir(root, { recursive: true })
  const pack = await discover()
  assert.equal(pack.actions.has('idle'), false)
  assert.equal(pack.actions.get('waving').kind, 'video')
  assert.deepEqual(await pack.actions.get('music').read(), [png])
  assert.deepEqual(await readdir(root, { recursive: true }), before)
  assert.ok(!JSON.stringify(pack).includes('pet-packs'))
  const manual = await petStore(root).prepare(archives)
  try {
    assert.deepEqual(pack.rows, manual.rows)
    assert.deepEqual(pack.png, manual.png)
    assert.deepEqual([...pack.actions.keys()], [...manual.actions.keys()])
    for (const [key, action] of manual.actions) {
      assert.deepEqual(await pack.actions.get(key).read(), await action.read())
    }
  } finally { await manual.dispose() }
})

test('authenticated ZIPs still reject scripts, foreign layouts, links, ambiguous names and damaged media', async t => {
  const { put, discover } = await setup(t)
  const invalid = [
    { ...gridFiles, 'plugin/index.js': Buffer.from('fixture') },
    { ...gridFiles, 'extra.png': png },
    { ...gridFiles, '../atlas.png': png },
    { ...gridFiles, 'sub\\atlas.png': png },
    { ...gridFiles, 'atlas.png:alt': png },
    { ...gridFiles, 'atlas.png': [png, { attrs: 0xa1ff0000 }] },
    { ...gridFiles, 'atlas.png': [png, { attrs: 0x400 }] },
    { ...gridFiles, ...prefixed(atlas, gridFiles) },
    { ...gridFiles, 'pet.json': json({ ...meta, script: 'fixture' }) },
    { ...gridFiles, 'pet.json': json({ ...meta, id: 'other' }) },
    { ...gridFiles, 'pet.json': json({ ...meta, image: '../atlas.png' }) },
    { ...gridFiles, 'pet.json': Buffer.alloc(16385) },
    { ...gridFiles, 'atlas.png': Buffer.alloc(33) },
    { 'pet.json': json(meta) },
    Buffer.from('invalid'),
  ]
  const mismatched = Buffer.from(zipSync(gridFiles))
  mismatched.write('badx.mjs', 30)
  invalid.push(mismatched)
  for (const [i, files] of invalid.entries()) {
    await put(grid, files)
    await assert.rejects(discover(), 'grid case ' + i)
  }
})

test('a damaged required pack or a set without idle cannot start playback', async t => {
  const { put, discover } = await setup(t)
  await put(frames, { [wave]: png })
  await assert.rejects(discover())
  await put(grid, gridFiles)
  assert.deepEqual(await (await discover()).actions.get('waving').read(), [png])
  for (const files of [{ 'assets/pet/idle_0/2.png': png }, { 'assets/pet/idle_0/129.png': png },
    { [idle]: Buffer.alloc(33) }, { [idle]: png, [clip]: webm }, { [idle]: png, 'assets/pet/x/assets/pet/wave_0/1.png': png }]) {
    await put(frames, files)
    await assert.rejects(discover())
  }
})

test('root traversal, UNC, hard links, junctions and linked ancestors are never candidates', async t => {
  const { root, resourcesPath, folder, put, trusted, discover } = await setup(t)
  const path = await put(grid, gridFiles)
  for (const bad of ['.', resourcesPath + '/./', root + '/elsewhere/../resources', '//invalid/resources',
    '\\\\?\\C:\\fixture', 'C:relative']) {
    await assert.rejects(readBundledPet(bad, trusted))
  }
  const second = join(root, 'second.zip')
  await link(path, second)
  await assert.rejects(discover())
  await unlink(second)
  const target = join(root, 'actual')
  await rename(folder, target)
  const type = process.platform === 'win32' ? 'junction' : 'dir'
  await symlink(target, folder, type)
  try { await assert.rejects(discover()) } finally { await unlink(folder) }
})

test('a bundled action is read in numeric order and rechecked on each request', async t => {
  const { put, discover } = await setup(t)
  const second = Buffer.from(png)
  second.writeUInt32BE(3, 16)
  const path = await put(frames, { 'assets/pet/idle_0/2.png': second, [idle]: png })
  const pack = await discover()
  assert.deepEqual(await pack.actions.get('idle').read(), [png, second])
  await writeFile(path, Buffer.from('changed'))
  await assert.rejects(pack.actions.get('idle').read())
})

test('reject damaged CRCs and unsupported ZIP content even with a matching builder digest', async t => {
  const { put, discover } = await setup(t)
  const data = Buffer.from(zipSync({ [idle]: png }, { level: 0 }))
  data[data.indexOf(png) + 32] ^= 1
  await put(frames, data)
  await assert.rejects(discover())
  await put(frames, { [idle]: [png, { attrs: 0x10 }] })
  await assert.rejects(discover())
  await put(frames, { 'assets/': Buffer.alloc(0), 'assets/pet/': Buffer.alloc(0), [idle]: png })
  assert.deepEqual(await (await discover()).actions.get('idle').read(), [png])
})

test('the existing main-process media bridge exposes only playable data and rejects stale sources', async t => {
  const { put, discover } = await setup(t)
  await put(grid, gridFiles)
  const path = await put(frames, { [wave]: png })
  const pack = await discover()
  let request
  const mainFrame = {}
  const bind = mediaSource({ mainFrame, isDestroyed: () => false, getURL: () => pathToFileURL(petPage()).href,
    ipc: { handle(name, fn) { assert.equal(name, 'pet:media'); request = fn } } })
  const message = bind(pack)
  assert.deepEqual(message.png, png)
  assert.deepEqual(message.clips, { waving: { kind: 'frames', ms: 125 } })
  assert.doesNotMatch(JSON.stringify(message), /node_modules|pet-packs|fixture|\.zip|\.png|sha256/i)
  const read = () => request({ senderFrame: mainFrame }, message.version, 'waving')
  assert.deepEqual(await read(), [png])
  await unlink(path)
  assert.equal(await read(), null)
})
