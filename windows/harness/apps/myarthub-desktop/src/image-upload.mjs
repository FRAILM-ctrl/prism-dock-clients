/** Per-operation Cookie uploads never share the embedded-page session or desktop bearer. */
import { imageFileType } from './image-save.mjs'
import { IMAGE_EXECUTION_TIMEOUT_MS } from './image-execution.mjs'

/** Upload once, or recover only the original upload receipt, through a fresh nonpersistent jar.
 * Login and receipt reads are bounded to thirty seconds; uploads inherit the image execution deadline.
 * @param record Durable uploadKey/reference and optional trusted bytes.
 * @param deps Fixed origin, private session factory, desktop ticket requester and lifecycle check.
 * @param receiptOnly Whether POST /api/assets is forbidden.
 * @returns The uploaded assetId.
 */
export async function uploadImage(record, deps, receiptOnly = false) {
  deps.assertCurrent()
  const jar = await deps.createSession()
  const deadline = AbortSignal.timeout(receiptOnly ? 30000 : IMAGE_EXECUTION_TIMEOUT_MS)
  const signal = deps.signal ? AbortSignal.any([deps.signal, deadline]) : deadline
  const authenticationSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  const cookieFetch = async (path, options = {}) => {
    deps.assertCurrent()
    const response = await jar.fetch(new URL(path, deps.origin).href, { ...options, signal, redirect: 'error', credentials: 'include',
      headers: { ...options.headers, origin: deps.origin } })
    deps.assertCurrent()
    if (!response.ok) { const error = new Error(receiptOnly ? '图片上传结果待确认，未重新上传' : '图片上传未完成'); error.status = response.status; throw error }
    return response
  }
  try {
    jar.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    const response = await deps.request('/api/desktop/page-ticket', { method: 'POST', body: JSON.stringify({ path: '/canvas' }), signal: authenticationSignal })
    deps.assertCurrent()
    const grant = await response.json(); deps.assertCurrent()
    if (typeof grant.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(grant.ticket)) throw new Error('图片上传登录票据无效')
    const entryUrl = new URL('/api/desktop/browser-entry?ticket=' + encodeURIComponent(grant.ticket), deps.origin).href
    const canvasUrl = new URL('/canvas', deps.origin).href
    let started = false, redirected = false, arrived = false, invalid = false
    // Electron rejects manual redirects; inspect the 302 and gate every outgoing hop instead.
    jar.webRequest.onBeforeRedirect(details => {
      if (!started || details.url !== entryUrl || details.statusCode !== 302 || details.redirectURL !== canvasUrl || redirected) invalid = true
      else redirected = true
    })
    jar.webRequest.onBeforeRequest((details, callback) => {
      let allowed = false
      if (!invalid && details.method === 'GET') {
        if (details.url === entryUrl && !started) { started = true; allowed = true }
        else if (details.url === canvasUrl && redirected && !arrived) { arrived = true; allowed = true }
      }
      callback({ cancel: !allowed })
    })
    try {
      const entry = await jar.fetch(entryUrl, {
        method: 'GET', signal: authenticationSignal, redirect: 'follow', credentials: 'include', headers: { origin: deps.origin },
      })
      deps.assertCurrent()
      await entry.body?.cancel()
      if (invalid || !redirected || !arrived || entry.status !== 200) {
        const error = new Error('图片上传登录交换未完成'); error.status = entry.status; throw error
      }
    } catch (cause) {
      const error = new Error('图片上传登录交换未完成', { cause }); error.status = cause.status; throw error
    } finally {
      jar.webRequest.onBeforeRequest(null)
      jar.webRequest.onBeforeRedirect(null)
    }
    let result
    if (receiptOnly) result = await (await cookieFetch('/api/asset-uploads/' + encodeURIComponent(record.uploadKey))).json()
    else {
      const type = imageFileType(record.data, record.reference.mediaType)
      const body = new FormData()
      body.append('file', new Blob([record.data], { type: type.mime }), 'desktop-image.' + type.extension)
      body.append('metadata', JSON.stringify({ operationId: record.operationId, source: record.reference }))
      result = await (await cookieFetch('/api/assets', { method: 'POST', headers: { 'idempotency-key': record.uploadKey }, body })).json()
    }
    deps.assertCurrent()
    if (typeof result.asset?.id !== 'string' || !result.asset.id || result.asset.id.length > 200) throw new Error('图片上传回执无效，未重新上传')
    return { assetId: result.asset.id }
  } finally {
    const cleared = await Promise.allSettled(['clearStorageData', 'clearAuthCache', 'clearCache'].map(method => Promise.resolve().then(() => jar[method]())))
    if (cleared.some(result => result.status === 'rejected')) throw new Error('私有图片上传会话清理未完成')
  }
}
