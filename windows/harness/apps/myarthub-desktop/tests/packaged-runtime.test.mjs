import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import copyHostRuntime from '../scripts/copy-host-runtime.cjs'

test('the retired copy hook refuses execution without creating resources or touching the old cache', async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-retired-hook-'))
  const cache = join(root, 'cache.txt')
  await writeFile(cache, 'retained historical cache')
  const projectDir = join(root, 'project')
  await mkdir(projectDir)
  const appOutDir = join(root, 'output')
  await assert.rejects(copyHostRuntime({ packager: { projectDir }, appOutDir }), /retired.*prepare-official-runtime/s)
  await assert.rejects(access(appOutDir), { code: 'ENOENT' })
  assert.equal(await readFile(cache, 'utf8'), 'retained historical cache')
})
