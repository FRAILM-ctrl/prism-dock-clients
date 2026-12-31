/** Deterministic local service wire, shared by Node replay and the real Electron Host proof. */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const json = (value, status = 200, headers = {}) => Response.json(value, { status, headers })
const failure = (code, status = 400) => json({ error: { code, message: code === 'RESPONSE_LOST' ? '模拟返回丢失，原操作已保存' : code } }, status)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export function createImageWireFixture({ credential, png, variantId, origin = 'http://fixture.invalid', release,
  account = { id: 'fixture-account', name: '验收账号', email: 'fixture@desktop.test.invalid' },
  lostResult = false, lostEditResult = false, lostUpload = false } = {}) {
  const requests = [], quotes = new Map(), tasks = new Map(), uploads = new Map(), assets = new Map(), rejections = []
  let quoteCount = 0, taskCount = 0, uploadCount = 0, taskLossUsed = false, uploadLossUsed = false
  let ticketPath = '/canvas'
  const reject = (code, status = 400) => { rejections.push(code); return failure(code, status) }
  const validateParameters = parameters => {
    if (!parameters || typeof parameters.prompt !== 'string' || !parameters.prompt.trim() || parameters.n !== 1 ||
      typeof parameters.size !== 'string' || typeof parameters.quality !== 'string' ||
      Object.keys(parameters).some(key => !['prompt', 'size', 'quality', 'n', 'assetIds'].includes(key))) return reject('INVALID_IMAGE_PARAMETERS')
    if (parameters.assetIds !== undefined && (!Array.isArray(parameters.assetIds) || parameters.assetIds.length !== 1 ||
      typeof parameters.assetIds[0] !== 'string' || !assets.has(parameters.assetIds[0]))) return reject('ASSET_NOT_OWNED', 403)
  }
  async function handle(request) {
    const url = new URL(request.url), path = url.pathname
    const method = request.method
    const logged = { method, path }
    requests.push(logged)
    const privateRoute = path === '/api/assets' || path.startsWith('/api/asset-uploads/') || path === '/api/desktop/browser-entry'
    if (privateRoute) {
      if (request.headers.has('authorization')) return reject('DESKTOP_BEARER_FORBIDDEN', 401)
      if (request.headers.get('origin') !== origin) return reject('FIXED_ORIGIN_REQUIRED', 403)
      if (path !== '/api/desktop/browser-entry' && !/(?:^|;\s*)session=fixture(?:;|$)/.test(request.headers.get('cookie') ?? '')) return reject('PRIVATE_COOKIE_REQUIRED', 401)
    } else if (path.startsWith('/api/desktop/') && request.headers.get('authorization') !== 'Bearer ' + credential) return reject('DESKTOP_AUTH_REQUIRED', 401)
    if (path === '/api/desktop/model-config') return json({ release })
    if (path === '/api/desktop/refresh') return json({ expiresAt: '2099-01-01T00:00:00.000Z', account })
    if (path === '/api/desktop/page-ticket') {
      logged.body = await request.json()
      if (!['/canvas', '/videos', '/canvas/fixture-board'].includes(logged.body.path)) return reject('INVALID_TICKET_PATH')
      ticketPath = logged.body.path
      return json({ ticket: 't'.repeat(43) })
    }
    if (path === '/api/desktop/browser-entry') {
      if (method !== 'GET' || url.searchParams.get('ticket') !== 't'.repeat(43)) return reject('INVALID_PRIVATE_TICKET', 403)
      return new Response(null, { status: 302, headers: { location: ticketPath, 'set-cookie': 'session=fixture; HttpOnly; SameSite=Lax; Path=/' } })
    }
    if (path === '/canvas') return new Response('canvas')
    if (path === '/api/assets' && method === 'POST') {
      const key = request.headers.get('idempotency-key')
      if (!key || key.length > 200) return reject('UPLOAD_KEY_REQUIRED')
      if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) return reject('MULTIPART_REQUIRED')
      let multipart
      try { multipart = await request.formData() } catch { return reject('INVALID_MULTIPART') }
      const fields = [...multipart.keys()]
      const file = multipart.get('file')
      if (fields.filter(field => field === 'file').length !== 1 || fields.some(field => !['file', 'metadata'].includes(field)) ||
        fields.filter(field => field === 'metadata').length > 1 || !file || typeof file.arrayBuffer !== 'function' ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return reject('FILE_FIELD_REQUIRED')
      const bytes = Buffer.from(await file.arrayBuffer())
      if (!bytes.length) return reject('EMPTY_FILE')
      logged.uploadKey = key
      logged.file = { name: file.name, mediaType: file.type, bytes: bytes.length, sha256: digest(bytes) }
      if (multipart.has('metadata')) {
        let metadata
        try { metadata = JSON.parse(multipart.get('metadata')) } catch { return reject('INVALID_UPLOAD_METADATA') }
        if (typeof metadata.operationId !== 'string' || !metadata.operationId || metadata.source?.kind !== 'attachment' ||
          metadata.source.attachmentId !== 'sha256:' + logged.file.sha256 || metadata.source.sha256 !== logged.file.sha256 ||
          metadata.source.bytes !== bytes.length) return reject('ATTACHMENT_IDENTITY_MISMATCH')
        logged.reference = metadata.source
      }
      const prior = uploads.get(key)
      if (prior && prior.sha256 !== logged.file.sha256) return reject('UPLOAD_KEY_REUSED', 409)
      if (!prior) {
        const asset = { id: 'fixture-uploaded-' + ++uploadCount, mimeType: file.type }
        uploads.set(key, { asset, sha256: logged.file.sha256 })
        assets.set(asset.id, { asset, bytes })
      }
      if (lostUpload && !uploadLossUsed) { uploadLossUsed = true; return failure('RESPONSE_LOST', 503) }
      return json({ asset: uploads.get(key).asset })
    }
    if (path.startsWith('/api/asset-uploads/') && method === 'GET') {
      const uploaded = uploads.get(decodeURIComponent(path.slice('/api/asset-uploads/'.length)))
      return uploaded ? json({ asset: uploaded.asset }) : reject('UPLOAD_NOT_FOUND', 404)
    }
    if (path === '/api/desktop/quotes' && method === 'POST') {
      const body = await request.json(); logged.body = body
      if (body.variantId !== variantId) return reject('INVALID_VARIANT')
      const invalid = validateParameters(body.parameters); if (invalid) return invalid
      const quote = { id: 'fixture-quote-' + ++quoteCount, exactCny: '0.01', maximumCny: '0.01', parameters: structuredClone(body.parameters) }
      quotes.set(quote.id, structuredClone(body.parameters))
      return json({ quote })
    }
    if (path === '/api/desktop/tasks' && method === 'POST') {
      const body = await request.json(); logged.body = body
      const key = request.headers.get('idempotency-key'); logged.operationKey = key
      if (!key || key.length > 200) return reject('OPERATION_KEY_REQUIRED')
      const prior = tasks.get(key)
      if (prior && !isDeepStrictEqual(prior.parameters, body.parameters)) return reject('OPERATION_KEY_REUSED', 409)
      if (!quotes.has(body.quoteId) || !isDeepStrictEqual(quotes.get(body.quoteId), body.parameters)) return reject('PARAMETERS_MISMATCH')
      const invalid = validateParameters(body.parameters); if (invalid) return invalid
      if (!prior) {
        const id = ++taskCount
        const asset = { id: 'fixture-asset-' + id }
        assets.set(asset.id, { asset, bytes: png })
        tasks.set(key, { parameters: structuredClone(body.parameters), task: { id: 'fixture-task-' + id, state: 'succeeded',
          createdAt: '2026-10-08T00:00:00.000Z', updatedAt: '2026-10-08T00:00:01.000Z', assets: [asset] } })
      }
      if (!taskLossUsed && (lostResult || (lostEditResult && body.parameters.assetIds))) { taskLossUsed = true; return failure('RESPONSE_LOST', 503) }
      return json({ task: tasks.get(key).task })
    }
    if (path.startsWith('/api/desktop/tasks/by-operation/')) {
      if (method !== 'GET') return reject('GET_REQUIRED', 405)
      const entry = tasks.get(decodeURIComponent(path.slice('/api/desktop/tasks/by-operation/'.length)))
      return entry ? json({ task: entry.task }) : reject('TASK_NOT_FOUND', 404)
    }
    if (path.startsWith('/api/desktop/tasks/')) {
      if (method !== 'GET') return reject('GET_REQUIRED', 405)
      const entry = [...tasks.values()].find(entry => entry.task.id === decodeURIComponent(path.slice('/api/desktop/tasks/'.length)))
      return entry ? json({ task: entry.task }) : reject('TASK_NOT_FOUND', 404)
    }
    if (/^\/api\/desktop\/assets\/[^/]+\/content$/.test(path)) {
      if (method !== 'GET') return reject('GET_REQUIRED', 405)
      const entry = assets.get(decodeURIComponent(path.split('/')[4]))
      return entry ? new Response(entry.bytes, { headers: { 'content-type': 'image/png' } }) : reject('ASSET_NOT_OWNED', 403)
    }
    if (path === '/api/desktop/canvas-handoff') {
      logged.body = await request.json()
      if (typeof logged.body.assetId !== 'string' || !assets.has(logged.body.assetId)) return reject('ASSET_NOT_OWNED', 403)
      return json({ path: '/canvas/fixture-board' })
    }
    return reject('FIXTURE_NOT_FOUND', 404)
  }
  async function handleNode(request, response, body) {
    try {
      const bytes = body ?? Buffer.concat(await Array.fromAsync(request))
      const result = await handle(new Request(origin + request.url, { method: request.method, headers: request.headers,
        ...(['GET', 'HEAD'].includes(request.method) ? {} : { body: bytes }) }))
      response.writeHead(result.status, Object.fromEntries(result.headers))
      response.end(Buffer.from(await result.arrayBuffer()))
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 'FIXTURE_EXCEPTION', message: error.message } }))
    }
  }
  return { origin, requests, rejections, tasks, uploads, assets, handle, handleNode }
}
