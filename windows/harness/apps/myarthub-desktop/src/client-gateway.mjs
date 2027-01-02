/** Site-only traffic enters through a separate ingress. There is deliberately
 * no retry on the public platform paths, including for user-supplied keys. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { hostedGeminiModel } from './media-catalog.mjs'
import { siteOrigin } from './prism-site.mjs'

const prefix = '/client-gateway/windows'
const hash = value => createHash('sha256').update(value).digest('base64url')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

/** Create a device key locally. Only the encrypted account vault persists it. */
export function createDevice() {
  const { privateKey } = generateKeyPairSync('ed25519')
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
}

function device(value) {
  if (typeof value !== 'string' || value.length > 256) throw new Error('本机授权无效，请重新登录')
  const key = createPrivateKey({ key: Buffer.from(value, 'base64url'), format: 'der', type: 'pkcs8' })
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('本机授权类型无效')
  const { crv, kty, x } = createPublicKey(key).export({ format: 'jwk' })
  const jwk = { crv, kty, x }
  return { key, jwk, id: hash(JSON.stringify(jwk)) }
}

/** Public identifier, not a model API key. */
export function deviceId(value) { return device(value).id }

function proof(secret, method, url, access) {
  const { key, jwk, id } = device(secret)
  if (access !== undefined && id !== access) throw new Error('设备授权已更新，请重试')
  const header = encode({ typ: 'dpop+jwt', alg: 'EdDSA', jwk })
  const body = encode({ jti: randomBytes(24).toString('base64url'), htm: method,
    htu: url.origin + url.pathname, iat: Math.floor(Date.now() / 1000), ...(access && { ath: hash(access) }) })
  const data = header + '.' + body
  return data + '.' + sign(null, Buffer.from(data), key).toString('base64url')
}

/** Exchange a loopback code for an account and device binding, never an sk- key. */
export function exchangeDevice(origin, secret, options, transport, action = 'exchange') {
  if (!['exchange', 'resolve', 'deactivate'].includes(action)) throw new Error('无效的设备操作')
  const url = new URL(siteOrigin(origin) + prefix + '/api/desktop/' + action)
  return transport(url.href, { ...options, method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', dpop: proof(secret, 'POST', url) } })
}

// The old dedicated gateway returns Go's plain 404 for unsupported device
// operations. This is only a reason to offer an explicit manual choice, not
// evidence of a successful logout. Never accept a generic proxy/HTML error.
export async function legacyDeviceRoute(response) {
  if (response.status !== 404 || !/^text\/plain(?:;|$)/i.test(response.headers?.get('content-type') ?? '') ||
      !/\bno-store\b/i.test(response.headers.get('cache-control') ?? '') || !response.body) {
    await response.body?.cancel()
    return false
  }
  const reader = response.body.getReader()
  const expected = Buffer.from('404 page not found\n')
  let pos = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return pos === expected.length
      if (pos + value.length > expected.length || !expected.subarray(pos, pos + value.length).equals(value)) return false
      pos += value.length
    }
  } finally { await reader.cancel().catch(() => {}) }
}

/** Bind the original native provider path to the selected website and this device. */
export function gatewayFetch(account, transport) {
  return async (input, options = {}) => {
    const url = new URL(input)
    if (url.origin !== siteOrigin(account.origin) || url.username || url.password || url.hash ||
        !/^\/(?:v1(?:beta)?|api)\//.test(url.pathname)) throw new Error('站点地址与登录授权不一致')
    const headers = new Headers(options.headers)
    const method = (options.method ?? 'GET').toUpperCase()
    // A Files grant can only accompany native Gemini. Apply this before
    // selecting either the manual-key or device authorization transport.
    const videoFile = headers.get('x-prism-video-file')
    if (videoFile !== null && !/^files\/[a-zA-Z0-9_-]{1,128}$/.test(videoFile)) {
      throw new Error('视频文件引用无效')
    }
    if (/^\/v1\/files(?:\/|$)/i.test(url.pathname)) {
      if (url.pathname !== '/v1/files' || url.search || method !== 'POST' || !hostedGeminiModel(headers.get('x-prism-video-model'))) {
        throw new Error('该线路不支持视频文件上传')
      }
    } else if (headers.has('x-prism-video-model') ||
        (videoFile !== null && !hostedGeminiModel(/^\/v1beta\/models\/([^:]+):(?:streamGenerateContent|generateContent)$/.exec(url.pathname)?.[1]))) {
      throw new Error('当前线路不接受视频文件引用')
    }
    url.pathname = prefix + url.pathname
    for (const name of ['cookie', 'dpop', 'x-prism-client-grant', 'x-api-key', 'x-goog-api-key']) headers.delete(name)
    if (headers.get('authorization') !== 'Bearer ' + account.credential) throw new Error('站点授权已更新，请重试')
    if (account.devicePrivate) {
      headers.set('authorization', 'DPoP ' + account.credential)
      headers.set('dpop', proof(account.devicePrivate, method, url, account.credential))
    }
    return transport(url.href, { ...options, method, redirect: 'error', headers: Object.fromEntries(headers) })
  }
}

/** Proxy only signed Prism media paths. Never forward the account to a CDN. */
export function downloadAsset(origin, transport, input, options) {
  const url = new URL(input)
  const kind = url.origin === 'https://image.shenqivip.com' ? 'image' :
    url.origin === 'https://video.shenqivip.com' ? 'video' : undefined
  if (!kind || url.username || url.password || url.hash || url.search ||
      !/^\/m\/[a-f0-9]{32}\/(?:image-[0-3]|mp4)\/[1-9]\d{0,11}\/(?:[a-f0-9]{64}|v2\.[a-zA-Z0-9_-]{16,768})$/.test(url.pathname)) {
    throw Object.assign(new Error('此下载地址不属于站点专属媒体服务'), {code: 'UNSUPPORTED_ASSET_ORIGIN'})
  }
  return transport(siteOrigin(origin) + prefix + '/assets/' + kind + url.pathname,
    { method: 'GET', redirect: 'error', credentials: 'omit', signal: options.signal })
}
