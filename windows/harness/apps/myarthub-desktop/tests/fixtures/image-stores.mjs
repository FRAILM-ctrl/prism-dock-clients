import { join } from 'node:path'
import { ImageReceipts } from '../../src/image-receipts.mjs'
import { ImageBatches } from '../../src/image-batches.mjs'
import { ImageLedger } from '../../src/image-ledger.mjs'

/** Account-owned image stores for isolated, synthetic acceptance fixtures. */
export async function imageStores(directory, accountId = 'account', options = {}) {
  const receipts = new ImageReceipts(join(directory, 'operations'), accountId)
  const batches = new ImageBatches(join(directory, 'batches'), accountId)
  await receipts.load(); await batches.load()
  const ledger = new ImageLedger(join(directory, 'quota.json'), accountId, { ...options, records: () => [...receipts.records.values()].map(entry => entry.record) })
  await ledger.load()
  return { receipts, batches, ledger }
}
