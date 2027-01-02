/** Re-authorize a browser grant only after the model directory confirms rejection.
 * The desktop exchange returns a device-bound identifier, not a website refresh session.
 * No business operation is replayed, including a rejected upload or model POST.
 */
import { createLoginReturn } from './login-return.mjs'
import { gatewayFetch } from './client-gateway.mjs'
import { siteOrigin } from './prism-site.mjs'
import { EmptyCatalogError, siteCatalog } from './prism-catalog.mjs'

function rejected(message, denied) {
  const response = new Response(JSON.stringify({ error: { code: 'PRISM_AUTH', message } }), {
    status: 401, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
  // Only messages created here may be shown as a local authorization notice.
  response.siteAuthorizationMessage = message
  // A local preflight can stop a POST altogether. Its synthetic 401 must not
  // be presented as the status of an upload that never left this computer.
  response.siteAuthorizationPreflight = denied === undefined
  return response
}

// One cancelled caller must not hold up its own shutdown or cancel another caller's login.
async function waitForResult(task, signal) {
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try { return await Promise.race([task, cancelled.promise]) }
  finally { signal.removeEventListener('abort', abort) }
}

const restored = '站点授权已更新，请重新发送刚才的请求。'
const deferred = '浏览器授权尚未完成，请稍后从账号菜单更新模型以重新授权。'
const unavailable = '暂时无法确认站点授权，请检查网络后重试。'

export function createSiteTransport({ account, transport, vault, authorize, getWindow, lifetime, track, notify, now = Date.now }) {
  const origin = siteOrigin(account.origin)
  let revision = 0, pending, retryAfter = 0, lastResult, checkedUntil = 0
  const models = origin + '/v1/models'

  const send = gatewayFetch(account, transport)
  async function catalog(key, signal, owner = account) {
    return gatewayFetch(owner, transport)(models, { method: 'GET', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      headers: { authorization: 'Bearer ' + key, accept: 'application/json' } })
  }

  async function recover(previous, knownRejected, signal) {
    signal.throwIfAborted()
    if (!knownRejected) {
      const probe = await catalog(previous, signal)
      await probe.body?.cancel()
      signal.throwIfAborted()
      if (probe.ok) {
        checkedUntil = now() + 60_000
        return { valid: true }
      }
      if (probe.status !== 401) return { message: unavailable }
    }
    const browser = createLoginReturn(getWindow)
    try {
      const next = await authorize(signal, browser)
      const result = await acceptGrant(next, previous, signal)
      browser.finish(result.renewed ? 'success' : 'failed')
      return result
    } catch (error) {
      browser.finish(signal.aborted ? 'cancelled' : 'failed')
      throw error
    }
  }

  async function acceptGrant(next, previous, signal) {
    signal.throwIfAborted()
    if (!next) return { message: deferred }
    if (next.origin !== origin || next.userId !== account.userId || next.account.id !== account.account.id) {
      return { message: '浏览器中的账号不一致，请使用原账号重新授权。' }
    }
    if (account.devicePrivate && (next.devicePrivate !== account.devicePrivate || next.credential !== previous)) {
      return { message: '设备不一致，未替换原授权。' }
    }
    const response = await catalog(next.credential, signal, next)
    if (!response.ok) {
      await response.body?.cancel()
      return { message: '新授权暂时无法使用，保留了原登录信息。' }
    }
    const payload = await response.json()
    try { siteCatalog(payload) }
    catch (error) {
      return { message: error instanceof EmptyCatalogError ? error.message : '新授权未返回可用的对话模型，原登录信息已保留。' }
    }
    signal.throwIfAborted()
    if (account.credential !== previous) return { message: deferred }
    try { await vault.save(next) }
    catch { return { message: '无法安全保存新授权，原登录信息已保留。请检查系统保护存储。' } }
    signal.throwIfAborted()
    account.credential = next.credential
    account.devicePrivate = next.devicePrivate
    account.expiresAt = next.expiresAt
    revision++
    checkedUntil = 0
    return { renewed: true, payload }
  }

  function confirm(previous, knownRejected, signal) {
    if (account.credential !== previous) return Promise.resolve({ renewed: true })
    if (pending) return pending
    if (now() < retryAfter && (!knownRejected || !lastResult?.valid)) return Promise.resolve(lastResult)
    const task = Promise.resolve().then(() => recover(previous, knownRejected, signal))
      .catch(error => ({ message: error?.code === 'PRISM_RENEW_UNAVAILABLE'
        ? '当前站点暂不支持续期。请稍后再试，或在网页停用旧授权后退出并重新登录。' : unavailable }))
      .then(result => {
        if (!signal.aborted) {
          lastResult = result.renewed ? undefined : result
          retryAfter = result.renewed ? 0 : now() + (result.valid ? 15_000 : 5000)
          if (result.renewed || result.message) notify(result.renewed ? '已恢复站点授权。' : result.message, result.renewed === true)
        }
        return result
      }).finally(() => { if (pending === task) pending = undefined })
    pending = task
    return track(() => task)
  }

  return async function siteFetch(input, options = {}) {
    const url = new URL(input)
    const auth = new Headers(options.headers).get('authorization')
    if (url.origin !== origin) throw new Error('站点地址与登录授权不一致')
    if (!account.userId || !/^\/v1(?:beta)?\//.test(url.pathname)) return send(input, options)
    if (auth !== 'Bearer ' + account.credential) return rejected(restored)
    const signal = lifetime()
    const caller = options.signal ? AbortSignal.any([signal, options.signal]) : signal
    caller.throwIfAborted()
    const listing = url.href === models && (options.method ?? 'GET').toUpperCase() === 'GET'
    let key = account.credential
    const stale = !listing && account.expiresAt && now() >= account.expiresAt && now() >= checkedUntil
    if (pending || stale) {
      const result = await waitForResult(pending ?? confirm(key, false, signal), caller)
      caller.throwIfAborted()
      if (result.message) return rejected(result.message)
      if (listing && result.payload) return Response.json(result.payload)
      if (result.renewed || key !== account.credential) {
        const headers = new Headers(options.headers)
        if (url.pathname === '/v1/files' || headers.has('x-prism-video-file')) {
          return rejected('站点授权已更新，请重新确认视频。未自动重传。')
        }
        key = account.credential
        headers.set('authorization', 'Bearer ' + key)
        options = { ...options, headers: Object.fromEntries(headers) }
      }
    }
    // The public device ID stays the same across renewals. A delayed 401
    // from the previous grant must not trigger another consent or replay a POST.
    const sentRevision = revision
    const response = listing ? await catalog(key, caller) : await send(input, { ...options, signal: caller })
    if (response.status !== 401 || caller.aborted) return response
    if (sentRevision !== revision) {
      await response.body?.cancel().catch(() => {})
      return rejected(restored, response)
    }
    let result
    try {
      result = await waitForResult(confirm(key, listing, signal), caller)
      caller.throwIfAborted()
    } finally {
      if (!result?.valid || caller.aborted) await response.body?.cancel().catch(() => {})
    }
    if (result.valid) return response
    if (listing && result.payload) return Response.json(result.payload)
    return rejected(result.renewed ? restored : result.message, response)
  }
}
