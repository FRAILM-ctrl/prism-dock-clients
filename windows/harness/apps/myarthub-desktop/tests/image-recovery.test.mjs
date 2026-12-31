import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as workflow from '../src/image-workflow.mjs'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { imageStores } from './fixtures/image-stores.mjs'

test('background recovery keeps failed queries on their original tasks and continues recovering other tasks', async () => {
  assert.equal(typeof workflow.recoverImageRecords, 'function')
  const records = ['missing', 'offline', 'ready', 'done'].map(operationId => ({
    operationId, accountId: 'account', sessionId: 'conversation', createdAt: '2026-10-18T00:00:00Z',
    phase: 'task-pending', ...(operationId === 'done' ? { state: 'succeeded', assetIds: ['asset-done'] } : {}),
  }))
  const stores = await imageStores(await mkdtemp(join(tmpdir(), 'myarthub-recovery-')))
  for (const record of records) stores.receipts.remember(join(stores.receipts.directory, record.operationId + '.json'), record)
  const tasks = new Map(), queries = [], observed = []
  const results = await workflow.recoverImageRecords(records, {
    ...stores, accountId: 'account', assertCurrent() {},
    publish: task => tasks.set(task.operationId, task),
    request: async (path, options = {}) => {
      assert.equal(options.method ?? 'GET', 'GET')
      queries.push(path)
      if (path.endsWith('/missing')) throw Object.assign(new Error('not found'), { status: 404 })
      if (path.endsWith('/offline')) throw new Error('network unavailable')
      return Response.json({ task: { id: 'original-task', state: 'succeeded' } })
    },
    observe: async (wire, record) => {
      observed.push(wire.task.id)
      tasks.set(record.operationId, { ...tasks.get(record.operationId), state: wire.task.state })
      return wire.task
    },
  })
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected', 'fulfilled'])
  assert.deepEqual(queries, [
    '/api/desktop/tasks/by-operation/missing',
    '/api/desktop/tasks/by-operation/offline',
    '/api/desktop/tasks/by-operation/ready',
  ])
  assert.equal(tasks.get('missing').state, 'unknown')
  assert.equal(tasks.get('offline').state, 'unknown')
  assert.equal(tasks.get('ready').state, 'succeeded')
  assert.deepEqual(observed, ['original-task'])
})
