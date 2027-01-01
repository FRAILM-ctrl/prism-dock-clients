import test from 'node:test'
import assert from 'node:assert/strict'
import { petMotion } from '../src/pet-motion.mjs'

function fixture(random = () => 0) {
  let time = 0, serial = 0, pending, reads = 0
  const work = { x: -1200, y: -900, width: 800, height: 600 }
  const box = { x: -900, y: -660, width: 120, height: 100 }
  const moves = [], poses = []
  const motion = petMotion({
    bounds: () => { reads++; return box },
    area: () => work,
    pose: name => poses.push(name),
    move(point) {
      assert.deepEqual(Object.keys(point).sort(), ['x', 'y'])
      assert.ok(Number.isInteger(point.x) && Number.isInteger(point.y))
      assert.ok(point.x >= work.x && point.x + box.width <= work.x + work.width)
      assert.ok(point.y >= work.y && point.y + box.height <= work.y + work.height)
      Object.assign(box, point)
      moves.push(point)
    },
    now: () => time,
    random,
    setTimer(run, ms) {
      assert.equal(pending, undefined, 'only one timer may be pending')
      assert.ok(ms > 0)
      pending = { id: serial++, at: time + ms, run }
      return pending.id
    },
    clearTimer(id) {
      assert.equal(id, pending.id)
      pending = undefined
    },
  })
  function tick(ms) {
    const until = time + ms
    while (pending && pending.at <= until) {
      const { run, at } = pending
      time = at
      pending = undefined
      run()
    }
    time = until
  }
  return { motion, work, box, moves, poses, tick, reads: () => reads, delay: () => pending && pending.at - time }
}

test('one randomized idle timer, a short walk with one pose, then no polling', () => {
  const { motion, tick, delay, box, poses, moves, reads } = fixture(() => 0.5)
  motion.start()
  const wait = delay()
  assert.ok(wait > 8000)
  tick(3000)
  motion.start()
  tick(wait - 3001)
  assert.equal(reads(), 0)
  tick(3000)
  assert.ok(box.x > -900 && box.x <= -700)
  assert.equal(box.y, -660)
  assert.deepEqual(poses, ['running-right', undefined])
  assert.ok(moves.length > 1 && moves.length < 90)
  const calls = reads()
  tick(8000)
  assert.equal(reads(), calls)
  motion.stop()
  motion.stop()
  assert.equal(delay(), undefined)
  assert.deepEqual(poses, ['running-right', undefined])
})

test('a grab pauses a walk; slow, tiny and stale drops restart the quiet period', () => {
  const { motion, tick, box, moves, poses, delay } = fixture()
  motion.start()
  tick(8300)
  motion.grab({ x: -700, y: -520 })
  assert.deepEqual(poses, ['running-left', undefined])
  const count = moves.length
  motion.start()
  tick(15000)
  assert.equal(delay(), undefined)
  for (const [delta, elapsed, pause] of [[24, 100, 0], [10, 1, 0], [80, 24, 100]]) {
    motion.grab({ x: box.x, y: box.y })
    tick(elapsed)
    box.x += delta // The host has already moved the window.
    motion.drag({ x: box.x, y: box.y })
    tick(pause)
    motion.drag({ x: box.x, y: box.y })
    motion.release()
    motion.release()
    assert.ok(delay() >= 8000)
    tick(7999)
    assert.equal(moves.length, count)
  }
  tick(400)
  assert.ok(moves.length > count)
  motion.stop()
  assert.equal(poses.at(-1), undefined)
  assert.equal(delay(), undefined)
})

test('a quick diagonal throw rebounds once per axis on a negative-coordinate display', () => {
  const { motion, box, poses, moves, tick, delay } = fixture()
  motion.start()
  motion.grab({ x: -650, y: -490 })
  tick(32)
  Object.assign(box, { x: -570, y: -440 })
  motion.drag({ x: -550, y: -410 })
  assert.equal(moves.length, 0)
  motion.release()
  tick(750)
  assert.equal(Math.max(...moves.map(p => p.x)), -520)
  assert.equal(Math.max(...moves.map(p => p.y)), -400)
  assert.ok(box.x < -520 && box.y < -400)
  assert.deepEqual(poses, ['running-right', 'running-left', undefined])
  assert.ok(moves.length <= 22)
  assert.ok(delay() > 7000)
  motion.stop()
})

test('only the final flick sets throw direction and travel is capped', () => {
  const { motion, tick, box, poses } = fixture()
  motion.start()
  motion.grab({ x: -1150, y: -600 })
  tick(300)
  motion.drag({ x: -480, y: -600 })
  tick(16)
  motion.drag({ x: -840, y: -600 })
  motion.release()
  tick(750)
  assert.equal(box.x, -900 - 240)
  assert.deepEqual(poses, ['running-left', undefined])
  motion.stop()
})

test('grabbing cancels inertia; stop discards a held gesture and permits a fresh start', () => {
  const { motion, tick, delay, poses, moves } = fixture()
  motion.start()
  motion.grab({ x: -750, y: -550 })
  tick(20)
  motion.drag({ x: -800, y: -550 })
  motion.release()
  tick(64)
  assert.ok(moves.length > 0)
  motion.grab({ x: -805, y: -550 })
  assert.deepEqual(poses, ['running-left', undefined])
  const count = moves.length
  motion.stop()
  motion.drag({ x: -600, y: -550 })
  motion.release()
  tick(30000)
  assert.equal(moves.length, count)
  assert.equal(delay(), undefined)
  motion.start()
  tick(7999)
  assert.equal(moves.length, count)
  tick(400)
  assert.ok(moves.length > count)
  motion.stop()
})

test('walks away from an edge and respects a resized work area on the next frame', () => {
  const { motion, work, box, moves, poses, tick } = fixture()
  box.x = work.x
  motion.start()
  tick(8300)
  assert.equal(poses[0], 'running-right')
  Object.assign(work, { x: -1040, y: -580, width: box.width, height: box.height })
  tick(32)
  assert.deepEqual(moves.at(-1), { x: work.x, y: work.y })
  const count = moves.length
  tick(20000)
  assert.equal(moves.length, count)
  assert.deepEqual(poses, ['running-right', undefined])
  motion.stop()
})
