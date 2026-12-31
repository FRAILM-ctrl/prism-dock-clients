/** PC-UPD-23 v1. Only signed Windows release data leaves this parser. */
import { createPublicKey, verify } from 'node:crypto'

const origin = 'https://download.shenqivip.com'
/** Fixed HTTPS destination for the product proxy policy and manifest GET. */
export const manifestUrl = origin + '/updates/v1/windows-x64.json'
const manifestLimit = 16 * 1024
const publicKey = 'ogVwY0buoABqfHsOr27nmgmru4noLZsnrJb6hmV2koo='
const utf8 = new TextDecoder('utf-8', { fatal: true })

/**
 * @param {string} version Product version.
 * @returns {boolean} Whether all three components are canonical.
 */
export function stableVersion(version) {
  return typeof version === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/u.test(version)
}

function requireValid(condition) {
  if (!condition) throw new DOMException('Invalid Prism Dock release', 'DataError')
}

function decode(value) {
  requireValid(typeof value === 'string' && value.length > 0)
  const bytes = Buffer.from(value, 'base64url')
  requireValid(bytes.toString('base64url') === value)
  return bytes
}

function parse(bytes, key) {
  const envelope = JSON.parse(utf8.decode(bytes))
  requireValid(envelope && Object.keys(envelope).length === 2)
  const payload = decode(envelope.payload)
  const signature = decode(envelope.signature)
  const raw = Buffer.from(key, 'base64')
  requireValid(raw.length === 32 && signature.length === 64)
  const verifier = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') } })
  requireValid(verify(null, payload, verifier, signature))

  const data = JSON.parse(utf8.decode(payload))
  requireValid(data && Object.keys(data).length === 8 && data.schema === 1 && data.platform === 'windows-x64')
  const { version, build, size, sha256, notes } = data
  requireValid(stableVersion(version) && Number.isInteger(build) && build > 0 && build < 2147483648)
  requireValid(Number.isInteger(size) && size > 0 && size <= 1024 ** 3)
  requireValid(typeof sha256 === 'string' && /^[a-f0-9]{64}$/u.test(sha256))
  requireValid(typeof notes === 'string' && notes.trim() && Array.from(notes).length <= 300 && !notes.includes('\0'))
  const filename = 'Prism-Dock-' + version + '-windows-x64-unsigned.exe'
  const url = origin + '/windows/' + filename
  requireValid(data.url === url)
  return Object.freeze({ version, filename, url, size, sha256, notes })
}

async function get(session, url, signal, exactSize) {
  signal.throwIfAborted()
  const response = await session.fetch(url, {
    method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal,
  })
  if (response.status !== 200 || !response.body || response.redirected || (response.url && response.url !== url)) {
    await response.body?.cancel()
    throw new DOMException('Update request failed', 'NetworkError')
  }
  const header = response.headers.get('content-length')
  if (header !== null) {
    const valid = exactSize === undefined ? Number(header) <= manifestLimit : header === String(exactSize)
    if (!valid) {
      await response.body.cancel()
      throw new DOMException('Invalid update length', 'DataError')
    }
  }
  return response
}

/**
 * @param {object} session Isolated Chromium session.
 * @param {string} current Installed product version.
 * @param {AbortSignal} lifetime Workspace lifetime.
 * @param {string} key Raw Ed25519 public key in base64. Only tests substitute a synthetic key.
 * @returns {Promise<object|null>} A verified upgrade, or null for a current or newer installation.
 */
export async function checkRelease(session, current, lifetime, key = publicKey) {
  requireValid(stableVersion(current))
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(15_000)])
  const response = await get(session, manifestUrl, signal)
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    length += chunk.byteLength
    requireValid(length <= manifestLimit)
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  const release = parse(Buffer.concat(chunks, length), key)
  const installed = current.split('.').map(Number)
  for (const [index, part] of release.version.split('.').map(Number).entries()) {
    if (part > installed[index]) return release
    if (part < installed[index]) return null
  }
  return null
}

/**
 * @param {object} session Isolated Chromium session.
 * @param {object} release Verified Windows release.
 * @param {AbortSignal} signal Download deadline and cancellation.
 * @returns {AsyncGenerator<Uint8Array>} Installer bytes within the signed length.
 */
export async function* installerBytes(session, release, signal) {
  const response = await get(session, release.url, signal, release.size)
  let received = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    received += chunk.byteLength
    requireValid(received <= release.size)
    yield chunk
  }
  signal.throwIfAborted()
  requireValid(received === release.size)
}
