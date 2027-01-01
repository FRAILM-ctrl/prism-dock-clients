import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installPetAnchor } from '../src/pet-anchor.mjs'

const on = { enabled: true, mode: 'composer' }
const anchor = { x: 60.5, y: 320, width: 600, height: 110, viewWidth: 900, viewHeight: 640 }

function card(left = anchor.x) {
  return {
    rect: { left, top: 320, width: 600, height: 110, right: left + 600, extra: 'omit' },
    getBoundingClientRect() { return this.rect },
    checkVisibility() { return !this.hidden },
    closest(selector) {
      if (selector.includes('dockkit')) return this.active ? this : null
      return this.inert ? this : null
    },
    contains(node) { return node === this },
    get textContent() { throw new Error('content read') },
    get value() { throw new Error('input read') },
  }
}

function fixture(t, send) {
  const doc = new EventTarget(), win = new EventTarget()
  const listeners = new Set(), timers = new Map(), calls = [], observers = {}
  let pet, id = 0
  function observer(name) {
    return class {
      static supportedEntryTypes = ['layout-shift']
      targets = new Set()
      constructor(notify) { this.notify = notify; observers[name] = this }
      observe(target, options) { this.targets.add(target); this.options = options }
      disconnect() { this.targets.clear() }
    }
  }
  Object.assign(doc, {
    documentElement: {}, cards: [], layers: [], hasFocus: () => !doc.blurred,
    querySelectorAll(selector) {
      if (selector === '[data-composer-card]') return doc.cards
      assert.match(selector, /aria-modal/)
      assert.match(selector, /data-shortcut-modal/)
      return doc.layers
    },
    elementFromPoint: (x, y) => doc.hit?.(x, y) ?? doc.cards.find(node => !node.hidden && !node.inert),
  })
  Object.assign(win, {
    document: doc, innerWidth: 900, innerHeight: 640, devicePixelRatio: 2, AbortController,
    ResizeObserver: observer('sizes'), MutationObserver: observer('changes'), PerformanceObserver: observer('shifts'),
    setTimeout(fn, ms) { assert.ok(ms > 0 && ms <= 100); timers.set(++id, fn); return id },
    clearTimeout(id) { timers.delete(id) },
  })
  const api = { desktopPet(...args) { calls.push(args); return send?.() } }
  const dispose = installPetAnchor(win, api, listeners, () => pet)
  t.after(dispose)
  const update = value => { pet = value; for (const sync of listeners) sync() }
  const change = () => observers.changes.notify([{ target: doc.documentElement }])
  const flush = () => {
    const pending = [...timers.values()]
    timers.clear()
    for (const run of pending) run()
  }
  return { win, doc, listeners, observers, update, change, flush, timers, calls, dispose }
}

test('only explicit composer mode observes; leaving it or disposing clears the native anchor', t => {
  const f = fixture(t)
  assert.equal(installPetAnchor({}, {}, new Set(), () => on), undefined)
  for (const pet of [undefined, { ...on, enabled: false }, { ...on, mode: 'desktop' }]) f.update(pet)
  assert.deepEqual(f.observers, {})
  assert.deepEqual(f.calls, [])
  f.doc.cards = [card()]
  f.update(on)
  const { sizes, changes, shifts } = f.observers
  f.update({ ...on })
  assert.equal(sizes, f.observers.sizes)
  f.flush()
  assert.deepEqual(f.calls, [['anchor', anchor]])
  f.change()
  f.update({ ...on, mode: 'desktop' })
  assert.equal(f.timers.size, 0)
  for (const observer of [sizes, changes, shifts]) assert.equal(observer.targets.size, 0)
  f.doc.dispatchEvent(new Event('scroll'))
  sizes.notify()
  assert.equal(f.timers.size, 0)
  f.update(on)
  f.flush()
  f.dispose()
  assert.equal(f.listeners.size, 0)
  assert.deepEqual(f.calls, [['anchor', anchor], ['anchor', null], ['anchor', anchor], ['anchor', null]])
})

test('mount, hero replacement and removal follow the current card without reading text', t => {
  const f = fixture(t)
  f.update(on)
  f.flush()
  assert.deepEqual(f.calls, [['anchor', null]])
  const { changes, sizes } = f.observers
  assert.ok(!changes.options.characterData)
  changes.notify([{ target: { closest: selector => selector.includes('data-composer-input') } }])
  assert.equal(f.timers.size, 0)
  const first = card(), second = card(12)
  for (const cards of [[first], [second], []]) {
    f.doc.cards = cards
    f.change()
    f.flush()
    assert.deepEqual([...sizes.targets], cards)
  }
  assert.deepEqual(f.calls.map(call => call[1]), [null, anchor, { ...anchor, x: 12 }, null])
})

test('scroll, resize and position-only reflow coalesce and send only changed viewport CSS pixels', t => {
  const f = fixture(t)
  const node = card()
  f.doc.cards = [node]
  f.update(on)
  f.flush()
  for (let i = 0; i < 20; i++) {
    f.doc.dispatchEvent(new Event('scroll'))
    f.win.dispatchEvent(new Event('resize'))
    f.observers.sizes.notify()
  }
  assert.equal(f.timers.size, 1)
  f.flush()
  assert.equal(f.calls.length, 1)
  node.rect.top = 240
  f.observers.shifts.notify()
  f.flush()
  assert.deepEqual(f.calls.at(-1), ['anchor', { ...anchor, y: 240 }])
  f.win.innerWidth = 1000
  node.rect.height = 150
  f.win.dispatchEvent(new Event('resize'))
  f.flush()
  assert.deepEqual(f.calls.at(-1), ['anchor', { ...anchor, y: 240, height: 150, viewWidth: 1000 }])
})

test('settings, covered edges, hidden or clipped cards, and window focus loss hide until safe', t => {
  const f = fixture(t)
  const node = card()
  f.doc.cards = [node]
  f.update(on)
  f.flush()
  for (const toggle of [
    flag => { f.doc.layers = flag ? [card()] : [] },
    flag => { f.doc.hit = (x, y) => flag && y < 330 && x < 200 ? {} : node },
    flag => { node.hidden = flag },
    flag => { node.inert = flag },
    flag => { node.rect.top = flag ? -1 : 320 },
    flag => { node.rect.width = flag ? 0 : 600 },
    flag => { node.rect.height = flag ? NaN : 110 },
  ]) {
    toggle(true)
    f.change()
    f.flush()
    assert.deepEqual(f.calls.at(-1), ['anchor', null])
    toggle(false)
    f.change()
    f.flush()
    assert.deepEqual(f.calls.at(-1), ['anchor', anchor])
  }
  f.doc.blurred = true
  f.win.dispatchEvent(new Event('blur'))
  assert.deepEqual(f.calls.at(-1), ['anchor', null])
  f.change()
  assert.equal(f.timers.size, 0)
  f.doc.blurred = false
  f.win.dispatchEvent(new Event('focus'))
  f.flush()
  assert.deepEqual(f.calls.at(-1), ['anchor', anchor])
  f.doc.hidden = true
  f.doc.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(f.calls.at(-1), ['anchor', null])
  f.doc.hidden = false
  f.doc.dispatchEvent(new Event('visibilitychange'))
  f.flush()
  assert.deepEqual(f.calls.at(-1), ['anchor', anchor])
})

test('multiple panes prefer the focused composer, then the active pane; ambiguous targets stay hidden', t => {
  const f = fixture(t)
  const first = card(), second = card(35)
  f.doc.cards = [first, second]
  f.update(on)
  f.flush()
  second.active = true
  f.doc.hit = () => second
  f.change()
  f.flush()
  f.doc.activeElement = first
  f.doc.hit = () => first
  f.doc.dispatchEvent(new Event('focusin'))
  f.flush()
  assert.deepEqual(f.calls.map(call => call[1]), [null, { ...anchor, x: 35 }, anchor])
})

test('a rejected native update is retried only on the next layout change', async t => {
  const f = fixture(t, () => Promise.reject(new Error('closed')))
  f.doc.cards = [card()]
  f.update(on)
  f.flush()
  await Promise.resolve()
  assert.equal(f.timers.size, 0)
  f.change()
  f.flush()
  assert.deepEqual(f.calls, [['anchor', anchor], ['anchor', anchor]])
})
