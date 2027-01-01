import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtempDisposable, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createClientActivity } from '../src/client-activity.mjs'
import { createDevice, deviceId } from '../src/client-gateway.mjs'
import { installStats } from '../src/install-stats.mjs'
import { OwnedJobs } from '../src/owned-jobs.mjs'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { windowsPoints } from '../src/windows-points.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'

const now = Date.parse('2027-01-01T15:59:00.000Z')
const origin = sites[2]
const version = '0.3.6'
const valid = { day: '2027-01-01', claimed: true, awarded: 200, balance: 247.125, expiring: 47.125, expires_at: 1801363200 }
const account = () => {
  const key = createDevice()
  return siteIdentity(origin, deviceId(key), 17, now + 86400000, key)
}
const personal = () => siteIdentity(origin, 'sk-local-test-only')
const temp = async t => {
  const handle = await mkdtempDisposable(join(tmpdir(), 'prism-activity-'))
  t.after(() => handle.remove())
  return handle.path
}

test('claims via signed dedicated POST; concurrent views share one attempt; refresh only reads', async () => {
  const user = account()
  const controller = new AbortController()
  const calls = []
  const views = []
  const points = windowsPoints({ account: user, now: () => now, notify() { views.push(points.snapshot()) },
    async transport(url, options) {
      calls.push({ url, ...options })
      return Response.json({ ...valid, awarded: calls.length === 1 ? 200 : 0, extra: 'not-for-renderer' })
    } })
  await Promise.all([points.refresh(controller.signal), points.refresh(controller.signal)])
  assert.deepEqual(views, [{ status: 'loading' },
    { status: 'ready', day: valid.day, claimed: true, awarded: 200, balance: 247.125, expiring: 47.125, expiresAt: 1801363200 }])
  assert.equal(points.due(), now + 61500)
  await points.refresh(controller.signal)
  assert.equal(points.snapshot().awarded, 0)
  assert.equal(calls.length, 2)
  const ids = new Set()
  for (const [i, call] of calls.entries()) {
    assert.equal(call.url, origin + '/client-gateway/windows/v1/desktop/' + (i ? 'points' : 'checkin'))
    assert.equal(call.method, i ? 'GET' : 'POST')
    assert.equal(call.body, i ? undefined : '{}')
    assert.equal(call.redirect, 'error')
    assert.equal(call.headers.authorization, 'DPoP ' + user.credential)
    assert.equal(call.headers['cache-control'], 'no-store')
    const proof = inspectProof(call.headers.dpop)
    assert.equal(proof.id, user.credential)
    assert.equal(proof.htm, call.method)
    assert.equal(proof.htu, call.url)
    ids.add(proof.jti)
  }
  assert.equal(ids.size, 2)
})

test('personal or pre-device login cannot check in, even when an account name is present', () => {
  for (const user of [personal(), { ...personal(), userId: 17 }, { ...account(), userId: 0 }]) {
    assert.equal(windowsPoints({ account: user }), undefined)
  }
})

test('old routes, failed or malformed responses never look like points or trigger an automatic retry', async () => {
  const malformed = [
    { day: '2027-02-30' }, { day: 20270101 }, { claimed: false }, { claimed: 'yes' },
    { awarded: 400 }, { balance: -1 }, { balance: null }, { balance: 1.0009 }, { balance: '200' },
    { expiring: 248 }, { expiring: 0 }, { expires_at: 1801363200000 }, { expires_at: null },
  ].map(bad => () => Response.json({ ...valid, ...bad }))
  for (const result of [() => new Response('<html />'), () => Response.json(valid, { status: 401 }),
    () => Response.json(valid, { status: 404 }), () => Response.json(valid, { status: 503 }),
    () => Response.json({ ...valid, extra: 'x'.repeat(5000) }), () => { throw new Error('offline') }, ...malformed]) {
    let requests = 0
    const points = windowsPoints({ account: account(), notify() {}, now: () => now, transport() { requests++; return result() } })
    await points.refresh(new AbortController().signal)
    assert.equal(requests, 1)
    assert.deepEqual(points.snapshot(), { status: 'unavailable', retryClaim: true })
    assert.ok(points.due() > now)
  }
})

test('do not reuse a stale award when the read fails; only retry GET after a confirmed claim', async () => {
  const seen = []
  const points = windowsPoints({ account: account(), notify() {}, now: () => now, transport(_url, options) {
    seen.push(options.method)
    if (seen.length === 3) return Response.json({ ...valid, awarded: 0, expiring: 0, expires_at: null })
    return Response.json(valid)
  } })
  const { signal } = new AbortController()
  await points.refresh(signal)
  await points.refresh(signal)
  assert.deepEqual(points.snapshot(), { status: 'unavailable', retryClaim: false })
  await points.refresh(signal)
  assert.deepEqual(seen, ['POST', 'GET', 'GET'])
  assert.equal(points.snapshot().expiresAt, null)
})

test('an abandoned response cannot credit the next user or publish after shutdown', async () => {
  const response = Promise.withResolvers()
  let notifications = 0
  const controller = new AbortController()
  const points = windowsPoints({ account: account(), transport: () => response.promise, notify() { notifications++ } })
  const task = points.refresh(controller.signal)
  await Promise.resolve()
  controller.abort()
  response.resolve(Response.json(valid))
  await task
  assert.equal(notifications, 1)
  assert.equal(points.snapshot().status, 'idle')
})

test('opt-in creates one random digest; four-hour cap survives upgrades, logout and switching sites', async t => {
  const directory = await temp(t)
  let time = now
  const requests = []
  const options = { origin, directory, version, now: () => time, transport: async (url, init) => {
    requests.push({ url, ...init })
    return new Response(null, { status: 204 })
  } }
  const stats = await installStats(options)
  const { signal } = new AbortController()
  assert.equal(stats.enabled(), false)
  await stats.report(signal)
  assert.deepEqual(await readdir(directory), [])
  assert.equal(requests.length, 0)
  await stats.setEnabled(true)
  await Promise.all([stats.report(signal), stats.report(signal)])
  assert.equal(requests.length, 1)
  await stats.setEnabled(false)
  const next = await installStats({ ...options, version: '0.3.7', origin: sites[1] })
  assert.equal(next.enabled(), false)
  await next.setEnabled(true)
  time += 4 * 3_600_000 - 1
  await next.report(signal)
  assert.equal(requests.length, 1)
  time += 1
  assert.equal(await next.report(signal), true)
  assert.equal(requests.length, 2)
  const digest = JSON.parse(requests[0].body).installation
  assert.match(digest, /^[\da-f]{64}$/)
  for (const [i, request] of requests.entries()) {
    assert.equal(request.url, (i ? sites[1] : origin) + '/client-gateway/windows/stats/active')
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    assert.equal(request.useSessionCookies, false)
    assert.equal(request.credentials, 'omit')
    assert.deepEqual(request.headers, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    assert.deepEqual(JSON.parse(request.body), { installation: digest, version: i ? '0.3.7' : version, platform: 'windows' })
  }
  const file = join(directory, 'anonymous-install-v1.json')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { enabled: true, installation: digest, attempted: time })
  const other = await installStats({ ...options, directory: await temp(t) })
  await other.setEnabled(true)
  await other.report(signal)
  assert.notEqual(JSON.parse(requests[2].body).installation, digest)
})

test('corrupt preferences, invalid versions and unknown sites send no statistics', async t => {
  const directory = await temp(t)
  const calls = []
  const options = { origin, directory, version, transport: async url => { calls.push(url) } }
  const { signal } = new AbortController()
  for (const input of ['{', '{}', '{"enabled":true}', '{"installation":"bad","enabled":true}', 'a'.repeat(2000)]) {
    await writeFile(join(directory, 'anonymous-install-v1.json'), input)
    const stats = await installStats(options)
    assert.equal(stats.enabled(), false)
    await stats.report(signal)
  }
  for (const extra of [{ version: 'invalid' }, { origin: 'https://invalid.test' }]) {
    const stats = await installStats({ ...options, ...extra })
    await stats.setEnabled(true)
    await stats.report(signal)
  }
  assert.deepEqual(calls, [])
})

test('opting out cancels a pending anonymous request and stays off after restarting', async t => {
  const directory = await temp(t)
  const start = Promise.withResolvers()
  const options = { origin, directory, version, transport: (_url, { signal }) => {
    start.resolve(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  } }
  const stats = await installStats(options)
  await stats.setEnabled(true)
  const work = stats.report(new AbortController().signal)
  const signal = await start.promise
  await stats.setEnabled(false)
  await work
  assert.ok(signal.aborted)
  assert.equal(stats.due(), Infinity)
  assert.equal((await installStats(options)).enabled(), false)
})

function windowFixture() {
  const target = new EventEmitter()
  target.visible = true
  target.isVisible = () => target.visible
  target.isDestroyed = () => false
  target.isMinimized = () => false
  return target
}

test('only a visible workspace claims; no double dispatch on focus, reload or same-day switch', async t => {
  const target = windowFixture()
  target.visible = false
  const user = account()
  const calls = []
  let time = now
  const jobs = new OwnedJobs()
  const lifetime = new AbortController()
  const activity = await createClientActivity({ account: user, directory: await temp(t), version, jobs,
    signal: lifetime.signal, now: () => time, publish() {},
    transport: async (url, options) => { calls.push(url); return Response.json(valid) },
  })
  activity.attach(target)
  await jobs.idle()
  assert.equal(calls.length, 0)
  target.visible = true
  target.emit('show')
  target.emit('focus')
  await jobs.idle()
  activity.attach(target)
  const next = windowFixture()
  activity.attach(next)
  await jobs.idle()
  assert.deepEqual(target.eventNames(), [])
  assert.equal(calls.length, 1)
  assert.equal(activity.snapshot().points.awarded, 200)
  next.visible = false
  next.emit('minimize')
  time += 62_000
  next.emit('focus')
  assert.equal(calls.length, 1)
  next.visible = true
  next.emit('restore')
  await jobs.idle()
  assert.deepEqual(calls, Array(2).fill(origin + '/client-gateway/windows/v1/desktop/checkin'))
  lifetime.abort()
  assert.deepEqual(next.eventNames(), [])
  assert.throws(() => activity.refreshPoints())
})

test('manual key sign-in: no points, cancelled consent stays off and opt-in never adds credentials', async t => {
  const target = windowFixture()
  const jobs = new OwnedJobs()
  let approve = false
  const calls = []
  const lifetime = new AbortController()
  const directory = await temp(t)
  const activity = await createClientActivity({ account: personal(), directory, version, jobs, signal: lifetime.signal,
    publish() {}, confirm: () => approve, transport: async (url, options) => {
      calls.push([url, options.headers])
      return new Response(null, { status: 204 })
    } })
  activity.attach(target)
  assert.throws(() => activity.refreshPoints())
  assert.equal(activity.snapshot().points, undefined)
  await assert.rejects(activity.setStatistics('true'))
  await activity.setStatistics(true)
  assert.deepEqual(await readdir(directory), [])
  assert.equal(calls.length, 0)
  approve = true
  await activity.setStatistics(true)
  await jobs.idle()
  assert.deepEqual(calls, [[origin + '/client-gateway/windows/stats/active',
    { 'content-type': 'application/json', 'cache-control': 'no-store' }]])
  assert.equal(activity.snapshot().statisticsEnabled, true)
  assert.deepEqual(Object.keys(activity.snapshot()).sort(), ['points', 'statisticsEnabled'])
  target.emit('closed')
  assert.deepEqual(target.eventNames(), [])
  lifetime.abort()
})

test('a failed opt-out stops traffic immediately and can be saved again', async t => {
  const directory = join(await temp(t), 'preferences')
  await mkdir(directory)
  let calls = 0
  const options = { directory, version, origin, now: () => now, transport: async () => { calls++ } }
  const stats = await installStats(options)
  await stats.setEnabled(true)
  const displaced = directory + '-unavailable'
  await rename(directory, displaced)
  await assert.rejects(stats.setEnabled(false), { code: 'ENOENT' })
  assert.equal(stats.enabled(), true, 'saved preference must still be actionable')
  assert.equal(stats.due(), Infinity)
  await stats.report(new AbortController().signal)
  assert.equal(calls, 0)
  await rename(displaced, directory)
  await stats.setEnabled(false)
  assert.equal((await installStats(options)).enabled(), false)
})

test('visible workspace checks in at the next Beijing day without focus events; logout cancels the timer', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const lifetime = new AbortController()
  t.after(() => lifetime.abort())
  const jobs = new OwnedJobs()
  const calls = []
  const activity = await createClientActivity({
    account: account(), directory: await temp(t), version, jobs, signal: lifetime.signal, publish() {},
    transport: async (url, options) => {
      calls.push([url, options.method])
      return Response.json({ ...valid, day: calls.length === 1 ? valid.day : '2027-01-02' })
    },
  })
  activity.attach(windowFixture())
  await jobs.idle()
  t.mock.timers.tick(61_499)
  assert.equal(calls.length, 1)
  t.mock.timers.tick(1)
  await jobs.idle()
  const claim = [origin + '/client-gateway/windows/v1/desktop/checkin', 'POST']
  assert.deepEqual(calls, [claim, claim])
  assert.equal(activity.snapshot().points.day, '2027-01-02')
  lifetime.abort()
  t.mock.timers.tick(86_400_000)
  await jobs.idle()
  assert.equal(calls.length, 2)
})
