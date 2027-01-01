/** One private SQLite connection, off the desktop main thread, for one signed-in account. */
import { parentPort, workerData } from 'node:worker_threads'
import { openUsageDb } from './usage-db.mjs'

const db = openUsageDb(workerData.filename)
parentPort.on('message', ({ id, action, value }) => {
  if (action === 'close') {
    try { db.close() } finally { parentPort.close() }
    return
  }
  try {
    if (action === 'record') {
      db.record(value)
      parentPort.postMessage({ id, ok: true })
    } else if (action === 'read') {
      parentPort.postMessage({ id, ok: true, data: db.read(value) })
    }
  } catch {
    // Neither local paths nor the database engine's diagnostic text belong in the renderer.
    parentPort.postMessage({ id, ok: false })
  }
})
