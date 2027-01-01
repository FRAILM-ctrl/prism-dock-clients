import { createHash, randomBytes } from 'node:crypto'
import { createDevice, deviceId, exchangeDevice, legacyDeviceRoute } from './client-gateway.mjs'
import { createServer } from 'node:http'
import { createLoginReturn } from './login-return.mjs'
import { siteIdentity, siteOrigin } from './prism-site.mjs'

const nonce = () => randomBytes(32).toString('base64url')

// Only the one-use code travels through the loopback URL. The verifier stays here.
export async function signIn(origin, key, { fetch, openExternal, signal, browser, renewAccount, dormant = [], confirmLegacy }) {
  siteOrigin(origin)
  // Never fall back to enrollment if the protected device is unavailable.
  if (renewAccount !== undefined && (key !== undefined || !renewAccount?.devicePrivate ||
      !Number.isSafeInteger(renewAccount.userId) || renewAccount.userId <= 0 || renewAccount.origin !== origin ||
      deviceId(renewAccount.devicePrivate) !== renewAccount.credential)) {
    throw new Error('无法确认原设备，已取消授权更新')
  }
  if (key !== undefined) return siteIdentity(origin, key.trim())
  const page = browser ?? createLoginReturn()
  const state = nonce(), verifier = nonce()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(180000)])
  lifetime.throwIfAborted()
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 })
  let port, abort
  try {
    let code = await new Promise((resolve, reject) => {
      let consumed = false
      abort = () => reject(new Error(signal.aborted ? '已取消登录' : '授权超时，请重新登录'))
      lifetime.addEventListener('abort', abort, { once: true })
      server.on('error', reject)
      server.on('request', (req, res) => {
        const host = `127.0.0.1:${port}`
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Connection', 'close')
        if (consumed || req.method !== 'GET' || req.headers.host !== host || !req.url.startsWith('/prism-dock?')) {
          res.writeHead(400).end(); return
        }
        const query = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1))
        const code = query.get('code')
        if (query.getAll('state').length !== 1 || query.get('state') !== state) { res.writeHead(403).end(); return }
        if (code === 'denied' || query.has('error') || query.has('denied')) {
          consumed = true
          page.begin(res, signal)
          page.finish('cancelled')
          reject(new Error('网站未授权')); return
        }
        if (query.getAll('code').length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(code)) { res.writeHead(400).end(); return }
        consumed = true
        page.begin(res, signal)
        resolve(code)
      })
      server.listen(0, '127.0.0.1', () => {
        if (lifetime.aborted) { server.close(); return }
        port = server.address().port
        // The website binds this consent to a device exchange, not a legacy key.
        Promise.resolve().then(() => openExternal(`${origin}/keys?dock=${port}.${state}.${challenge}&dock_client=windows`)).catch(reject)
      })
    })
    lifetime.throwIfAborted()
    let selectedUser
    // Only the native process chooses a protected device. The browser callback
    // and renderer never receive an account list or any device key.
    const provisional = createDevice()
    // Older servers ignore unknown exchange fields. Resolve first so a
    // requested renewal cannot accidentally be interpreted as enrollment.
    if (renewAccount || dormant.length) {
      const selection = await exchangeDevice(origin, provisional, {
        signal: AbortSignal.any([lifetime, AbortSignal.timeout(15000)]),
        body: JSON.stringify({ code, verifier, state, port }),
      }, fetch, 'resolve')
      if (!selection.ok) {
        const legacy = await legacyDeviceRoute(selection)
        lifetime.throwIfAborted()
        if (legacy && renewAccount) {
          throw Object.assign(new Error('当前站点暂不支持同设备续期'), { code: 'PRISM_RENEW_UNAVAILABLE' })
        }
        // Only the native login window can offer explicit legacy enrollment
        // after manual revocation. Never fall back during an active renewal.
        if (!legacy || renewAccount || await confirmLegacy?.(origin) !== true) {
          throw new Error('无法核对原设备授权，请稍后重试')
        }
      } else {
        const match = await selection.json()
        if (!Number.isSafeInteger(match.user_id) || match.user_id < 1 ||
            typeof match.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(match.code) || match.code === code) {
          throw new Error('网站返回的账号确认结果无效')
        }
        selectedUser = match.user_id
        if (renewAccount && selectedUser !== renewAccount.userId) throw new Error('请使用原账号重新授权')
        const matches = (renewAccount ? [renewAccount] : dormant).filter(item => item.origin === origin && item.userId === selectedUser)
        if (matches.length > 1 || (matches.length === 1 && deviceId(matches[0].devicePrivate) !== matches[0].credential)) {
          throw new Error('无法确认原设备，已取消授权更新')
        }
        renewAccount = matches[0]
        code = match.code
      }
      lifetime.throwIfAborted()
    }
    const devicePrivate = renewAccount ? renewAccount.devicePrivate : provisional
    const response = await exchangeDevice(origin, devicePrivate, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([lifetime, AbortSignal.timeout(30000)]),
      body: JSON.stringify({ code, verifier, state, port, ...(renewAccount && { renew: true }) }),
    }, fetch)
    if (!response.ok) {
      await response.body?.cancel()
      if (renewAccount) throw new Error('未能恢复原授权，请检查账号和设备授权状态')
      throw new Error('网站未完成桌面授权，请重新授权或使用 API 密钥')
    }
    const data = await response.json()
    if (selectedUser && selectedUser !== data.user_id) throw new Error('账号与授权不一致')
    if (renewAccount && (data.user_id !== renewAccount.userId || data.client_id !== renewAccount.credential ||
        !Number.isSafeInteger(data.expires_at) || data.expires_at <= 0)) {
      throw new Error('原设备授权未恢复，请使用原账号重新授权')
    }
    if (!data.user_id || !data.client_id || data.token) throw new Error('未获得专属客户端授权，请确认站点已升级')
    // Device grants are valid for 30 days. The timestamp is only a
    // hint to check the site before sending. It never invalidates a local login.
    const expiresAt = Number.isSafeInteger(data.expires_at) && data.expires_at > 0
      ? data.expires_at * 1000 : Date.now() + 30 * 86400000
    lifetime.throwIfAborted()
    const next = siteIdentity(origin, data.client_id, data.user_id, expiresAt, devicePrivate)
    // Only the login controller knows when the model list and account are saved.
    if (!browser) page.finish('unknown')
    return next
  } catch (error) {
    page.finish(signal.aborted ? 'cancelled' : 'failed')
    throw error
  } finally {
    lifetime.removeEventListener('abort', abort)
    server.close()
    server.closeIdleConnections()
  }
}
