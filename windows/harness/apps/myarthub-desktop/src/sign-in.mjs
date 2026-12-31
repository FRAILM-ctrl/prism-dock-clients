import { createHash, randomBytes } from 'node:crypto'
import { createDevice, exchangeDevice } from './client-gateway.mjs'
import { createServer } from 'node:http'
import { createLoginReturn } from './login-return.mjs'
import { siteIdentity, siteOrigin } from './prism-site.mjs'

const nonce = () => randomBytes(32).toString('base64url')

// Only the one-use code travels through the loopback URL. The verifier stays here.
export async function signIn(origin, key, { fetch, openExternal, signal, browser }) {
  siteOrigin(origin)
  if (key !== undefined) return siteIdentity(origin, key.trim())
  const page = browser ?? createLoginReturn()
  const state = nonce(), verifier = nonce()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(180000)])
  lifetime.throwIfAborted()
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 })
  let port, abort
  try {
    const code = await new Promise((resolve, reject) => {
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
    const devicePrivate = createDevice()
    const response = await exchangeDevice(origin, devicePrivate, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([lifetime, AbortSignal.timeout(30000)]),
      body: JSON.stringify({ code, verifier, state, port }),
    }, fetch)
    if (!response.ok) { await response.body?.cancel(); throw new Error('网站未完成桌面授权，请重新授权或使用 API 密钥') }
    const data = await response.json()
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
