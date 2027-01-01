import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { openUsageDb } from '../src/usage-db.mjs'
import { mediaUsage } from '../src/usage-meter.mjs'

const today = '2024-03-29'
const cutoff = '2024-02-29'
const model = 'gpt-6.3-astra@sale'
const other = 'gpt-6.3-astra@cn-low'
const empty = {
  requests: 0, successes: 0, reported: 0,
  input: null, output: null, cached: null, write: null, total: null,
  hitInput: null, hitRead: null, hitRate: null, firstMs: null, speed: null,
}

function time(day, hour = 12, minute = 0) {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year, month - 1, date, hour, minute).getTime()
}

function open(t, day = today) {
  t.mock.timers.enable({ apis: ['Date'], now: time(day, 23, 59) })
  const db = openUsageDb(':memory:')
  t.after(() => db.close())
  return db
}

function request(fields = {}) {
  return { id: randomUUID(), at: time(today), model, kind: 'text', status: 'ok', ...fields }
}

// Exercise reopening and SQLite failures without creating a file or exposing a test API in the worker.
function memoryImage(t, image) {
  let connection
  const exec = DatabaseSync.prototype.exec
  const hook = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    connection = this
    if (image) this.deserialize(image)
    return exec.call(this, sql)
  }, { times: 1 })
  try {
    const db = openUsageDb(':memory:')
    t.after(() => db.close())
    return { db, connection }
  } finally {
    hook.mock.restore()
  }
}

test('empty usage has no fabricated measurements and an inclusive local calendar cutoff', t => {
  const db = open(t)
  assert.deepEqual(db.read(), {
    today, cutoff, models: [], days: [], hours: [], summary: empty, byModel: [],
    count: 0, page: 1, logs: [],
  })
  assert.deepEqual(db.read({ from: '', to: '', model: '', status: '', hourDay: '', page: '' }), db.read())
  assert.throws(() => openUsageDb('relative.sqlite'))
})

test('local midnight, leap day, and the last minute before the cutoff belong to separate days', t => {
  const db = open(t)
  const before = '2024-02-28'
  for (const at of [time(before, 23, 59), time(cutoff, 0), time(cutoff, 23, 59), time(today, 0)]) {
    db.record(request({ at, total: 5 }))
  }
  const view = db.read({ hourDay: cutoff })
  assert.deepEqual(view.days.map(d => [d.day, d.requests]), [[before, 1], [cutoff, 2], [today, 1]])
  assert.deepEqual(view.hours.map(h => [h.hour, h.total]), [[0, 5], [23, 5]])
  assert.equal(view.count, 3)
  assert.equal(view.summary.total, 20)
  assert.deepEqual(db.read({ hourDay: before }).hours, [])
  assert.equal(db.read({ to: before }).summary.requests, 1)
  assert.equal(db.read({ to: before }).count, 0)

  t.mock.timers.setTime(time('2024-03-30', 0))
  const next = db.read({ hourDay: cutoff })
  assert.equal(next.cutoff, '2024-03-01')
  assert.deepEqual(next.hours, [])
  assert.equal(next.count, 1)
  assert.deepEqual(next.days, view.days)
  assert.deepEqual(next.summary, view.summary)
  assert.deepEqual(db.read().summary, view.summary)
})

test('calendar subtraction also crosses the year and the autumn clock change', t => {
  const db = open(t, '2024-11-04')
  assert.equal(db.read().cutoff, '2024-10-06')
  t.mock.timers.setTime(time('2025-01-01', 0))
  assert.equal(db.read().cutoff, '2024-12-03')
})

test('reopening archives overdue requests once and retains no payload or log fields with archived UUIDs', t => {
  t.mock.timers.enable({ apis: ['Date'], now: time(today) })
  const first = memoryImage(t)
  const item = request({ at: time(cutoff), total: 19, content: 'ignored-synthetic-message', effort: 'persistent' })
  first.db.record(item)
  assert.equal(first.db.read().logs[0].effort, 'persistent')
  const image = first.connection.serialize()
  assert.equal(image.includes('ignored-synthetic-message'), false)
  first.db.close()
  t.mock.timers.setTime(time('2024-03-30', 0))
  const next = memoryImage(t, image)
  assert.equal(next.connection.prepare('SELECT COUNT(*) AS n FROM requests').get().n, 0)
  assert.deepEqual(Object.keys(next.connection.prepare('SELECT * FROM archived_ids').get()), ['id'])
  const reopened = memoryImage(t, next.connection.serialize())
  reopened.db.record(item)
  assert.equal(reopened.db.read().summary.total, 19)
  assert.equal(reopened.db.read().count, 0)
  assert.deepEqual(reopened.db.read(), next.db.read())
})

test('live refresh only revisits the affected model and day, including media polls and duplicates', t => {
  t.mock.timers.enable({ apis: ['Date'], now: time(today) })
  const { db, connection } = memoryImage(t)
  const untouched = request({ total: 100 })
  const media = request({ kind: 'video', status: 'pending', model: other })
  db.record(untouched)
  db.record(request({ at: time(cutoff), model: other, total: 20 }))
  db.record(media)
  assert.equal(db.read().summary.total, 120)
  connection.exec(`CREATE TEMP TABLE refreshed (model TEXT, day TEXT);
    CREATE TEMP TRIGGER on_rebuild AFTER INSERT ON recent
    BEGIN INSERT INTO refreshed VALUES (NEW.model, NEW.day); END`)
  const refreshed = () => connection.prepare('SELECT model, day FROM refreshed').all().map(row => [row.model, row.day])
  assert.equal(db.record(untouched), false)
  assert.equal(db.record({ ...media, update: true, status: 'ok', total: 5 }), true)
  for (const total of [10, 15]) db.record(request({ model: other, total }))
  const updated = db.read({ model: other })
  assert.equal(updated.summary.total, 50)
  assert.equal(updated.summary.successes, 4)
  assert.equal(db.read().summary.total, 150)
  assert.deepEqual(refreshed(), [[other, today]])
  db.record(request({ model, at: time(cutoff), total: 3 }))
  assert.equal(db.read({ to: cutoff }).summary.total, 23)
  assert.deepEqual(refreshed(), [[other, today], [model, cutoff]])
  const reopened = memoryImage(t, connection.serialize())
  assert.deepEqual(reopened.db.read(), db.read())
})

test('a failed live summary refresh retries without dropping or doubling committed requests', t => {
  t.mock.timers.enable({ apis: ['Date'], now: time(today) })
  const { db, connection } = memoryImage(t)
  db.record(request({ total: 12 }))
  db.read()
  db.record(request({ total: 13 }))
  db.record(request({ total: 14, model: other }))
  connection.exec(`CREATE TEMP TRIGGER interrupt_summary BEFORE INSERT ON recent
    WHEN NEW.model = '${other}' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
  assert.throws(() => db.read(), /interrupted/)
  connection.exec('DROP TRIGGER interrupt_summary')
  assert.equal(db.read().summary.total, 39)
  assert.equal(db.read().summary.requests, 3)
})

test('a failed archive rolls back the aggregate, deduplication and deletion together', t => {
  t.mock.timers.enable({ apis: ['Date'], now: time(today) })
  const { db, connection } = memoryImage(t)
  db.record(request({ at: time(cutoff), total: 14 }))
  const before = db.read()
  connection.exec(`CREATE TEMP TRIGGER interrupt_expiry BEFORE DELETE ON requests
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`)
  t.mock.timers.setTime(time('2024-03-30', 0))
  assert.throws(() => db.read(), /interrupted/)
  assert.equal(connection.isTransaction, false)
  assert.equal(connection.prepare('SELECT COUNT(*) AS n FROM requests').get().n, 1)
  assert.equal(connection.prepare('SELECT COUNT(*) AS n FROM daily').get().n, 0)
  assert.equal(connection.prepare('SELECT COUNT(*) AS n FROM archived_ids').get().n, 0)
  connection.exec('DROP TRIGGER interrupt_expiry')
  assert.deepEqual(db.read().summary, before.summary)
  assert.equal(db.read().count, 0)
})

test('a foreign schema or an unsupported version is refused before creating usage tables', t => {
  const fixture = new DatabaseSync(':memory:')
  t.after(() => fixture.close())
  fixture.exec('CREATE TABLE unrelated (value INTEGER)')
  assert.throws(() => memoryImage(t, fixture.serialize()), /Unrecognized usage database/)
  const { connection } = memoryImage(t)
  connection.exec('PRAGMA user_version = 99')
  assert.throws(() => memoryImage(t, connection.serialize()), /Unrecognized usage database/)
})

test('daily archives merge late writes and weight cache hits and averages by their eligible samples', t => {
  const db = open(t)
  const old = '2024-02-28'
  const first = request({ at: time(old), input: 10, cached: 80, write: 10, output: 10, total: 110, firstMs: 100, elapsedMs: 1100 })
  db.record(first)
  db.record(first)
  db.record(request({ at: time(old), input: 50, cached: 0, output: 40, firstMs: 200, elapsedMs: 2200 }))
  db.record(request({ at: time(old), status: 'failed', cached: 9, output: 10, firstMs: 300, elapsedMs: 400 }))
  db.record(request({ input: 40, cached: 10, output: 60, total: 110, firstMs: 600, elapsedMs: 1600 }))
  db.record(request({ input: 1000, output: 4, elapsedMs: 400 }))
  db.record(request({ model: other, at: time(old), total: 7 }))
  const view = db.read({ model })
  assert.deepEqual(view.summary, {
    requests: 5, successes: 4, reported: 2, input: 1100, cached: 99, write: 10, output: 124, total: 220,
    hitInput: 200, hitRead: 90, hitRate: 90 / 200, firstMs: 300, speed: 30,
  })
  assert.deepEqual(view.byModel, [{ model, ...view.summary }])
  assert.deepEqual(view.models, [other, model])
  assert.equal(view.count, 2)
  assert.equal(view.days[0].speed, 15)
  assert.equal(view.days[0].hitRate, 80 / 150)
  assert.deepEqual(view.days.map(d => [d.hitInput, d.hitRead]), [[150, 80], [50, 10]])
  const read = view.days.reduce((sum, d) => sum + d.hitRead, 0)
  const volume = view.days.reduce((sum, d) => sum + d.hitInput, 0)
  assert.equal(read / volume, view.summary.hitRate)
  assert.equal(view.days[0].firstMs, 200)
  assert.deepEqual(db.read({ model, to: old }).summary, {
    ...empty, requests: 3, successes: 2, reported: 1, input: 60, cached: 89, write: 10, output: 60,
    total: 110, hitInput: 150, hitRead: 80, hitRate: 80 / 150, firstMs: 200, speed: 15,
  })
  assert.equal(db.read().summary.total, 227)
  assert.equal(db.read({ model: other }).byModel[0].total, 7)
})

test('status limits only detail pagination, date limits totals, model limits all graphs', t => {
  const db = open(t)
  const yesterday = '2024-03-28'
  db.record(request({ at: time(yesterday, 1), total: 5, status: 'incomplete' }))
  db.record(request({ at: time(yesterday, 1), total: 8, status: 'cancelled' }))
  db.record(request({ at: time(yesterday, 3), total: 20, model: other }))
  db.record(request({ total: 3 }))
  db.record(request({ total: 4, status: 'failed' }))
  assert.deepEqual(db.read({ model: '', status: '' }), db.read())
  const view = db.read({ from: today, model, status: 'failed', hourDay: yesterday })
  assert.deepEqual(view.models, [other, model])
  assert.deepEqual(view.days.map(d => d.total), [13, 7])
  assert.deepEqual(view.hours, [{ hour: 1, ...empty, requests: 2, reported: 2, total: 13 }])
  assert.deepEqual(view.summary, { ...empty, requests: 2, successes: 1, reported: 2, total: 7 })
  assert.deepEqual(view.byModel, [{ model, ...view.summary }])
  assert.equal(view.count, 1)
  assert.deepEqual(view.logs.map(l => l.total), [4])
  assert.equal(db.read({ to: yesterday }).summary.total, 33)
  assert.equal(db.read({ from: yesterday, to: yesterday, status: 'cancelled' }).count, 1)
  assert.deepEqual(db.read({ model: 'another-model' }).summary, empty)
  assert.deepEqual(db.read({ model: 'another-model' }).models, [other, model])
})

test('media status updates require an existing matching raw request and keep the original token fields', t => {
  const db = open(t)
  const post = request({ kind: 'video', status: 'pending', http: 202, at: time(cutoff),
    input: 8, output: 6, cached: 2, write: 3, total: 19, elapsedMs: 35 })
  const get = { ...post, update: true, status: 'ok', http: 200, elapsedMs: 1300,
    input: 0, output: 90, cached: null, write: 0, total: 90 }
  db.record(get)
  assert.equal(db.read().summary.requests, 0)
  db.record(post)
  db.record({ ...post, status: 'failed' })
  for (const change of [{ model: other }, { at: post.at + 1 }, { kind: 'image' }, { id: randomUUID() }]) {
    db.record({ ...get, ...change })
  }
  assert.equal(db.read({ status: 'pending' }).count, 1)
  db.record(get)
  db.record(get)
  const view = db.read()
  assert.deepEqual(view.logs, [{
    at: post.at, model, kind: 'video', effort: null, status: 'ok', http: 200, elapsedMs: 1300,
    input: 8, output: 6, cached: 2, write: 3, total: 19, firstMs: null,
  }])
  assert.equal(view.summary.requests, 1)
  assert.equal(view.summary.successes, 1)
  t.mock.timers.setTime(time('2024-03-30', 0))
  db.record({ ...get, status: 'failed' })
  db.record(post)
  db.record({ ...post, at: time(today) })
  assert.deepEqual(db.read().summary, view.summary)
  assert.equal(db.read().count, 0)
})

test('later media responses fill missing counters once, including zero, and leave existing counters intact', t => {
  const db = open(t)
  const post = request({ kind: 'image', status: 'pending', input: 40, write: 0, http: 202 })
  db.record(post)
  assert.equal(db.read().summary.hitInput, null)
  const poll = { ...post, update: true, status: 'pending', input: null, output: 0, cached: 10, write: 5, total: null }
  db.record(poll)
  assert.deepEqual(db.read().summary, {
    ...empty, requests: 1, input: 40, output: 0, cached: 10, write: 0,
    hitInput: 50, hitRead: 10, hitRate: 0.2,
  })
  db.record({ ...poll, status: 'ok', http: 200, input: 500, cached: null, output: 9, total: 50 })
  db.record({ ...poll, status: 'ok', http: null, input: null, cached: null, output: null, total: null })
  const view = db.read({ model: '', status: '', hourDay: today })
  assert.deepEqual(view.summary, {
    ...empty, requests: 1, successes: 1, reported: 1, input: 40, output: 0, cached: 10, write: 0,
    total: 50, hitInput: 50, hitRead: 10, hitRate: 0.2,
  })
  assert.equal(view.logs[0].http, 200)
  assert.equal(view.logs[0].total, 50)
  assert.deepEqual(view.hours, [{ hour: 12, ...view.summary }])
  t.mock.timers.setTime(time('2024-04-28'))
  assert.deepEqual(db.read().days, [{ day: today, ...view.summary }])
})

test('a later cache breakdown splits the same media input once across midnight and archival', t => {
  const db = open(t)
  const post = request({ kind: 'video', status: 'pending', at: time(today, 23, 59), ...mediaUsage({ input_tokens: 100 }) })
  db.record(post)
  assert.equal(db.read().summary.hitRate, null)
  t.mock.timers.setTime(time('2024-03-30', 0))
  const poll = { ...post, update: true, status: 'ok',
    ...mediaUsage({ input_tokens: 100, input_tokens_details: { cached_tokens: 80 }, output_tokens: 5 }) }
  db.record(poll)
  db.record(poll)
  const view = db.read({ hourDay: today })
  const expected = { ...empty, requests: 1, successes: 1, reported: 1, input: 20, cached: 80, output: 5,
    total: 105, hitRead: 80, hitInput: 100, hitRate: 0.8 }
  assert.deepEqual(view.summary, expected)
  assert.deepEqual(view.hours, [{ hour: 23, ...expected }])
  assert.equal(db.read({ from: '2024-03-30' }).summary.requests, 0)
  t.mock.timers.setTime(time('2024-04-28'))
  assert.equal(db.record(poll), false)
  assert.deepEqual(db.read().days, [{ day: today, ...expected }])
})

test('separate cache reads and writes reconcile against the same confirmed media prompt in either order', t => {
  const db = open(t)
  const prompt = { input_tokens: 100 }
  const read = { input_tokens_details: { cached_tokens: 70 } }
  const write = { input_tokens_details: { cache_write_tokens: 10 } }
  const done = { output_tokens: 5, total_tokens: 105 }
  for (const frames of [
    [prompt, { ...prompt, ...read }, { ...prompt, ...write, ...done }],
    [prompt, { ...read, ...done }],
    [read, { ...prompt, ...done }],
  ]) {
    const row = request({ kind: 'video' })
    frames.forEach((frame, i) => db.record({ ...row, ...mediaUsage(frame),
      update: i > 0, status: i === frames.length - 1 ? 'ok' : 'pending' }))
  }
  assert.deepEqual(db.read().summary, { ...empty, requests: 3, successes: 3, reported: 3,
    input: 80, cached: 210, write: 10, output: 15, total: 315, hitInput: 300, hitRead: 210, hitRate: 0.7 })
})

test('blank measurements, genuine zeros and ineligible speeds stay distinct', t => {
  const db = open(t)
  db.record(request())
  assert.deepEqual(db.read().summary, { ...empty, requests: 1, successes: 1 })
  db.record(request({ input: 0, cached: 0, write: 0, total: 0, output: 5, firstMs: 0, elapsedMs: 0 }))
  db.record(request({ firstMs: 10, elapsedMs: 5, output: 100 }))
  db.record(request({ firstMs: 20, elapsedMs: 21 }))
  assert.deepEqual(db.read().summary, {
    ...empty, requests: 4, successes: 4, reported: 1, input: 0, cached: 0, write: 0, total: 0, output: 105,
    hitInput: 0, hitRead: 0, firstMs: 10,
  })
  db.record(request({ firstMs: 0, elapsedMs: 10, output: 0, input: 2, cached: 0 }))
  assert.equal(db.read().summary.speed, 0)
  assert.equal(db.read().summary.hitRate, 0)
})

test('hourly buckets count eligible speed samples and keep the selected day independent of the range', t => {
  const db = open(t)
  const at = time(today, 0, 5)
  const text = request({ at, firstMs: 10, elapsedMs: 1010, output: 20, cached: 20, input: 10, write: 10 })
  db.record(text)
  db.record({ ...text, update: true, status: 'failed' })
  db.record(request({ at, firstMs: 20, elapsedMs: 2020, output: 10, cached: 0, input: 60 }))
  db.record(request({ at, firstMs: 30, elapsedMs: 50, output: 100, status: 'cancelled' }))
  const view = db.read({ hourDay: today, to: cutoff, status: 'pending' })
  assert.deepEqual(view.summary, empty)
  assert.deepEqual(view.hours, [{
    hour: 0, ...empty, requests: 3, successes: 2, input: 70, cached: 20, write: 10,
    output: 130, hitInput: 100, hitRead: 20, hitRate: 0.2, firstMs: 20, speed: 12.5,
  }])
})

test('logs retain only metric fields, full catalog IDs and recognized efforts', t => {
  const db = open(t)
  const names = ['[官逆]gemini-3.1-pro@gemini-count', '视频-2@fast', 'openai/gpt-5.5@max']
  for (const name of names) {
    db.record(request({ model: name, kind: name === names[1] ? 'video' : 'text', effort: 'xhigh' }))
    assert.equal(db.read({ model: name }).logs[0].model, name)
  }
  db.record(request({ input: '3', cached: true, write: -1, total: NaN, output: 0.5, firstMs: Infinity,
    elapsedMs: Number.MAX_SAFE_INTEGER + 1, http: 900, effort: 'not an effort', provider: 'ignored',
    content: 'ignored', cost: 15, path: 'ignored', headers: {}, token: 'ignored' }))
  assert.deepEqual(db.read({ model }).logs, [{
    at: time(today), model, kind: 'text', effort: null, status: 'ok', http: null,
    input: null, output: null, cached: null, write: null, total: null, firstMs: null, elapsedMs: null,
  }])
  assert.equal(db.read({ model: names[0] }).logs[0].effort, 'xhigh')
})

test('malformed request identities and invalid or excessive filters are rejected', t => {
  const db = open(t)
  for (const fields of [
    { id: 'external-id' }, { at: '1' }, { at: -1 }, { at: NaN }, { at: 8.64e15 },
    { at: time('2024-03-30', 0) },
    { kind: 'other' }, { status: 'done' }, { update: 'true' }, { model: 'C:/Users/test' },
    { model: 'https://example.invalid' }, { model: 'sk-test-only' }, { model: 'hello world' },
    { model: 'a'.repeat(192) }, { model: 'name@UPPER' },
  ]) assert.throws(() => db.record(request(fields)), TypeError)
  for (const filter of [
    null, [], new Date(), 'ok', { page: 0 }, { page: 2.6 }, { page: '2' }, { page: Infinity },
    { page: Number.MAX_SAFE_INTEGER }, { from: '2023-02-29' }, { to: '2024-2-01' },
    { hourDay: '2024-04-31' }, { from: today, to: cutoff }, { status: 'all' }, { model: 5 },
    { model: "a' OR 1=1" }, { model: 'a'.repeat(192) }, { mode: 'invalid' },
  ]) assert.throws(() => db.read(filter), TypeError)
  assert.equal(db.read().summary.requests, 0)
})

test('50 newest logs per page, deterministic ties and clamped pages after status filtering', t => {
  const db = open(t)
  for (let i = 0; i < 103; i++) {
    db.record(request({ at: time(today) + Math.floor(i / 3), total: i, status: i % 2 ? 'failed' : 'ok' }))
  }
  const first = db.read()
  const second = db.read({ page: 2 })
  const last = db.read({ page: 100 })
  assert.deepEqual([first.count, first.logs.length, second.logs.length, last.logs.length, last.page], [103, 50, 50, 3, 3])
  assert.deepEqual([...first.logs, ...second.logs, ...last.logs].map(l => l.total), Array.from({ length: 103 }, (_, i) => 102 - i))
  const filtered = db.read({ page: 3, status: 'ok' })
  assert.equal(filtered.count, 52)
  assert.equal(filtered.page, 2)
  assert.deepEqual(filtered.logs.map(l => l.total), [2, 0])
  assert.deepEqual(filtered.summary, first.summary)
  assert.equal(db.read({ page: 3, status: 'pending' }).page, 1)
})
