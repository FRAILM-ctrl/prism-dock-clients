/** Only the Windows gateway may award points. The local clock just wakes the client. */
import { gatewayFetch } from './client-gateway.mjs'
import { siteOrigin } from './prism-site.mjs'

const oneDay = 86_400_000
const offset = 8 * 3_600_000
const maxBytes = 4096

function amount(value) {
  return Number.isFinite(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER / 1000 &&
    Math.round(value * 1000) / 1000 === value
}

function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const midnight = Date.parse(day + 'T00:00:00Z')
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day)
}

function validate(data, claim) {
  const { day, claimed, awarded, balance, expiring, expires_at: expiry } = data
  const validExpiry = expiring === 0 ? expiry === null :
    Number.isSafeInteger(expiry) && expiry > 0 && expiry < 253402300800
  if (!validDay(day) || typeof claimed !== 'boolean' || (claim && !claimed) ||
      !(awarded === 0 || (claim && claimed && awarded === 200)) ||
      !amount(balance) || !amount(expiring) || expiring > balance || !validExpiry) {
    throw new Error('Invalid points snapshot')
  }
  // Never expose server extensions, headers, error bodies or the device to the renderer.
  return { day, claimed, awarded, balance, expiring, expiresAt: expiry }
}

async function readSnapshot(response, claim) {
  if (response.status !== 200 || response.redirected ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
      Number(response.headers.get('content-length')) > maxBytes || !response.body) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Points unavailable')
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new Error('Points response too large')
      chunks.push(value)
    }
    return validate(JSON.parse(Buffer.concat(chunks).toString('utf8')), claim)
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function nextMidnight(time, response) {
  const server = Date.parse(response?.headers.get('date') ?? '')
  const current = Number.isFinite(server) ? server : time
  // A small margin keeps cached time offsets from firing just before the date changes.
  return time + oneDay - ((current + offset) % oneDay) + 1500
}

/** A fresh service belongs to one signed-in account and Host lifetime. */
export function windowsPoints({ account, transport, notify, now = Date.now }) {
  if (!Number.isSafeInteger(account?.userId) || account.userId <= 0 || !account.devicePrivate) return
  const send = gatewayFetch(account, transport)
  let snapshot = { status: 'idle' }
  let due = 0, pending, claimed = false

  function refresh(signal) {
    if (pending) return pending
    signal.throwIfAborted()
    // Do not let a failed balance read silently turn into another check-in.
    const claim = !claimed || now() >= due
    const credential = account.credential
    const current = () => !signal.aborted && account.credential === credential
    const operation = Promise.resolve().then(async () => {
      if (!current()) return
      snapshot = { status: 'loading' }
      notify()
      let response
      try {
        const url = siteOrigin(account.origin) + '/v1/desktop/' + (claim ? 'checkin' : 'points')
        const headers = { authorization: 'Bearer ' + credential, 'cache-control': 'no-store' }
        if (claim) headers['content-type'] = 'application/json'
        response = await send(url, {
          method: claim ? 'POST' : 'GET', headers, ...(claim && { body: '{}' }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        })
        const result = await readSnapshot(response, claim)
        if (!current()) return
        claimed = result.claimed
        snapshot = { status: 'ready', ...result }
      } catch {
        if (claim) claimed = false
        snapshot = { status: 'unavailable', retryClaim: !claimed }
      } finally {
        if (current()) {
          // No polling or browser prompts when the server is old, offline or returns 401.
          due = nextMidnight(now(), response)
          notify()
        } else {
          snapshot = { status: 'idle' }
          due = 0
        }
      }
    }).finally(() => { pending = undefined })
    pending = operation
    return operation
  }

  return { snapshot: () => snapshot, due: () => due, refresh }
}
