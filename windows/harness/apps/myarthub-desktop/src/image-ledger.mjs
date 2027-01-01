/** Account-owned daily image reservations survive models, conversations and process restarts. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const writers = new Map()
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const terminalFailures = new Set(['failed', 'cancelled', 'canceled', 'rejected', 'expired'])
const unsentPhases = new Set(['prepared', 'uploaded', 'upload-pending', 'upload-unknown', 'cancelled', 'not-submitted'])

/** Return the quota day in the product's fixed timezone.
 * @param instant Epoch milliseconds, Date, or a parseable timestamp.
 * @returns YYYY-MM-DD in Asia/Shanghai.
 */
export function imageQuotaDay(instant = Date.now()) { return dayFormat.format(new Date(instant)) }

async function serialized(key, action) {
  const previous = writers.get(key) ?? Promise.resolve()
  const writing = previous.then(action, action)
  writers.set(key, writing)
  try { return await writing }
  finally { if (writers.get(key) === writing) writers.delete(key) }
}
function usage(day) {
  const assets = new Set()
  let reserved = 0
  for (const entry of Object.values(day.entries)) {
    if (entry.status === 'reserved' && !entry.assetIds?.length) reserved++
    if (entry.status === 'succeeded' || entry.status === 'reserved') for (const assetId of entry.assetIds ?? []) assets.add(assetId)
  }
  return reserved + assets.size
}
function validDay(day) {
  if (!day || !Number.isSafeInteger(day.allowance) || day.allowance < 100 || !day.entries || typeof day.entries !== 'object' || Array.isArray(day.entries)) return false
  return Object.entries(day.entries).every(([id, entry]) => id && entry && typeof entry.batchId === 'string' && ['reserved', 'succeeded', 'released'].includes(entry.status) &&
    (entry.assetIds === undefined && entry.status !== 'succeeded' || Array.isArray(entry.assetIds) && entry.assetIds.every(assetId => typeof assetId === 'string' && assetId)))
}

/** Serialize whole-batch authorization and atomic ledger replacement for one device/account. */
export class ImageLedger {
  constructor(filename, accountId, { now = Date.now, records = () => [] } = {}) {
    this.filename = resolve(filename); this.accountId = accountId; this.now = now; this.records = records
  }
  async read() {
    let ledger
    try { ledger = JSON.parse(await readFile(this.filename, 'utf8')) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      return { version: 1, accountId: this.accountId, migrationDay: imageQuotaDay(this.now()), days: {} }
    }
    if (!ledger || ledger.version !== 1 || ledger.accountId !== this.accountId || !ledger.days || typeof ledger.days !== 'object' || Array.isArray(ledger.days) ||
      !Object.entries(ledger.days).every(([key, day]) => /^\d{4}-\d{2}-\d{2}$/.test(key) && validDay(day))) throw new Error('图片每日额度账本格式或账号无效，已停止派发')
    return ledger
  }
  async write(ledger) {
    await mkdir(dirname(this.filename), { recursive: true })
    const temporary = this.filename + '.' + randomUUID() + '.new'
    await writeFile(temporary, JSON.stringify(ledger), { flag: 'wx', mode: 0o600 })
    await rename(temporary, this.filename)
  }
  day(ledger, key) { return ledger.days[key] ??= { allowance: 100, entries: {} } }
  reconcile(ledger, { startup = false } = {}) {
    for (const record of this.records()) {
      if (record.accountId !== this.accountId || typeof record.operationId !== 'string' || !record.sessionId || !Number.isFinite(Date.parse(record.createdAt))) continue
      const located = Object.entries(ledger.days).find(([_key, day]) => Object.hasOwn(day.entries, record.operationId))
      const assetIds = Array.isArray(record.assetIds) ? [...new Set(record.assetIds.filter(id => typeof id === 'string' && id))] : []
      const unsent = unsentPhases.has(record.phase)
      const terminal = terminalFailures.has(record.state) || record.state === 'succeeded' && record.assetsVerified === true && !assetIds.length ||
        ['cancelled', 'not-submitted'].includes(record.phase) || startup && unsent
      if (!located && !assetIds.length && (terminal || unsent)) continue
      const key = located?.[0] ?? imageQuotaDay(record.createdAt)
      const day = this.day(ledger, key), previous = day.entries[record.operationId]
      if (assetIds.length) day.entries[record.operationId] = { batchId: previous?.batchId ?? record.batchId ?? record.operationId,
        status: record.state === 'unknown' || record.assetsVerified === false ? 'reserved' : 'succeeded', assetIds: [...new Set([...(previous?.assetIds ?? []), ...assetIds])] }
      else if (terminal && previous?.status !== 'succeeded') day.entries[record.operationId] = { batchId: previous?.batchId ?? record.batchId ?? record.operationId, status: 'released' }
      // A live prepared child keeps its reservation. A released one needs evidence of dispatch to reclaim it.
      else if (!previous || previous.status === 'released' && !terminal && !unsent) day.entries[record.operationId] = { batchId: record.batchId ?? record.operationId, status: 'reserved' }
    }
  }
  /** Initialize from verifiable local receipts; obsolete ephemeral approvals are never imported.
   * @returns Nothing; invalid or unwritable durable data rejects before dispatch.
   */
  async load() {
    await serialized(this.filename, async () => { const ledger = await this.read(); this.reconcile(ledger, { startup: true }); await this.write(ledger) })
  }
  /** Approve and reserve an entire batch before any generation POST.
   * @param batchId Stable native batch identity.
   * @param operationIds Stable child identities in output order.
   * @param options Native confirmation, cancellation and account checks.
   * @returns The fixed day and allowance used by every child in this batch.
   */
  async authorize(batchId, operationIds, { confirm, assertCurrent, signal }) {
    if (typeof batchId !== 'string' || !batchId || !Array.isArray(operationIds) || !operationIds.length || operationIds.length > 10 || new Set(operationIds).size !== operationIds.length || operationIds.some(id => typeof id !== 'string' || !id)) throw new Error('图片额度预留参数无效')
    const authorize = () => serialized(this.filename, async () => {
      assertCurrent(); signal?.throwIfAborted()
      const ledger = await this.read(); this.reconcile(ledger)
      for (;;) {
        assertCurrent(); signal?.throwIfAborted()
        const key = imageQuotaDay(this.now()), day = this.day(ledger, key)
        if (operationIds.some(id => Object.values(ledger.days).some(item => Object.hasOwn(item.entries, id)))) throw new Error('原批次已有额度记录，请查询原任务')
        const used = usage(day)
        if (used + operationIds.length > day.allowance) {
          const decision = await confirm({ day: key, used, allowance: day.allowance, count: operationIds.length, additional: 100 })
          assertCurrent(); signal?.throwIfAborted()
          if (decision.response !== 0) throw Object.assign(new Error('用户不同意继续生图，本批次未派发'), { code: 'IMAGE_APPROVAL_DECLINED' })
          if (imageQuotaDay(this.now()) !== key) continue
          day.allowance = (ledger.migrationDay === key && !day.approved ? Math.max(day.allowance, used) : day.allowance) + 100
          day.approved = true
        }
        for (const id of operationIds) day.entries[id] = { batchId, status: 'reserved' }
        assertCurrent(); signal?.throwIfAborted()
        await this.write(ledger)
        return { day: key, allowance: day.allowance, used: usage(day) }
      }
    })
    return authorize()
  }
  /** Settle an original reservation; unknown results retain their existing count.
   * @param operationId Original child identity.
   * @param outcome Known asset IDs, pending verification, or confirmed unsubmitted/failed/empty output.
   * @returns Nothing; finalization remains available after the execution deadline.
   */
  async settle(operationId, { assetIds, released = false, pending = false } = {}) {
    await serialized(this.filename, async () => {
      const ledger = await this.read()
      const day = Object.values(ledger.days).find(day => Object.hasOwn(day.entries, operationId))
      if (!day) return
      const entry = day.entries[operationId]
      if (Array.isArray(assetIds) && assetIds.length) day.entries[operationId] = { batchId: entry.batchId, status: pending ? 'reserved' : 'succeeded', assetIds: [...new Set([...(entry.assetIds ?? []), ...assetIds])] }
      else if (released && entry.status !== 'succeeded' && !entry.assetIds?.length) day.entries[operationId] = { batchId: entry.batchId, status: 'released' }
      else if (pending && entry.status === 'released') day.entries[operationId] = { batchId: entry.batchId, status: 'reserved' }
      await this.write(ledger)
    })
  }
  /** Read a serialized quota projection for diagnostics and focused acceptance checks.
   * @param key Optional fixed quota day.
   * @returns Allowance and effective successful-plus-reserved usage.
   */
  async snapshot(key = imageQuotaDay(this.now())) {
    return serialized(this.filename, async () => { const ledger = await this.read(); const day = this.day(ledger, key); return { day: key, allowance: day.allowance, used: usage(day), entries: structuredClone(day.entries) } })
  }
}
