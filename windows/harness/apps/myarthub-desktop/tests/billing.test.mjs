import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ConversationBilling } from '../src/billing.mjs'
import { ProductHostChannel } from '../src/native-channel.mjs'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-billing-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const calls = []
  const filename = join(directory, 'billing.json')
  let fail = false
  const costs = new Map([['text-a', '0.00000001'], ['text-b', '0.12000300'], ['image-a', '0.07'], ['image-b', '0.08'], ['text-c', '0.01']])
  const lookup = async payload => {
    calls.push(payload)
    if (fail) throw new Error('offline')
    return { balanceCny: calls.length === 1 ? '20.00' : '19.73', receipts: [
      ...payload.textRequestIds.map(id => ({ kind: 'text', id, chargedCny: costs.get(id) })),
      ...payload.imageTaskIds.map(id => ({ kind: 'image', id, chargedCny: costs.get(id) })),
    ] }
  }
  async function open(accountId = 'owner-a') {
    const billing = new ConversationBilling(filename, accountId, lookup, () => {})
    await billing.load()
    return billing
  }
  return { open, calls, costs, offline: value => { fail = value } }
}

test('one turn combines multiple text calls and image tasks, with exact totals isolated by conversation and account', async t => {
  const f = await fixture(t)
  const billing = await f.open()
  billing.refreshWallet()
  await billing.idle()
  assert.equal(billing.balanceCny, '20.00')
  assert.deepEqual(f.calls, [{ textRequestIds: [], imageTaskIds: [] }])

  const channel = new ProductHostChannel((action, { sessionId }) => {
    if (action === 'billing-turn-start') billing.beginTurn(sessionId)
    if (action === 'billing-turn-end') billing.endTurn(sessionId)
    return {}
  })
  channel.open()
  const turnEvent = async phase => {
    const replies = []
    channel.handle({ type: 'myarthub-request', requestId: phase, action: 'billing-turn-' + phase,
      value: { sessionId: 'chat-a' } }, reply => replies.push(reply))
    await channel.idle()
    assert.deepEqual(replies, [{ type: 'myarthub-reply', requestId: phase, value: {} }])
  }
  await turnEvent('start')
  billing.record('text', 'text-a', 'chat-a')
  billing.record('image', 'image-a', 'chat-a')
  billing.record('image', 'image-b', 'chat-a')
  billing.finishOutsideTurn('chat-a')
  billing.record('text', 'text-b', 'chat-a')
  billing.record('text', 'text-b', 'chat-b')
  await billing.idle()
  assert.equal(f.calls.length, 1)
  await turnEvent('end')
  await billing.idle()
  assert.equal(f.calls.length, 2)
  assert.deepEqual(f.calls[1], { textRequestIds: ['text-a', 'text-b'], imageTaskIds: ['image-a', 'image-b'] })
  assert.equal(billing.balanceCny, '19.73')
  assert.equal(billing.total('chat-a'), '0.27000301')
  assert.equal(billing.total('chat-b'), '0.00')

  const resumed = await f.open()
  assert.equal(resumed.total('chat-a'), '0.27000301')
  resumed.record('image', 'image-b', 'chat-a')
  resumed.finishOutsideTurn('chat-a')
  await resumed.idle()
  assert.equal(f.calls.length, 2)
  const other = await f.open('owner-b')
  assert.equal(other.total('chat-a'), '0.00')
  assert.equal(other.balanceCny, null)
})

test('a recovered image batch refreshes when its original task finishes after login', async t => {
  const f = await fixture(t)
  const billing = await f.open()
  const amount = f.costs.get('image-a')
  f.costs.delete('image-a')
  billing.record('image', 'image-a', 'chat-a', { completed: true })
  billing.refreshWallet()
  await billing.idle()
  assert.equal(billing.total('chat-a'), '0.00')

  f.costs.set('image-a', amount)
  billing.record('image', 'image-a', 'chat-a', { recheck: true })
  billing.finishOutsideTurn('chat-a')
  await billing.idle()
  assert.equal(f.calls.length, 2)
  assert.deepEqual(f.calls[1].imageTaskIds, ['image-a'])
  assert.equal(billing.total('chat-a'), '0.07')
})

test('keeps the last amounts offline and retries unrecorded charges at the next completed turn', async t => {
  const f = await fixture(t)
  const billing = await f.open()
  billing.refreshWallet()
  await billing.idle()
  f.offline(true)
  billing.record('text', 'text-a', 'chat-a')
  billing.finishOutsideTurn('chat-a')
  await billing.idle()
  assert.equal(billing.balanceCny, '20.00')
  assert.equal(billing.total('chat-a'), '0.00')
  f.offline(false)

  const resumed = await f.open()
  resumed.beginTurn('chat-b')
  resumed.record('text', 'text-c', 'chat-b')
  resumed.endTurn('chat-b')
  await resumed.idle()
  assert.equal(f.calls.length, 3)
  assert.deepEqual(new Set(f.calls[2].textRequestIds), new Set(['text-a', 'text-c']))
  assert.equal(resumed.total('chat-a'), '0.00000001')
  assert.equal(resumed.total('chat-b'), '0.01')
})

test('nested subagents settle independently, survive restart and never double count', async t => {
  const f = await fixture(t), b = await f.open()
  b.link({ sessionId:'child',parent:'root',name:'analysis' })
  b.link({ sessionId:'leaf',parent:'child' })
  b.link({ sessionId:'root',parent:'leaf' })
  b.link({ sessionId:'parallel',parent:'root' })
  b.beginTurn('root')
  b.record('text','text-a','root')
  b.record('text','text-b','child')
  b.record('image','image-a','leaf')
  b.record('text','text-b','root')
  b.endTurn('root')
  await b.idle()
  assert.equal(b.breakdown('root').pending,true)
  b.record('text','text-c','parallel')
  for (const id of ['leaf','parallel','child']) b.endTurn(id)
  await b.idle()
  assert.equal(b.total('root'),'0.20000301')
  assert.equal(b.total('child'),'0.190003')
  assert.equal(b.breakdown('root').pending,false)
  assert.deepEqual((await f.open()).breakdown('root'), b.breakdown('root'))
  assert.equal((await f.open('another')).total('root'),'0.00')
})
