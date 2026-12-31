import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StartupMonitor, StartupLog, sizeWorkspace } from '../src/startup.mjs'
test('workspace receives positive bounds before any navigation, including zero-sized transition windows', () => {
  let rectangle
  const view = { setBounds: value => { rectangle = value } }
  sizeWorkspace({ getContentSize: () => [1266, 789] }, view)
  assert.deepEqual(rectangle, { x: 0, y: 0, width: 1266, height: 789 })
  sizeWorkspace({ getContentSize: () => [0, 0] }, view)
  assert.equal(rectangle.width, 1); assert.equal(rectangle.height, 1)
})
test('startup times out visibly, can become ready late, and cancels prior timers during account replacement', async () => {
  const monitor = new StartupMonitor(() => {}, () => {}, 20)
  monitor.begin('host')
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(monitor.snapshot().stage, 'error'); assert.match(monitor.snapshot().error, /超时/)
  monitor.advance('ready'); assert.equal(monitor.snapshot().error, '')
  const before = monitor.begin('page'); monitor.reset()
  assert.notEqual(monitor.generation, before)
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(monitor.snapshot().stage, 'idle')
  monitor.begin('host'); monitor.advance('ready')
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(monitor.snapshot().stage, 'ready'); monitor.reset()
})
test('startup diagnostics discard credentials, URLs, account identifiers and raw error text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'myarthub-startup-log-'))
  const log = new StartupLog(join(directory, 'startup.jsonl'))
  await log.record({ event: 'stage', stage: 'host', elapsedMs: 15, credential: 'private-secret', url: 'https://private.test/?token=secret', account: 'private-id', code: 'invalid secret code', message: 'private-message' })
  const bytes = await readFile(log.filename, 'utf8')
  assert.doesNotMatch(bytes, /private|secret|https|token|message|invalid/)
  const row = JSON.parse(bytes); assert.equal(row.stage, 'host'); assert.equal(row.elapsedMs, 15)
})
