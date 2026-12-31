import { gatewayFetch } from './client-gateway.mjs'
import { fetchCatalog } from './prism-catalog.mjs'

// Only browser-authorized accounts follow the site's directory. A personal
// API key is never exchanged, inspected or refreshed by this background job.
const interval = 5 * 60_000
const retryDelay = 60_000
export function watchClientCatalog({ account, target, signal, transport, current, commit }) {
  if (!account?.userId || !target || target.isDestroyed() || signal.aborted) return
  // Unlike the interactive transport, this cannot open a browser on a 401.
  const read = gatewayFetch(account, transport)
  const lifetime = new AbortController()
  const bound = AbortSignal.any([signal, lifetime.signal])
  let timer, pending = false, retryAt = 0

  function schedule(delay) {
    timer = setTimeout(refresh, delay)
    timer.unref?.()
  }

  async function refresh() {
    clearTimeout(timer)
    if (bound.aborted || pending || target.isDestroyed() || !target.isVisible() || target.isMinimized()) return
    const snapshot = current()
    const delay = Math.max(retryAt, snapshot.readAt + interval) - Date.now()
    if (delay > 0) return schedule(Math.min(delay, interval))
    pending = true
    const credential = account.credential
    const valid = () => !bound.aborted && credential === account.credential && current() === snapshot
    try {
      let payload
      const content = await fetchCatalog(account, read, bound, 10_000, data => { payload = data })
      // Check again inside the serialized write, not just at network completion.
      if (valid()) await commit(content, payload, valid)
      retryAt = 0
    } catch {
      // Keep the last verified catalog on network, validation or disk failures.
      retryAt = Date.now() + retryDelay
    } finally {
      pending = false
      if (!bound.aborted) schedule(retryAt ? retryDelay : interval)
    }
  }

  const stop = () => lifetime.abort()
  bound.addEventListener('abort', () => {
    clearTimeout(timer)
    target.off('focus', refresh)
    target.off('show', refresh)
    target.off('closed', stop)
  }, { once: true })
  target.on('focus', refresh)
  target.on('show', refresh)
  target.once('closed', stop)
  void refresh()
  return stop
}
