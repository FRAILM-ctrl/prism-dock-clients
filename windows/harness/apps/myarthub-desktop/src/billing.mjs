import { readFile, rename, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { isBillingSession } from './billing-session.mjs'

const maxLookupIds = 100
const isReceiptId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,191}$/.test(value)
const isBalance = value => typeof value === 'string' && value.length <= 32 && /^-?(0|[1-9]\d*)(\.\d{1,8})?$/.test(value)
const receiptKey = (kind, id) => kind + ':' + id

function chargeUnits(value) {
  if (!isBalance(value) || value.startsWith('-')) return null
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(8, '0'))
}

function formatUnits(value) {
  const raw = value.toString().padStart(9, '0')
  const fraction = raw.slice(-8).replace(/0+$/, '').padEnd(2, '0')
  return raw.slice(0, -8) + '.' + fraction
}

/** Account-local gateway receipts, updated only on login and natural completion. */
export class ConversationBilling {
  constructor(filename, accountId, lookup, publish) {
    this.filename = filename
    this.accountId = accountId
    this.lookup = lookup
    this.publish = publish
    this.balanceCny = null
    this.revision = 0
    this.records = new Map()
    this.totals = new Map()
    this.links = new Map()
    this.retryCount = 0
    this.ready = new Set()
    this.bySession = new Map()
    this.turns = new Set()
    this.writing = Promise.resolve()
    this.writeRevision = 0
    this.savedRevision = 0
    this.refreshRequested = false
    this.refreshing = undefined
  }

  async load() {
    let saved
    try { saved = JSON.parse(await readFile(this.filename, 'utf8')) } catch { return }
    if (saved?.accountId !== this.accountId || !Array.isArray(saved.records)) return
    if (isBalance(saved.balanceCny)) this.balanceCny = saved.balanceCny
    for (const link of Array.isArray(saved.links) ? saved.links : []) this.link(link, false)
    for (const item of saved.records) {
      const record = this.add(item?.kind, item?.id, item?.sessionId)
      if (!record) continue
      if (!this.settle(record, item.chargedCny)) this.ready.add(receiptKey(record.kind, record.id))
    }
  }

  add(kind, id, sessionId) {
    if (!['text', 'image'].includes(kind) || !isReceiptId(id) || !isBillingSession(sessionId)) return
    const key = receiptKey(kind, id)
    if (this.records.has(key)) return
    const record = { kind, id, sessionId, chargedCny: null }
    this.records.set(key, record)
    return record
  }

  settle(record, chargedCny) {
    const amount = chargeUnits(chargedCny)
    if (amount === null || record.chargedCny !== null) return false
    record.chargedCny = chargedCny
    this.totals.set(record.sessionId, (this.totals.get(record.sessionId) ?? 0n) + amount)
    return true
  }

  link({ sessionId, parent, name } = {}, notify = true) {
    if (!isBillingSession(sessionId) || !isBillingSession(parent)) return
    const old = this.links.get(sessionId)
    const title = typeof name === 'string' ? name.trim().slice(0, 80) : old?.name
    if (old && (old.parent !== parent || old.name === title)) return
    for (let id = parent; id; id = this.links.get(id)?.parent) if (id === sessionId) return
    this.links.set(sessionId, { sessionId, parent, name: title })
    if (notify) { this.revision++; this.persist(); this.publish() }
  }

  breakdown(sessionId) {
    const children = new Map(), pending = new Set()
    for (const { sessionId: id, parent } of this.links.values()) {
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(id)
    }
    for (const r of this.records.values()) if (r.chargedCny === null) pending.add(r.sessionId)
    const rows = [], stack = [[sessionId, 0]]
    let sum = 0n
    while (stack.length) {
      const [id, depth] = stack.pop()
      const units = this.totals.get(id) ?? 0n
      sum += units
      rows.push({ name: this.links.get(id)?.name || id, amount: formatUnits(units), pending: pending.has(id), depth })
      for (const child of children.get(id) ?? []) stack.push([child, depth + 1])
    }
    return { amount: formatUnits(sum), rows, pending: rows.some(row => row.pending) }
  }

  total(sessionId) { return this.breakdown(sessionId).amount }

  persist() {
    this.writeRevision++
    this.writing = this.writing.then(async () => {
      const revision = this.writeRevision
      if (revision === this.savedRevision) return
      try {
        const value = { accountId: this.accountId, balanceCny: this.balanceCny, links: [...this.links.values()], records: [...this.records.values()] }
        await writeFile(this.filename + '.new', JSON.stringify(value), { mode: 0o600 })
        await rename(this.filename + '.new', this.filename)
        this.savedRevision = revision
      } catch {
        // Do not advance savedRevision; the next update retries the full snapshot.
        console.warn('Unable to save local conversation receipts')
      }
    })
  }

  record(kind, id, sessionId, { completed = false, recheck = false } = {}) {
    const key = receiptKey(kind, id)
    const existing = this.records.get(key)
    if (existing && (!recheck || existing.chargedCny !== null || existing.sessionId !== sessionId)) return
    if (!existing && !this.add(kind, id, sessionId)) return
    if (completed) this.ready.add(key)
    else {
      let staged = this.bySession.get(sessionId)
      if (!staged) this.bySession.set(sessionId, staged = new Set())
      staged.add(key)
    }
    if (!existing) { this.retryCount = 0; this.revision++; this.persist(); this.publish() }
  }

  beginTurn(sessionId) { if (isBillingSession(sessionId)) this.turns.add(sessionId) }
  endTurn(sessionId) { this.turns.delete(sessionId); this.finishOutsideTurn(sessionId) }

  finishOutsideTurn(sessionId) {
    if (this.turns.has(sessionId)) return
    const staged = this.bySession.get(sessionId)
    if (!staged) return
    this.bySession.delete(sessionId)
    const unresolved = [...staged].filter(key => this.records.get(key).chargedCny === null)
    if (!unresolved.length) return
    // Give the completed turn priority over older unresolved receipts.
    this.ready = new Set([...unresolved, ...this.ready])
    this.refreshWallet()
  }

  refreshWallet() {
    clearTimeout(this.retry)
    this.suspended = false
    this.refreshRequested = true
    this.refreshing ??= this.refresh()
  }

  async refresh() {
    try {
      while (this.refreshRequested) {
        // Combine adjacent completion events across conversations into one request.
        await delay(75)
        if (!this.refreshRequested) break
        this.refreshRequested = false
        const pages = Math.max(1, Math.ceil(this.ready.size / maxLookupIds))
        for (let i = 0; i < pages && !this.suspended; i++) {
          try { await this.readSummary() } catch { break }
          if (!this.ready.size) break
        }
        if (this.ready.size && !this.suspended && this.retryCount < 5 && !this.refreshRequested) {
          this.retry = setTimeout(() => this.refreshWallet(), 2000 * 2 ** this.retryCount++)
          this.retry.unref?.()
        }
      }
    } finally { this.refreshing = undefined }
  }

  async readSummary() {
    const textRequestIds = [], imageTaskIds = [], requested = new Map()
    for (const key of this.ready) {
      const record = this.records.get(key)
      requested.set(key, record)
      const ids = record.kind === 'image' ? imageTaskIds : textRequestIds
      ids.push(record.id)
      if (requested.size === maxLookupIds) break
    }
    const result = await this.lookup({ textRequestIds, imageTaskIds })
    for (const key of requested.keys()) {
      this.ready.delete(key)
      this.ready.add(key)
    }
    let changed = false
    if (isBalance(result?.balanceCny) && result.balanceCny !== this.balanceCny) {
      this.balanceCny = result.balanceCny
      changed = true
    }
    for (const item of Array.isArray(result?.receipts) ? result.receipts : []) {
      const key = receiptKey(item?.kind, item?.id)
      const record = requested.get(key)
      if (record && this.settle(record, item.chargedCny)) {
        this.ready.delete(key)
        this.revision++
        changed = true
      }
    }
    if (!changed) return
    this.persist()
    this.publish()
  }

  async idle() { await this.refreshing; await this.writing }

  async suspend() {
    this.suspended = true
    clearTimeout(this.retry)
    this.refreshRequested = false
    this.turns.clear()
    for (const staged of this.bySession.values()) {
      for (const key of staged) if (this.records.get(key).chargedCny === null) this.ready.add(key)
    }
    this.bySession.clear()
    await this.idle()
  }
}
