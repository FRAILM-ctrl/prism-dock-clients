import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureProductProfile, recoverProductProfile } from '../src/profile.mjs'

async function fixture(t, content) {
  const root = await mkdtemp(join(tmpdir(), 'prism-profile-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const profile = join(root, 'profiles', 'desktop'), plugin = join(root, 'plugin')
  const manifest = join(profile, 'package.json')
  await mkdir(plugin)
  await mkdir(profile, { recursive: true })
  if (content !== undefined) await writeFile(manifest, content)
  return { root, profile, plugin, manifest }
}

// Inject a failure or competing writer at a specific filesystem operation, without timers.
function intercept(t, method, run) {
  const original = fs[method]
  const hook = t.mock.method(fs, method, (...args) => run(original, ...args))
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
}

const yes = async () => true
const unexpected = async () => assert.fail('unexpected recovery prompt')

test('absent and valid object manifests continue without creating files or prompting', async t => {
  const { root, profile, manifest } = await fixture(t)
  const absent = join(root, 'missing')
  assert.equal(await recoverProductProfile(absent, unexpected), true)
  await assert.rejects(readdir(absent), { code: 'ENOENT' })
  assert.equal(await recoverProductProfile(profile, unexpected), true)
  assert.deepEqual(await readdir(profile), [])
  const bytes = Buffer.from(' { "name": "个人", "unknown": 5 }\r\n')
  await writeFile(manifest, bytes)
  assert.equal(await recoverProductProfile(profile, unexpected), true)
  assert.deepEqual(await readFile(manifest), bytes)
  assert.deepEqual(await readdir(profile), ['package.json'])
})

test('refusal, a dismissed prompt and a failed prompt preserve the entire profile', async t => {
  const { profile, manifest, plugin } = await fixture(t, 'null')
  for (const decision of [false, undefined, 1]) {
    assert.equal(await recoverProductProfile(profile, async () => decision), false)
  }
  await assert.rejects(recoverProductProfile(profile, async () => { throw new Error('cancelled') }), /cancelled/)
  await assert.rejects(ensureProductProfile(profile, plugin), /package.json/)
  assert.equal(await readFile(manifest, 'utf8'), 'null')
  assert.deepEqual(await readdir(profile), ['package.json'])
})

test('each confirmed truncation or non-object leaves a distinct exact backup and a vacant DSH manifest', async t => {
  const { root, profile, manifest } = await fixture(t)
  const installed = join(profile, 'node_modules', 'custom')
  await mkdir(installed, { recursive: true })
  await mkdir(join(root, 'sessions'))
  const kept = [join(installed, 'marker'), join(profile, 'cordis.patch.yml'), join(root, 'sessions', 'history')]
  for (const file of kept) await writeFile(file, 'unchanged: ' + file)
  const backups = new Map()
  const splitCharacter = Buffer.from('{"name":"个人').subarray(0, -1)
  for (const source of ['', '{', splitCharacter, '{"dsh":\r\n', '{"a":1', '[]', 'null', 'false', '"text"', '0']) {
    const bytes = Buffer.from(source)
    await writeFile(manifest, bytes, { flag: 'wx' })
    let prompts = 0
    assert.equal(await recoverProductProfile(profile, async () => {
      prompts++
      assert.deepEqual(await readFile(manifest), bytes)
      return true
    }), true)
    assert.equal(prompts, 1)
    await assert.rejects(readFile(manifest), { code: 'ENOENT' })
    const added = (await readdir(profile)).filter(name => name.startsWith('.myarthub-profile-backup-') && !backups.has(name))
    assert.equal(added.length, 1)
    backups.set(added[0], bytes)
  }
  for (const [folder, bytes] of backups) {
    assert.deepEqual(await readdir(join(profile, folder)), ['package.json'])
    assert.deepEqual(await readFile(join(profile, folder, 'package.json')), bytes)
  }
  for (const file of kept) assert.equal(await readFile(file, 'utf8'), 'unchanged: ' + file)
})

test('non-EOF syntax, undecodable bytes and non-files are not interpreted as truncation', async t => {
  const { profile, manifest } = await fixture(t)
  await mkdir(manifest)
  await assert.rejects(recoverProductProfile(profile, unexpected), /普通文件/)
  await fs.rmdir(manifest)
  for (const [bytes, reason] of [
    [Buffer.from('{"a":1,}'), /无法解析/],
    [Buffer.from([0xff, 0xfe]), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' }],
    [Buffer.from([0x7b, 0x7d, 0xe4]), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' }],
  ]) {
    await writeFile(manifest, bytes)
    await assert.rejects(recoverProductProfile(profile, unexpected), reason)
    assert.deepEqual(await readFile(manifest), bytes)
  }
})

test('an unreadable manifest is neither missing nor eligible for reset', async t => {
  const { profile } = await fixture(t, '{')
  intercept(t, 'readFile', async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
  await assert.rejects(recoverProductProfile(profile, unexpected), { code: 'EACCES' })
  assert.deepEqual(await readdir(profile), ['package.json'])
})

test('an occupied backup name cannot overwrite an earlier backup or retire the manifest', async t => {
  const { profile, manifest } = await fixture(t, '{')
  const folder = await mkdtemp(join(profile, '.myarthub-profile-backup-'))
  const backup = join(folder, 'package.json')
  await writeFile(backup, 'earlier')
  intercept(t, 'mkdtemp', async () => folder)
  await assert.rejects(recoverProductProfile(profile, yes), { code: 'EEXIST' })
  assert.equal(await readFile(backup, 'utf8'), 'earlier')
  assert.equal(await readFile(manifest, 'utf8'), '{')
})

test('a failed backup readback keeps the original at its live path', async t => {
  const { profile, manifest } = await fixture(t, '{"x":')
  intercept(t, 'writeFile', (write, path, _data, options) => write(path, 'incomplete', options))
  await assert.rejects(recoverProductProfile(profile, yes), /备份校验失败/)
  assert.equal(await readFile(manifest, 'utf8'), '{"x":')
})

test('an edit while confirmation is open invalidates the decision', async t => {
  const { profile, manifest } = await fixture(t, '{')
  await assert.rejects(recoverProductProfile(profile, async () => {
    await writeFile(manifest, '{}')
    return true
  }), /已变化/)
  assert.equal(await readFile(manifest, 'utf8'), '{}')
  assert.deepEqual(await readdir(profile), ['package.json'])
})

test('a concurrent write during backup leaves both revisions available', async t => {
  const { profile, manifest } = await fixture(t, '{')
  let backup
  intercept(t, 'writeFile', async (write, path, data, options) => {
    backup = path
    await write(path, data, options)
    await write(manifest, '{}')
  })
  await assert.rejects(recoverProductProfile(profile, yes), /已变化/)
  assert.equal(await readFile(manifest, 'utf8'), '{}')
  assert.equal(await readFile(backup, 'utf8'), '{')
})

test('an edit racing the final rename is restored instead of discarded', async t => {
  const { profile, manifest } = await fixture(t, '{')
  intercept(t, 'rename', async (rename, from, to) => {
    await writeFile(manifest, '{"name":"concurrent"}')
    await rename(from, to)
  })
  await assert.rejects(recoverProductProfile(profile, yes), /已变化/)
  assert.equal(await readFile(manifest, 'utf8'), '{"name":"concurrent"}')
})

test('a newly recreated manifest is left alone and stops recovery', async t => {
  const { profile, manifest } = await fixture(t, '{')
  intercept(t, 'rename', async (rename, from, to) => {
    await rename(from, to)
    await writeFile(manifest, '{}', { flag: 'wx' })
  })
  await assert.rejects(recoverProductProfile(profile, yes), /已重新创建/)
  assert.equal(await readFile(manifest, 'utf8'), '{}')
})

test('product installation replaces the manifest atomically and retains user settings', async t => {
  const { root, profile, manifest, plugin } = await fixture(t, '{')
  assert.equal(await recoverProductProfile(profile, yes), true)
  const source = '{"name":"mine","dependencies":{"custom":"1.0.0"},"dsh":{"profile":{"bundles":["desktop-host"]}}}'
  await writeFile(manifest, source, { flag: 'wx' })
  const prior = join(root, 'prior')
  await link(manifest, prior)
  await ensureProductProfile(profile, plugin)
  assert.equal(await readFile(prior, 'utf8'), source)
  const result = JSON.parse(await readFile(manifest, 'utf8'))
  assert.equal(result.name, 'mine')
  assert.ok(result.dsh.profile.bundles.includes('desktop-host'))
  assert.equal(result.dependencies.custom, '1.0.0')
  assert.equal(result.dependencies['@myarthub/desktop-plugin'], 'file:' + plugin)
})

test('failed atomic replacement leaves the previous manifest and no temporary file', async t => {
  const { profile, manifest, plugin } = await fixture(t, '{}')
  intercept(t, 'rename', async (_rename, from, to) => {
    assert.equal(to, manifest)
    assert.ok(JSON.parse(await readFile(from, 'utf8')).dependencies['@myarthub/desktop-plugin'])
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  })
  await assert.rejects(ensureProductProfile(profile, plugin), { code: 'EBUSY' })
  assert.equal(await readFile(manifest, 'utf8'), '{}')
  assert.deepEqual((await readdir(profile)).sort(), ['cordis.patch.yml', 'node_modules', 'package.json'])
})

for (const [change, source, expected] of [['edit', '{}', /已变化/], ['creation', undefined, { code: 'EEXIST' }]]) {
  test('product installation preserves a concurrent manifest ' + change, async t => {
    const { profile, manifest, plugin } = await fixture(t, source)
    intercept(t, 'open', async (open, ...args) => {
      await writeFile(manifest, '{"mine":true}')
      return open(...args)
    })
    await assert.rejects(ensureProductProfile(profile, plugin), expected)
    assert.equal(await readFile(manifest, 'utf8'), '{"mine":true}')
  })
}
