/** Account-scoped history. Login, inference and shutdown never depend on a successful database open. */
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'

const unavailable = () => new Error('本机用量记录暂不可用')
function query(input) {
  if (input == null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) throw unavailable()
  const filter = {}
  for (const field of ['from', 'to', 'hourDay', 'model', 'status']) {
    if (input[field] == null || input[field] === '') continue
    if (typeof input[field] !== 'string' || input[field].length > 191) throw unavailable()
    filter[field] = input[field]
  }
  if (input.page != null) {
    if (!Number.isSafeInteger(input.page) || input.page < 1) throw unavailable()
    filter.page = input.page
  }
  return filter
}

/**
 * A single ordered message queue gives a read-after-write guarantee without
 * waiting for disk in a response stream. The worker starts only on first use.
 * @param {string} directory Existing account directory, never a renderer-supplied path.
 * @param {Function} changed Publish a revision after a committed write.
 * @returns {{record: Function, read: Function, close: Function}} One Host generation's statistics.
 */
export function createUsageHistory(directory, changed) {
  const pending = new Map()
  let current, stopped = false, failedWrite = false, sequence = 0, closing
  let reads = 0, writes = 0, lastChange = 0
  function start() {
    const filename = join(directory, 'usage-v1.sqlite')
    const worker = new Worker(new URL('./usage-worker.mjs', import.meta.url), {
      workerData: { filename }, execArgv: [], env: process.env.TZ ? { TZ: process.env.TZ } : {},
    })
    const exited = new Promise(resolve => worker.once('exit', () => {
      if (current?.worker === worker) {
        current = undefined
        for (const job of pending.values()) job.reject(unavailable())
        pending.clear()
      }
      resolve()
    }))
    worker.on('error', () => { /* exit rejects all outstanding operations */ })
    worker.on('message', ({ id, ok, data }) => {
      const job = pending.get(id)
      if (!job) return
      pending.delete(id)
      if (ok) job.resolve(data)
      else job.reject(unavailable())
    })
    current = { worker, exited }
    return current
  }
  function send(action, value) {
    if (stopped) throw unavailable()
    const { worker } = current ?? start()
    const id = ++sequence
    const job = Promise.withResolvers()
    worker.postMessage({ id, action, value })
    pending.set(id, job)
    return job.promise
  }
  return {
    async record(row) {
      if (stopped) return
      if (writes >= 2048) {
        failedWrite = true
        return
      }
      writes++
      try { await send('record', row) }
      catch { failedWrite = true }
      finally { writes-- }
      // A queue of completed tool rounds should not schedule a fresh dashboard
      // query per row. Publish the tail unconditionally, including on failure.
      const now = performance.now()
      if (!stopped && (!writes || now - lastChange >= 250)) {
        lastChange = now
        try { changed?.() } catch (_closed) { /* A closing window is not a database failure. */ }
      }
    },
    async read(input) {
      if (stopped || reads >= 32) throw unavailable()
      reads++
      try {
        const data = await send('read', query(input))
        if (stopped) throw unavailable()
        return { ...data, failedWrite }
      } finally { reads-- }
    },
    close() {
      stopped = true
      if (!current) return Promise.resolve()
      if (!closing) {
        const { worker, exited } = current
        worker.postMessage({ action: 'close' })
        closing = exited
      }
      return closing
    },
  }
}
