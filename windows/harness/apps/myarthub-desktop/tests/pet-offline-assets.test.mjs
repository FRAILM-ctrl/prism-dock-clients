import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { trustedPetPacks } from '../src/pet-bundle.mjs'
import { readBundledPet } from '../src/pet-discovery.mjs'

test('the shipped DSH character runs offline from a pinned, data-only pack including all 23 actions', async () => {
  const resources = fileURLToPath(new URL('../resources', import.meta.url))
  const pet = await readBundledPet(resources, trustedPetPacks)
  assert.equal(pet.builtin, true)
  assert.equal(pet.appearance, 'blue-fat-fish')
  assert.equal(pet.actions.size, 23)
  assert.ok(pet.actions.has('idle') && pet.actions.has('drag') && pet.actions.has('sit:idle'))
  let count = 0
  for (const action of pet.actions.values()) {
    assert.equal(action.kind, 'frames')
    const frames = await action.read()
    for (const frame of frames) {
      assert.equal(frame.subarray(0,8).toString('hex'), '89504e470d0a1a0a')
      assert.equal(frame.readUInt32BE(16), 220)
      assert.equal(frame.readUInt32BE(20), 220)
    }
    count += frames.length
  }
  assert.equal(count, 1006)
  const notices = await readFile(join(resources, 'pet-packs', 'LICENSE.txt'), 'utf8')
  for (const identity of ['minghaoxia61-web/dsh-dafeiyu','xituisuany-max/dsh-client-ui-pet','MIT License']) {
    assert.ok(notices.includes(identity))
  }
})
