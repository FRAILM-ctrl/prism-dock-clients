/** Worker-local request metrics. Calendar buckets use the local clock at ingestion. */
import { Buffer } from 'node:buffer'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { catalogModelId } from './inference-route.mjs'

const APPLICATION_ID = 0x50525553
const SCHEMA_VERSION = 1
const PAGE_SIZE = 50
const MAX_PAGE = 1_000_000
const kinds = new Set(['text', 'image', 'video'])
const statuses = new Set(['ok', 'failed', 'incomplete', 'pending', 'cancelled'])
const efforts = new Set([
  'none', 'off', 'on', 'enabled', 'disabled', 'minimal', 'low', 'medium',
  'high', 'xhigh', 'max', 'ultra', 'persistent', 'adaptive', 'auto',
])
const filters = new Set(['from', 'to', 'model', 'status', 'page', 'hourDay'])
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function localDay(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function validDay(value) {
  if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function validModel(value, media) {
  if (typeof value !== 'string' || !value || value.length > 191) return false
  if (/^(?:[a-z]:\/|sk-|sess-|Bearer\b)|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/i.test(value)) return false
  if (catalogModelId.test(value)) return true
  if (!media) return false
  const base = value.split('@', 1)[0]
  return catalogModelId.test(base.replace(/\p{Script=Han}/gu, 'x') + value.slice(base.length))
}

function validateFilter(filter) {
  if (!filter || typeof filter !== 'object'
    || (Object.getPrototypeOf(filter) !== Object.prototype && Object.getPrototypeOf(filter) !== null)
    || Object.keys(filter).some(key => !filters.has(key))) throw new TypeError('Invalid usage filter')
  const { from, to, hourDay, model, status, page } = filter
  for (const day of [from, to, hourDay]) {
    if (day !== undefined && day !== '' && !validDay(day)) throw new TypeError('Invalid usage date')
  }
  if (from && to && from > to) throw new TypeError('Reversed usage dates')
  if (model !== undefined && model !== '' && !validModel(model, true)) throw new TypeError('Invalid usage model')
  if (status !== undefined && status !== '' && !statuses.has(status)) throw new TypeError('Invalid usage status')
  if (page !== undefined && page !== '' && (!Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE)) {
    throw new TypeError('Invalid usage page')
  }
  return {
    from: from || '0000-01-01', to: to || '9999-12-31', hourDay,
    model: model || null, status: status || null, page: page || 1,
  }
}

function metric(value) {
  // Unsigned 32-bit measurements cover the full detail window even in milliseconds.
  if (Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff) return value
  return null
}

function normalize(row) {
  if (!row || typeof row.id !== 'string' || !uuid.test(row.id)
    || !Number.isSafeInteger(row.at) || row.at < 0 || row.at >= Date.UTC(10000, 0, 1)
    || !kinds.has(row.kind) || !validModel(row.model, row.kind !== 'text')
    || !statuses.has(row.status) || (row.update !== undefined && typeof row.update !== 'boolean')) {
    throw new TypeError('Invalid usage request')
  }
  const http = metric(row.http)
  const entry = {
    id: Buffer.from(row.id.replaceAll('-', ''), 'hex'), at: row.at,
    model: row.model, kind: row.kind,
    status: row.status, http: http >= 100 && http <= 599 ? http : null,
    input: metric(row.input), output: metric(row.output), cached: metric(row.cached),
    write: metric(row.write), total: metric(row.total),
    firstMs: metric(row.firstMs), elapsedMs: metric(row.elapsedMs),
  }
  if (row.update === true) return entry
  const date = new Date(row.at)
  return {
    ...entry, day: localDay(date), hour: date.getHours(),
    effort: efforts.has(row.effort) ? row.effort : null,
  }
}

// Only additive measurements cross the archive boundary. SQL SUM preserves a missing metric.
const generating = "kind = 'text' AND status = 'ok' AND elapsedMs > firstMs"
const measures = {
  requests: 'COUNT(*)', successes: "COUNT(*) FILTER (WHERE status = 'ok')", reported: 'COUNT(total)',
  input: 'SUM(input)', output: 'SUM(output)', cached: 'SUM(cached)', write: 'SUM(write)', total: 'SUM(total)',
  hits: 'SUM(cached) FILTER (WHERE input IS NOT NULL)',
  volume: 'SUM(input + cached + COALESCE(write, 0))',
  firstSum: 'SUM(firstMs)', firstCount: 'COUNT(firstMs)',
  speedSum: `SUM(1000.0 * output / (elapsedMs - firstMs)) FILTER (WHERE ${generating})`,
  speedCount: `COUNT(output) FILTER (WHERE ${generating})`,
}
const names = Object.keys(measures)
const aggregate = names.map(key => `${measures[key]} AS ${key}`).join(', ')
const combine = names.map(key => `SUM(${key}) AS ${key}`).join(', ')
const merge = names.map(key => `${key} = COALESCE(${key} + excluded.${key}, ${key}, excluded.${key})`).join(', ')

function ratio(sum, count) {
  if (!count) return null
  return sum / count
}

function stats(row) {
  return {
    requests: row.requests ?? 0, successes: row.successes ?? 0, reported: row.reported ?? 0,
    input: row.input, output: row.output, cached: row.cached, write: row.write, total: row.total,
    hitInput: row.volume, hitRead: row.hits, hitRate: ratio(row.hits, row.volume),
    firstMs: ratio(row.firstSum, row.firstCount), speed: ratio(row.speedSum, row.speedCount),
  }
}

function transaction(db, work, snapshot = false) {
  db.exec(snapshot ? 'BEGIN' : 'BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function initialize(db) {
  db.exec('PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY')
  transaction(db, () => {
    const id = db.prepare('PRAGMA application_id').get().application_id
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (id === APPLICATION_ID && version === SCHEMA_VERSION) return
    if (id || version || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      throw new Error('Unrecognized usage database or schema version')
    }
    db.exec(`
      CREATE TABLE requests (
        id BLOB UNIQUE NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL, hour INTEGER NOT NULL,
        model TEXT NOT NULL, kind TEXT NOT NULL, effort TEXT, status TEXT NOT NULL, http INTEGER,
        input INTEGER, output INTEGER, cached INTEGER, write INTEGER, total INTEGER,
        firstMs INTEGER, elapsedMs INTEGER
      ) STRICT;
      CREATE INDEX requests_day ON requests(day, at);
      CREATE INDEX requests_model ON requests(model, day, at);
      CREATE INDEX requests_status ON requests(status, day, at);
      CREATE TABLE daily (
        day TEXT NOT NULL, model TEXT NOT NULL,
        ${names.map(key => key + (key === 'speedSum' ? ' REAL' : ' INTEGER')).join(', ')},
        PRIMARY KEY (model, day)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE archived_ids (id BLOB PRIMARY KEY) STRICT, WITHOUT ROWID;
      PRAGMA application_id = ${APPLICATION_ID};
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
  })
}

// The two plans have fixed SQL. A model selection can use the leading model index.
function queries(db, singleModel) {
  const modelWhere = singleModel ? 'WHERE model = :model' : ''
  const modelAnd = singleModel ? 'AND model = :model' : ''
  const detailWhere = `WHERE day BETWEEN :from AND :to ${modelAnd}`
  const logFields = 'at, model, kind, effort, status, http, input, output, cached, write, total, firstMs, elapsedMs'
  const newest = `ORDER BY day DESC, at DESC, rowid DESC LIMIT ${PAGE_SIZE} OFFSET :offset`
  return {
    totals: db.prepare(`
      WITH buckets AS MATERIALIZED (
        SELECT day, model, ${names.join(', ')} FROM recent ${modelWhere}
        UNION ALL
        SELECT day, model, ${names.join(', ')} FROM daily ${modelWhere}
      ), selected AS (SELECT * FROM buckets WHERE day BETWEEN :from AND :to)
      SELECT day, NULL AS model, ${combine} FROM buckets GROUP BY day
      UNION ALL SELECT NULL, model, ${combine} FROM selected GROUP BY model
      UNION ALL SELECT NULL, NULL, ${combine} FROM selected
      ORDER BY day, model
    `),
    hours: db.prepare(`
      SELECT hour, ${aggregate} FROM requests WHERE day = :hourDay ${modelAnd}
      GROUP BY hour ORDER BY hour
    `),
    count: db.prepare(`SELECT COALESCE(SUM(requests), 0) AS count FROM recent ${detailWhere}`),
    logs: db.prepare(`SELECT ${logFields} FROM requests ${detailWhere} ${newest}`),
    statusCount: db.prepare(`SELECT COUNT(*) AS count FROM requests ${detailWhere} AND status = :status`),
    statusLogs: db.prepare(`SELECT ${logFields} FROM requests ${detailWhere} AND status = :status ${newest}`),
  }
}

function usageStore(db) {
  const insert = db.prepare(`
    INSERT INTO requests (id, at, day, hour, model, kind, effort, status, http, input, output, cached, write, total, firstMs, elapsedMs)
    SELECT :id, :at, :day, :hour, :model, :kind, :effort, :status, :http, :input, :output, :cached, :write, :total, :firstMs, :elapsedMs
    WHERE NOT EXISTS (SELECT 1 FROM archived_ids WHERE id = :id)
    ON CONFLICT(id) DO NOTHING
  `)
  // Polls may report cache reads and writes separately. Only split an input
  // confirmed by a repeated prompt count or by the total less the output.
  const originalPrompt = 'input + COALESCE(cached, 0) + COALESCE(write, 0)'
  const pollPrompt = ':input + COALESCE(:cached, 0) + COALESCE(:write, 0)'
  const prompt = `COALESCE(${originalPrompt}, ${pollPrompt})`
  const newInput = `${prompt} - COALESCE(cached, :cached, 0) - COALESCE(write, :write, 0)`
  const update = db.prepare(`
    UPDATE requests SET status = :status, http = COALESCE(:http, http), elapsedMs = COALESCE(:elapsedMs, elapsedMs),
      firstMs = COALESCE(firstMs, :firstMs), output = COALESCE(output, :output),
      input = CASE WHEN (${originalPrompt} = ${pollPrompt} OR ${prompt} = COALESCE(total, :total) - COALESCE(output, :output))
        AND ${newInput} >= 0 THEN ${newInput} ELSE COALESCE(input, :input) END,
      cached = COALESCE(cached, :cached), write = COALESCE(write, :write), total = COALESCE(total, :total)
    WHERE id = :id AND at = :at AND model = :model AND kind = :kind AND kind IN ('image', 'video')
    RETURNING day
  `)
  const archive = db.prepare(`
    INSERT INTO daily (day, model, ${names.join(', ')})
    SELECT day, model, ${aggregate} FROM requests WHERE day < ? GROUP BY day, model
    ON CONFLICT(model, day) DO UPDATE SET ${merge}
  `)
  const remember = db.prepare('INSERT INTO archived_ids SELECT id FROM requests WHERE day < ?')
  const expire = db.prepare('DELETE FROM requests WHERE day < ?')
  // Keep the last 30 days' buckets on the worker. A call or video poll should
  // refresh only its model/day, not scan a busy account's entire detail window.
  db.exec(`CREATE TEMP TABLE recent AS SELECT * FROM daily WHERE 0;
    CREATE UNIQUE INDEX temp.recent_bucket ON recent(model, day)`)
  const refresh = db.prepare(`INSERT INTO recent SELECT day, model, ${aggregate} FROM requests GROUP BY model, day`)
  const refreshBucket = db.prepare(`INSERT OR REPLACE INTO recent
    SELECT day, model, ${aggregate} FROM requests WHERE model = ? AND day = ? GROUP BY model, day`)
  const models = db.prepare('SELECT model FROM daily UNION SELECT model FROM recent ORDER BY model')
  const all = queries(db, false)
  const one = queries(db, true)
  let today
  let cutoff
  let rebuild = true
  const changed = new Map()
  const version = db.prepare('PRAGMA main.data_version')
  let observedVersion

  function archiveBefore(day) {
    archive.run(day)
    // A late replay can only match the UUID. No archived UUID points to a day or model.
    remember.run(day)
    expire.run(day)
  }

  function rollover() {
    const now = new Date()
    const day = localDay(now)
    if (today === day) return
    const start = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29, 12))
    transaction(db, () => archiveBefore(start))
    rebuild = true
    changed.clear()
    today = day
    cutoff = start
  }

  function record(row) {
    const entry = normalize(row)
    rollover()
    if (row.update !== true && (entry.day.length !== 10 || entry.day > today)) {
      throw new TypeError('Future usage date')
    }
    if (row.update === true || entry.day >= cutoff) {
      // Preserve the original local day even if a task is queried after a time zone change.
      let day
      if (row.update === true) day = update.get(entry)?.day
      else if (insert.run(entry).changes) day = entry.day
      if (!day) return false
      if (!rebuild) {
        changed.set(day + ':' + entry.model, [entry.model, day])
        // Bound the queue while the panel is closed for a long time.
        if (changed.size > 128) rebuild = true
      }
      return true
    }
    return transaction(db, () => {
      if (!insert.run(entry).changes) return false
      archiveBefore(cutoff)
      return true
    })
  }

  function read(filter = {}) {
    const validated = validateFilter(filter)
    rollover()
    // An old Host may finish a queued write while its replacement is already
    // reading. The main DB's data_version changes on other connections' commits,
    // not our own. Keep logs, day totals and the model list on one snapshot.
    const { result, stamp } = transaction(db, () => {
      const { data_version: stamp } = version.get()
      if (rebuild || stamp !== observedVersion) {
        db.exec('DELETE FROM recent')
        refresh.run()
      } else {
        for (const bucket of changed.values()) refreshBucket.run(...bucket)
      }
      return { result: select(validated), stamp }
    }, true)
    // Clear invalidations only after the temporary summary changes commit.
    observedVersion = stamp
    rebuild = false
    changed.clear()
    return result
  }

  function select({ from, to, model, status, page: requested, hourDay }) {
    const plan = model ? one : all
    const match = model ? { model } : {}
    const range = { ...match, from, to }
    const days = []
    const byModel = []
    let summary
    for (const row of plan.totals.iterate(range)) {
      if (row.day !== null) days.push({ day: row.day, ...stats(row) })
      else if (row.model !== null) byModel.push({ model: row.model, ...stats(row) })
      else summary = stats(row)
    }
    const hours = []
    if (hourDay && hourDay >= cutoff) {
      for (const row of plan.hours.iterate({ ...match, hourDay })) hours.push({ hour: row.hour, ...stats(row) })
    }
    const details = status ? { ...range, status } : range
    const countQuery = status ? plan.statusCount : plan.count
    const logsQuery = status ? plan.statusLogs : plan.logs
    const { count } = countQuery.get(details)
    const page = Math.max(1, Math.min(requested, Math.ceil(count / PAGE_SIZE)))
    const logs = logsQuery.all({ ...details, offset: (page - 1) * PAGE_SIZE }).map(row => ({ ...row }))
    return { today, cutoff, models: models.all().map(row => row.model), days, hours, summary, byModel, count, page, logs }
  }

  rollover()
  return { record, read, close() { if (db.isOpen) db.close() } }
}

/**
 * Open the dedicated usage store on its owning worker. A media update fills missing token counts
 * and refreshes the status, HTTP code and elapsed time of its matching request.
 * A newly reported cache breakdown can split the same input total into disjoint counts.
 * Empty filter strings omit a constraint. Status affects only the 50-row detail pages.
 * Sum hitRead and hitInput over the selected days before dividing, with null for a zero denominator.
 * @param {string} filename Absolute account-scoped SQLite path selected by the main process, or ':memory:'.
 * @returns Synchronous record(row) indicating a match or insert, read(filter = {}) and close().
 */
export function openUsageDb(filename) {
  if (typeof filename !== 'string' || filename.includes('\0') || (filename !== ':memory:' && !isAbsolute(filename))) {
    throw new TypeError('Invalid usage database filename')
  }
  const db = new DatabaseSync(filename, { timeout: 2500 })
  try {
    initialize(db)
    return usageStore(db)
  } catch (error) {
    db.close()
    throw error
  }
}
