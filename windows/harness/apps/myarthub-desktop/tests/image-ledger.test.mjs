import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImageLedger, imageQuotaDay } from '../src/image-ledger.mjs'
import { imageConfirmationOptions } from '../src/image-dialogs.mjs'

const instant = Date.parse('2026-10-30T12:00:00Z')
const approved = { assertCurrent() {}, confirm: async () => ({ response: 0 }) }
const neverConfirm = { ...approved, confirm: async () => { throw new Error('unexpected confirmation') } }
const successes = count => Array.from({ length: count }, (_, index) => ({ accountId: 'account', sessionId: 'legacy-session',
  operationId: 'legacy-' + index, createdAt: new Date(instant).toISOString(), state: 'succeeded', assetIds: ['asset-' + index] }))
async function fixture(count = 0) {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-quota-'))
  const records = successes(count)
  let now = instant
  const options = { now: () => now, records: () => records }
  const filename = join(directory, 'quota.json')
  const ledger = new ImageLedger(filename, 'account', options)
  await ledger.load()
  return { ledger, records, filename, options, setNow(value) { now = Date.parse(value) } }
}

test('the first 100 images share one allowance and image 101 grants exactly 100 more', async () => {
  const { ledger } = await fixture(99)
  await ledger.authorize('hundredth', ['image-100'], neverConfirm)
  assert.equal((await ledger.snapshot()).used, 100)
  const prompts = []
  await ledger.authorize('next', ['image-101'], { ...approved, confirm: async value => { prompts.push(value); return { response: 0 } } })
  assert.deepEqual(prompts, [{ day: '2026-10-30', used: 100, allowance: 100, count: 1, additional: 100 }])
  assert.equal((await ledger.snapshot()).allowance, 200)
  assert.equal((await ledger.snapshot()).used, 101)
  for (let index = 0; index < 99; index += 9) {
    const size = Math.min(9, 99 - index)
    await ledger.authorize('fill-' + index, Array.from({ length: size }, (_, child) => 'fill-' + (index + child)), neverConfirm)
  }
  assert.equal((await ledger.snapshot()).used, 200)
  await ledger.authorize('third', ['image-201'], approved)
  assert.equal((await ledger.snapshot()).allowance, 300)
})

test('99 plus five reserves the entire batch only after one native approval', async () => {
  const { ledger } = await fixture(99)
  let confirmations = 0
  await ledger.authorize('five', ['a', 'b', 'c', 'd', 'e'], { ...approved, confirm: async value => {
    confirmations++; assert.equal(value.used, 99); assert.equal(value.count, 5); assert.equal((await ledger.read()).days['2026-10-30'].entries.a, undefined)
    return { response: 0 }
  } })
  assert.equal(confirmations, 1)
  assert.equal((await ledger.snapshot()).used, 104)
})

test('declining a crossing batch preserves both allowance and all unreserved children', async () => {
  const { ledger } = await fixture(99)
  await assert.rejects(ledger.authorize('five', ['a', 'b', 'c', 'd', 'e'], { ...approved, confirm: async () => ({ response: 1 }) }), { code: 'IMAGE_APPROVAL_DECLINED' })
  const state = await ledger.snapshot()
  assert.equal(state.used, 99); assert.equal(state.allowance, 100)
  assert.equal(state.entries.a, undefined)
})

test('concurrent conversations and model selections serialize through the same ledger file', async () => {
  const { ledger, filename, options, records } = await fixture(99)
  records.push({ accountId: 'account', sessionId: 'live', operationId: 'live-prepared', createdAt: new Date(instant).toISOString(), phase: 'prepared' })
  const other = new ImageLedger(filename, 'account', options)
  let confirmations = 0
  const refused = { ...approved, confirm: async () => { confirmations++; return { response: 1 } } }
  const results = await Promise.allSettled([
    ledger.authorize('conversation-a', ['live-prepared'], refused),
    other.authorize('conversation-b', ['another-model'], refused),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(confirmations, 1)
  assert.equal((await ledger.snapshot()).used, 100)
})

test('startup releases proven unsent work while retaining pending, unknown and missing receipts', async () => {
  const { ledger, records, filename, options } = await fixture()
  const ids = ['pending', 'unknown', 'prepared', 'upload', 'unsent', 'missing', 'empty-success', 'verified-empty-success']
  await ledger.authorize('crashed', ids, neverConfirm)
  for (const [id, phase, state, assetIds, assetsVerified] of [
    ['pending', 'task-pending'], ['unknown', 'task-unknown'], ['prepared', 'prepared'],
    ['upload', 'upload-unknown'], ['unsent', 'not-submitted'], ['empty-success', 'task-settled', 'succeeded', []],
    ['verified-empty-success', 'task-settled', 'succeeded', [], true],
  ]) records.push({ accountId: 'account', sessionId: 's', operationId: id, createdAt: new Date(instant).toISOString(), phase, state, assetIds, assetsVerified })
  const restored = new ImageLedger(filename, 'account', options)
  await restored.load()
  const snapshot = await restored.snapshot()
  assert.equal(snapshot.used, 4)
  for (const id of ['pending', 'unknown', 'missing', 'empty-success']) assert.equal(snapshot.entries[id].status, 'reserved')
  for (const id of ['prepared', 'upload', 'unsent', 'verified-empty-success']) assert.equal(snapshot.entries[id].status, 'released')
})

test('the next authorization keeps crashed unsent slots released but counts a live prepared batch', async () => {
  const { ledger, records, filename, options } = await fixture(99)
  const receipt = { accountId: 'account', sessionId: 's', phase: 'prepared', createdAt: new Date(instant).toISOString() }
  await ledger.authorize('before', ['crashed'], neverConfirm)
  records.push({ ...receipt, operationId: 'crashed' })
  const restored = new ImageLedger(filename, 'account', options)
  await restored.load()
  assert.equal((await restored.snapshot()).used, 99)
  await restored.authorize('after', ['live'], neverConfirm)
  records.push({ ...receipt, operationId: 'live' })
  const snapshot = await restored.snapshot()
  assert.equal(snapshot.used, 100)
  assert.equal(snapshot.entries.crashed.status, 'released')
  await assert.rejects(restored.authorize('next', ['other'], {
    assertCurrent() {},
    async confirm({ used }) { assert.equal(used, 100); return { response: 1 } },
  }), { code: 'IMAGE_APPROVAL_DECLINED' })
})

test('successful asset identities never shrink or count twice across receipts', async () => {
  const { ledger, records } = await fixture()
  await ledger.authorize('batch', ['one', 'two'], neverConfirm)
  await ledger.settle('one', { assetIds: ['same'] })
  await ledger.settle('two', { assetIds: ['same'] })
  await ledger.settle('one', { assetIds: ['extra'] })
  await ledger.settle('one', { released: true, assetIds: [] })
  records.push({ accountId: 'account', sessionId: 's', operationId: 'one', createdAt: new Date(instant).toISOString(), assetIds: ['same'] })
  await ledger.authorize('more', ['three'], neverConfirm)
  const state = await ledger.snapshot()
  assert.equal(state.used, 3)
  assert.deepEqual(state.entries.one.assetIds, ['same', 'extra'])
})

test('Beijing midnight starts a fresh allowance while prior reservations stay on their original day', async () => {
  const fixtureState = await fixture(100)
  fixtureState.setNow('2026-10-30T15:59:59Z')
  assert.equal(imageQuotaDay('2026-10-30T15:59:59Z'), '2026-10-30')
  assert.equal(imageQuotaDay('2026-10-30T16:00:00Z'), '2026-10-31')
  fixtureState.setNow('2026-10-30T16:00:00Z')
  await fixtureState.ledger.authorize('new-day', ['new-image'], neverConfirm)
  assert.equal((await fixtureState.ledger.snapshot()).used, 1)
  assert.equal((await fixtureState.ledger.snapshot('2026-10-30')).used, 100)
})

test('midnight during approval rechecks the new day and an explicit decline still stops the batch', async () => {
  for (const response of [0, 1]) {
    const state = await fixture(100)
    const authorizing = state.ledger.authorize('cross-midnight', ['child'], { ...approved, confirm: async () => {
      state.setNow('2026-10-30T16:00:00Z'); return { response }
    } })
    if (response === 1) await assert.rejects(authorizing, { code: 'IMAGE_APPROVAL_DECLINED' })
    else await authorizing
    assert.equal((await state.ledger.snapshot()).used, response === 0 ? 1 : 0)
    assert.equal((await state.ledger.snapshot()).allowance, 100)
  }
})

test('migration above 100 requires approval and adds 100 after the imported usage', async () => {
  const { ledger } = await fixture(137)
  let confirms = 0
  await ledger.authorize('after-migration', ['one-more'], { ...approved, confirm: async value => {
    confirms++; assert.equal(value.used, 137); return { response: 0 }
  } })
  assert.equal(confirms, 1)
  assert.equal((await ledger.snapshot()).allowance, 237)
})

test('separate account and device stores retain independent daily allowances', async () => {
  const full = await fixture(100), fresh = await fixture()
  const otherAccount = new ImageLedger(full.filename + '.other', 'other', full.options)
  await otherAccount.load()
  await Promise.all([fresh.ledger.authorize('fresh', ['a'], neverConfirm), otherAccount.authorize('other', ['b'], neverConfirm)])
  assert.equal((await full.ledger.snapshot()).used, 100)
  assert.equal((await fresh.ledger.snapshot()).used, 1)
  assert.equal((await otherAccount.snapshot()).used, 1)
})

test('cancellation after native approval adds no allowance or reservations', async () => {
  const { ledger } = await fixture(100)
  const controller = new AbortController()
  await assert.rejects(ledger.authorize('cancelled', ['never-sent'], { ...approved, signal: controller.signal, confirm: async () => {
    controller.abort(new Error('cancelled')); return { response: 0 }
  } }), /cancelled/)
  assert.equal((await ledger.snapshot()).allowance, 100)
  assert.equal((await ledger.snapshot()).entries['never-sent'], undefined)
})

test('invalid durable quota data fails without replacing the original file', async () => {
  const { ledger, filename } = await fixture()
  const text = JSON.stringify({ version: 1, accountId: 'foreign', days: {} })
  await writeFile(filename, text)
  await assert.rejects(ledger.authorize('blocked', ['child'], neverConfirm), /账本/)
  assert.equal(await readFile(filename, 'utf8'), text)
})

test('native approval is localized, defaults to decline and offers exactly 100 without a checkbox', () => {
  for (const locale of ['zh', 'en']) {
    const options = imageConfirmationOptions({ used: 99, allowance: 100, count: 5 }, locale)
    assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1)
    assert.equal(options.checkboxLabel, undefined); assert.equal(options.checkboxChecked, undefined)
    assert.match(options.buttons[0], /100/)
    assert.match(options.detail, /99/); assert.match(options.detail, /5/)
    assert.equal(options.buttons[1], locale === 'en' ? 'Decline' : '不同意')
  }
})
