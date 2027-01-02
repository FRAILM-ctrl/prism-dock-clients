/** In-memory action data, a per-window IPC double and the actual sandbox player. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { mediaSource, petPage } from '../src/pet-preview.mjs'

function bridge() {
  let handle
  const view = {
    mainFrame: {}, isDestroyed: () => false, getURL: () => pathToFileURL(petPage()).href,
    ipc: { handle(name, fn) { assert.equal(name, 'pet:media'); handle = fn } },
  }
  const bind = mediaSource(view)
  const show = read => bind({ actions: new Map([
    ['waving', { kind: 'frames', ms: 125, read }],
    ['idle', { kind: 'frames', ms: 125, read: async () => [0] }],
  ]) })
  const request = (version, key = 'waving', senderFrame = view.mainFrame) => handle({ senderFrame }, version, key)
  return { view, show, request }
}

test('concurrent reads share one action, not permissions, other poses or completed results', async () => {
  const { show, request } = bridge()
  const gate = Promise.withResolvers()
  let reads = 0
  const { version } = show(async () => ++reads === 1 ? gate.promise : [reads])
  const calls = Array.from({ length: 10 }, () => request(version))
  assert.equal(reads, 1)
  assert.equal(await request(version, 'waving', {}), null)
  assert.equal(await request(version - 1), null)
  assert.equal(await request(version, 'missing'), null)
  assert.deepEqual(await request(version, 'idle'), [0])
  gate.reject(new Error('unreadable'))
  assert.deepEqual(await Promise.all(calls), Array(10).fill(null))
  assert.deepEqual(await request(version), [2])
  assert.deepEqual(await request(version), [3])
})

test('a late reply cannot cross a pack change or evict the new read for the same pose', async () => {
  const { show, request } = bridge()
  const old = Promise.withResolvers(), next = Promise.withResolvers()
  const first = show(() => old.promise)
  const before = request(first.version)
  let reads = 0
  const second = show(() => { reads++; return next.promise })
  const after = request(second.version)
  old.resolve([1])
  assert.equal(await before, null)
  const again = request(second.version)
  next.resolve([2])
  assert.deepEqual(await Promise.all([after, again]), [[2], [2]])
  assert.equal(reads, 1)
})

test('pending media stays with the original live frame, page and window', async () => {
  for (const invalidate of [
    view => { view.mainFrame = {} },
    view => { view.getURL = () => 'about:blank' },
    view => { view.isDestroyed = () => true },
  ]) {
    const a = bridge(), b = bridge(), gate = Promise.withResolvers()
    const old = a.request(a.show(() => gate.promise).version)
    invalidate(a.view)
    assert.deepEqual(await b.request(b.show(async () => [2]).version), [2])
    gate.resolve([1])
    assert.equal(await old, null)
  }
})

test('five fast taps share one IPC payload; only the latest character draws', async () => {
  const { show, request } = bridge()
  const body = Object.assign(new EventEmitter(), {
    addEventListener: EventEmitter.prototype.on, dataset: {}, setPointerCapture() {}, removeAttribute() {}, toggleAttribute() {},
  })
  const drawn = [], calls = [], closed = []
  const canvas = { width: 1, height: 1, getContext: () => ({ clearRect() {}, drawImage: frame => drawn.push(frame.id) }) }
  const ipc = new EventEmitter()
  const wave = () => ipc.emit('pet:state', {}, { reaction: 'waving' })
  ipc.send = (_, gesture) => { if (gesture === 'end') queueMicrotask(wave) }
  ipc.invoke = (name, version, key) => {
    assert.equal(name, 'pet:media')
    calls.push([version, key])
    return request(version, key)
  }
  runInNewContext(readFileSync(new URL('../src/pet-preload.cjs', import.meta.url), 'utf8'), {
    require: name => name === 'electron' ? { ipcRenderer: ipc } : () => () => false,
    document: { body, querySelector: () => canvas }, window: { addEventListener: (_, fn) => fn() },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout() {}, clearTimeout() {}, performance, Blob,
    createImageBitmap: async blob => {
      const id = await blob.text()
      return { id, width: 1, height: 1, close: () => closed.push(id) }
    },
  })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const old = Promise.withResolvers(), next = Promise.withResolvers()
  wave()
  ipc.emit('pet:grid', {}, show(() => old.promise))
  ipc.emit('pet:grid', {}, show(() => next.promise))
  old.resolve(['old'])
  await flush()
  for (let i = 0; i < 5; i++) {
    body.emit('pointerdown', { pointerId: i, button: 0 })
    body.emit('pointerup', { pointerId: i })
    await flush()
  }
  assert.deepEqual(calls, [[1, 'waving'], [2, 'waving']])
  next.resolve(['new'])
  await flush()
  assert.deepEqual(drawn, ['new'])
  assert.deepEqual(closed, ['new'])
})
