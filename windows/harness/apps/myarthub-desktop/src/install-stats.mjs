/** Anonymous activity is an installation preference, never part of an account. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { siteOrigin } from './prism-site.mjs'

const interval = 4 * 60 * 60 * 1000

async function readPreference(path) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 1024) return
    const { enabled, installation, attempted } = JSON.parse(await readFile(path, 'utf8'))
    if (typeof enabled === 'boolean' && typeof installation === 'string' &&
        /^[a-f0-9]{64}$/.test(installation) && Number.isSafeInteger(attempted) && attempted >= 0) {
      return { enabled, installation, attempted }
    }
  } catch {
    // Missing, damaged or inaccessible preferences never imply consent.
  }
}

async function save(path, data) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

function newInstallation() {
  return createHash('sha256').update('prism-dock/windows/active/v1:').update(randomBytes(32)).digest('hex')
}

/** Never pass an account, a login transport, a device id or a model request to this service. */
export async function installStats({ directory, origin, version, transport, now = Date.now }) {
  const path = join(directory, 'anonymous-install-v1.json')
  let data = await readPreference(path)
  let muted = !data?.enabled
  let queue = Promise.resolve(), request, blockedUntil = 0
  const supported = typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)

  function serialize(action) {
    const task = queue.then(action)
    queue = task.catch(() => {})
    return task
  }
  function due() {
    if (muted || !data?.enabled || !supported) return Infinity
    const last = data.attempted
    if (!last || last > now()) return blockedUntil
    return Math.max(blockedUntil, last + interval)
  }

  function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Invalid consent')
    if (!enabled) {
      muted = true
      request?.abort()
    }
    return serialize(async () => {
      if (!enabled && !data) return
      // Keep the same anonymous digest across upgrades and consent changes, including sign-out.
      const next = { enabled, installation: data?.installation ?? newInstallation(), attempted: data?.attempted ?? 0 }
      await save(path, next)
      data = next
      muted = !enabled
    })
  }

  async function report(signal) {
    if (signal.aborted || request || now() < due()) return
    const controller = new AbortController()
    request = controller
    const bound = AbortSignal.any([signal, controller.signal])
    try {
      const installation = await serialize(async () => {
        if (bound.aborted || now() < due()) return
        const next = { ...data, attempted: now() }
        // Persist the attempt first. Restarting or changing accounts must not create a retry loop.
        blockedUntil = next.attempted + interval
        await save(path, next)
        data = next
        return next.installation
      })
      if (!installation || muted || bound.aborted) return
      const response = await transport(siteOrigin(origin) + '/client-gateway/windows/stats/active', {
        method: 'POST', credentials: 'omit', useSessionCookies: false, redirect: 'error',
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: JSON.stringify({ installation, version, platform: 'windows' }),
        signal: AbortSignal.any([bound, AbortSignal.timeout(8000)]),
      })
      await response.body?.cancel().catch(() => {})
      return response.status === 204 && !response.redirected
    } catch {
      // No retry, fallback route or notification for non-essential statistics.
      return false
    } finally {
      request = undefined
    }
  }

  // Show the saved preference so a failed opt-out can be retried. The in-memory
  // mute still stops all reports immediately, even if storage is unavailable.
  return { enabled: () => data?.enabled === true, due, setEnabled, report }
}
