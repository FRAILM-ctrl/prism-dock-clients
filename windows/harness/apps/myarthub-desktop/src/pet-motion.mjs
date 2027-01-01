// Keep subpixel travel across integer DIP moves. A throw can rebound once per
// axis; a walk simply stops at an edge, even if the work area shrinks.
function axis(distance, rebound) {
  let carry = 0
  return (position, step, low, high) => {
    const raw = position + carry + distance * step
    const next = Math.max(low, Math.min(high, raw))
    if (raw !== next) {
      distance = rebound ? -distance * 0.42 : 0
      rebound = false
    }
    const pixel = Math.round(next)
    carry = next - pixel
    return pixel
  }
}

/**
 * Schedule desktop motion in screen DIPs. The host owns direct dragging,
 * persistence and the decision to enable motion. Clock values are milliseconds.
 */
export function petMotion({
  bounds, area, move, pose, now = () => performance.now(), random = Math.random,
  setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let active = false
  let timer, samples, facing

  function face(name) {
    if (name === facing) return
    facing = name
    pose(name)
  }

  function cancel() {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
    face(undefined)
  }

  function later(ms, action) {
    timer = setTimer(() => {
      timer = undefined
      action()
    }, ms)
    timer?.unref?.()
  }

  function rest() {
    later(8000 + Math.floor(random() * 16000), walk)
    face(undefined)
  }

  function space() {
    const box = bounds()
    const work = area()
    return {
      x: box.x, y: box.y, left: work.x, top: work.y,
      right: work.x + Math.max(0, work.width - box.width),
      bottom: work.y + Math.max(0, work.height - box.height),
    }
  }

  function travel(dx, dy, duration, fling) {
    const horizontal = axis(dx, fling)
    const vertical = axis(dy, fling)
    const start = now()
    let previous = 0
    // A host callback can synchronously cancel or restart motion.
    const current = () => active && !samples && timer === undefined
    function frame() {
      const elapsed = now() - start
      if (elapsed > duration + 200) return rest() // Do not catch up after sleep.
      const t = Math.min(1, elapsed / duration)
      const progress = fling ? 1 - (1 - t) ** 3 : t * t * (3 - 2 * t)
      const step = progress - previous
      previous = progress
      const { x, y, left, right, top, bottom } = space()
      const nextX = horizontal(x, step, left, right)
      const nextY = vertical(y, step, top, bottom)
      if (nextX !== x) face(nextX < x ? 'running-left' : 'running-right')
      if (current() && (x !== nextX || y !== nextY)) move({ x: nextX, y: nextY })
      if (!current()) return
      if (t === 1) rest()
      else later(32, frame)
    }
    later(32, frame)
  }

  function walk() {
    const { x, left, right } = space()
    const distance = 80 + Math.floor(random() * 120)
    const roomLeft = x - left
    const roomRight = right - x
    const goLeft = Math.min(roomLeft, roomRight) < distance ? roomLeft > roomRight : random() < 0.5
    const dx = goLeft ? -Math.min(distance, roomLeft) : Math.min(distance, roomRight)
    if (!dx) return rest()
    travel(dx, 0, Math.max(800, Math.abs(dx) * 13), false)
  }

  function start() {
    if (active) return
    active = true
    rest()
  }

  function stop() {
    active = false
    samples = undefined
    cancel()
  }

  function grab(point) {
    if (!active) return
    samples = []
    cancel()
    drag(point)
  }

  function drag({ x, y }) {
    if (!samples) return
    const last = samples.at(-1)
    if (last && last.x === x && last.y === y) return
    const at = now()
    samples.push({ x, y, at })
    while (samples.length > 8 || at - samples[0].at > 120) samples.shift()
  }

  function release() {
    if (!samples) return
    const first = samples[0]
    const last = samples.at(-1)
    samples = undefined
    const at = now()
    const dx = last.x - first.x
    const dy = last.y - first.y
    const length = Math.hypot(dx, dy)
    const speed = length / Math.max(16, at - first.at)
    if (at - last.at > 75 || length < 12 || speed < 0.55) return rest()
    const scale = Math.min(240, speed * 140) / length
    travel(dx * scale, dy * scale, 660, true)
  }

  return { start, stop, grab, drag, release }
}
