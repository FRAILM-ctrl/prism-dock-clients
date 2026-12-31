/** Account-scoped admission for historical image reads. Foreground generation and downloads bypass it. */
import { setTimeout as delay } from 'node:timers/promises'

/** Reserve one slot per background read, releasing it before polling or backing off.
 * @param lifetime Account cancellation signal.
 * @param timing Optional deterministic clock for isolated tests.
 * @returns A read queue and a shared rate-limit notification hook.
 */
export function imageReadQueue(lifetime, { now = Date.now, sleep = delay, jitter = () => Math.floor(Math.random() * 1000) } = {}) {
  let next = 0, paused = 0, running = 0, stopped
  const waiting = []
  let pumping = false
  function pause(error) {
    if (error?.status === 429) paused = Math.max(paused, now() + (error.retryAfterMs ?? 60000) + jitter())
    if (error?.status === 401) stopped = error
  }
  async function pump() {
    if (pumping) return
    pumping = true
    try {
      while (waiting.length && running < 2) {
        const job = waiting[0]
        if (stopped || job.signal.aborted) {
          waiting.shift()
          job.signal.removeEventListener('abort', job.cancel)
          job.reject(stopped ?? job.signal.reason)
          continue
        }
        const ms = Math.max(next, paused) - now()
        if (ms > 0) {
          try { await sleep(Math.min(ms, 60000), undefined, { signal: job.signal }) }
          catch (error) { job.cancel(error) }
          continue
        }
        waiting.shift()
        job.signal.removeEventListener('abort', job.cancel)
        next = now() + 1000 * job.cost
        running++
        Promise.resolve().then(() => {
          job.signal.throwIfAborted()
          return job.run(job.signal)
        }).then(job.resolve, error => {
          pause(error)
          if (error?.status === 429 && job.retries > 0 && !job.signal.aborted) {
            job.retries--
            job.signal.addEventListener('abort', job.cancel, { once: true })
            waiting.push(job)
          } else job.reject(error)
        }).finally(() => { running--; void pump() })
      }
    } finally { pumping = false }
  }
  function read(run, signal = lifetime, { priority = false, retries = 2, cost = 1 } = {}) {
    const bound = AbortSignal.any([lifetime, signal])
    return new Promise((resolve, reject) => {
      const item = { run, signal: bound, retries, cost, resolve, reject }
      item.cancel = () => {
        const index = waiting.indexOf(item)
        if (index >= 0) waiting.splice(index, 1)
        bound.removeEventListener('abort', item.cancel)
        reject(bound.reason ?? new Error('图片读取已取消'))
      }
      if (bound.aborted) return item.cancel()
      bound.addEventListener('abort', item.cancel, { once: true })
      if (priority) waiting.unshift(item)
      else waiting.push(item)
      void pump()
    })
  }
  return { read, pause }
}

/** Defer network work until the browser requests an opaque local preview URL.
 * @param load Load one authenticated asset by ID.
 * @param lifetime Account cancellation signal.
 * @param limit Maximum resident preview bytes.
 * @returns A shared loader with bounded, short-lived memory caching.
 */
export function previewReads(load, lifetime, limit = 32 * 1024 * 1024) {
  const entries = new Map(), pending = new Map()
  let bytes = 0
  function remove(id) {
    const entry = entries.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    bytes -= entry.value.bytes.length
    entries.delete(id)
  }
  lifetime.addEventListener('abort', () => {
    for (const id of entries.keys()) remove(id)
    pending.clear()
  }, { once: true })
  function remember(id, value) {
    lifetime.throwIfAborted()
    remove(id)
    if (value.bytes.length > limit) return
    while (bytes + value.bytes.length > limit) remove(entries.keys().next().value)
    const timer = setTimeout(() => remove(id), 60000)
    timer.unref()
    entries.set(id, { value, timer })
    bytes += value.bytes.length
  }
  return Object.assign(async (id, signal) => {
    lifetime.throwIfAborted()
    signal.throwIfAborted()
    const cached = entries.get(id)
    if (cached) {
      entries.delete(id)
      entries.set(id, cached)
      return cached.value
    }
    let flight = pending.get(id)
    if (!flight) {
      const controller = new AbortController()
      const bound = AbortSignal.any([controller.signal, lifetime])
      const promise = Promise.resolve().then(() => load(id, bound)).then(value => {
        bound.throwIfAborted()
        remember(id, value)
        return value
      }).finally(() => { if (pending.get(id)?.controller === controller) pending.delete(id) })
      flight = { promise, controller, users: 0 }
      pending.set(id, flight)
    }
    flight.users++
    const release = () => {
      if (--flight.users === 0 && pending.get(id) === flight) {
        pending.delete(id)
        flight.controller.abort()
      }
    }
    signal.addEventListener('abort', release, { once: true })
    try { return await flight.promise }
    finally {
      signal.removeEventListener('abort', release)
      if (!signal.aborted) release()
    }
  }, { remember })
}
