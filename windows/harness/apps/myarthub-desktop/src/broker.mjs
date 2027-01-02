/** A process-private local HTTP route carries inference; only Electron owns the real desktop bearer. */
import { checkRequestSize, RequestSizeError } from './inference-limits.mjs'
import { enforceTokenBudget, InputLimitError, OutputLimitError, tokenBudget } from './request-tokens.mjs'
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createTransfer } from './transfer.mjs'
import { inferenceRoute } from './inference-route.mjs'
import { normalizedModelId } from './model-efforts.mjs'
import { networkFailure } from './network-errors.mjs'
import { isBillingSession } from './billing-session.mjs'
import { observeText } from './usage-observer.mjs'

import { checkVideoInput, MediaError, readRounds } from './media-relay.mjs'
import { VideoUploadError, uploadWireStatus } from './video-upload-error.mjs'
import { persistentHeader, persistentRequest, persistentTimeoutMs, TaskClock } from './persistent.mjs'

const deadlineMs = 1_620_000
function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// A receipt handler may queue a write or return a promise. Either kind of
// bookkeeping failure stays local, without delaying or replaying the model call.
function reportReceipt(handler, ...args) {
  if (!handler) return false
  try {
    const result = handler(...args)
    if (result?.then) void Promise.resolve(result).catch(() => {
      console.warn('Unable to finish local receipt bookkeeping')
    })
    return true
  } catch {
    return false
  }
}

/** Bind an ephemeral capability to one account generation and an immutable Prism Dock origin. */
export async function createBroker(origin, account, transport = globalThis.fetch, { onTextReceipt, onTextFinish, media, transferState, readPreview, clockFor, recordUsage } = {}) {
  const target = new URL(origin)
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && target.hostname === '127.0.0.1')) throw new Error('服务地址必须使用 HTTPS')
  if (target.pathname !== '/' || target.username || target.password || target.search || target.hash) throw new Error('服务地址不是受支持的站点源')
  const access = randomBytes(32).toString('base64url'), epoch = randomBytes(16).toString('hex')
  let revoked = false
  const requests = new Set()
  const images = new Map(), previewPaths = new Map()
  const supported = type => ['image/png', 'image/jpeg', 'image/webp'].includes(type)
  const transfer = transferState && createTransfer(transport, transferState, target, account.credential)
  const send = transfer?.send ?? transport
  const server = createServer(async (request, reply) => {
    const image = images.get(request.url)
    if (!revoked && request.method === 'GET' && image) {
      const controller = new AbortController()
      const cancel = () => controller.abort()
      reply.once('close', cancel)
      try {
        const data = image.id ? await readPreview(image.id, controller.signal) : image
        if (revoked || reply.destroyed || !supported(data.mimeType)) throw new Error('图片不可用')
        reply.writeHead(200, { 'content-type': data.mimeType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        reply.end(data.bytes)
      } catch {
        if (!reply.destroyed) { reply.writeHead(404, { 'cache-control': 'no-store' }); reply.end() }
      } finally { reply.off('close', cancel) }
      return
    }
    const authorization = typeof request.headers.authorization === 'string' && request.headers.authorization.startsWith('Bearer ')
      ? request.headers.authorization.slice(7) : request.headers['x-api-key'] ?? request.headers['x-goog-api-key']
    if (revoked || request.method !== 'POST' || request.headers.origin !== undefined ||
      !equal(String(authorization ?? ''), access) || request.headers['x-myarthub-epoch'] !== epoch) {
      reply.writeHead(403, { 'content-type': 'application/json' }); reply.end('{"error":{"code":"LOCAL_SCOPE_DENIED"}}'); return
    }
    const route = inferenceRoute(request.url)
    if (!route) { reply.writeHead(400, { 'content-type': 'application/json' }); reply.end('{"error":{"code":"DESKTOP_ROUTE_UNSUPPORTED","message":"Prism Dock 协议路径不受支持，请升级客户端"}}'); return }
    const encodedSession = request.headers['x-myarthub-conversation']
    const sessionId = typeof encodedSession === 'string' && /^[A-Za-z0-9_-]{1,1070}$/.test(encodedSession)
      ? Buffer.from(encodedSession, 'base64url').toString('utf8') : undefined
    let recorded = false, localClock, clock, keepAlive
    const abort = new AbortController(); requests.add(abort)
    const closed = () => { if (!reply.writableEnded) abort.abort() }; reply.once('close', closed)
    try {
      const chunks = []; let size = 0
      checkRequestSize(Number(request.headers['content-length']))
      for await (const chunk of request.iterator({destroyOnReturn:false})) {
        size += chunk.length
        checkRequestSize(size)
        chunks.push(chunk)
      }
      const body = Buffer.concat(chunks, size)
      chunks.length = 0
      const budget = tokenBudget(request.headers['x-prism-token-limits'])
      const headers = { authorization: `Bearer ${account.credential}`, 'content-type': 'application/json' }
      for (const name of ['anthropic-version', 'anthropic-beta', 'openai-beta']) if (typeof request.headers[name] === 'string') headers[name] = request.headers[name]
      const persistent = route.path === '/v1/responses' && request.headers[persistentHeader] === '1'
      if(persistent) {
        clock=clockFor?.(sessionId) ?? (localClock=new TaskClock(Date.now()+persistentTimeoutMs))
        clock.check()
        // Keep the local HTTP parser alive during long waits without opening
        // an upstream connection or committing a successful final status.
        keepAlive=setInterval(()=>{
          if(!reply.headersSent && !reply.destroyed)reply.writeProcessing()
        },45000)
        keepAlive.unref()
      }
      const signal=clock ? AbortSignal.any([abort.signal,clock.signal]) : abort.signal
      let prepared = body
      if (persistent) prepared = persistentRequest(body,clock.deadline)
      else if (request.headers['x-prism-thinking']) prepared = applyThinkingControl(body, route.path, request.headers['x-prism-thinking'])
      const invoke=async body=>{
      clock?.check()
      signal.throwIfAborted()
      body = enforceTokenBudget(body, route.path, budget)
      checkRequestSize(body.byteLength)
      const response = await observeText({ path: route.path, headers: request.headers, body, signal, record: recordUsage },
        () => send(new URL(route.path + route.query, target), { method: 'POST', headers,
          body, redirect: 'error',
          signal: clock ? signal : AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]) }, isBillingSession(sessionId) ? sessionId : undefined))
      const requestId = response.headers.get('x-oneapi-request-id') ?? response.headers.get('x-request-id') ?? response.headers.get('new-api-request-id')
      if (isBillingSession(sessionId) && requestId && onTextReceipt) {
        if (reportReceipt(onTextReceipt, sessionId, requestId)) recorded = true
      }
      return response
      }
      let response
      const dispatch = async (payload,videoFile) => {
        if (videoFile) headers['x-prism-video-file']=videoFile
        checkRequestSize(payload.byteLength)
        return clock ? readRounds(JSON.parse(payload),invoke,null,signal,clock) : invoke(payload)
      }
      try{
        if(request.headers['x-prism-video-file']!==undefined || request.headers['x-prism-video-model']!==undefined){
          throw new MediaError('视频文件引用必须由客户端生成。')
        }
        if(!media)checkVideoInput(prepared)
        response=media?await media.send(prepared,route.path,dispatch,signal,clock,invoke):await dispatch(prepared)
      }
      catch(e){
        if(e instanceof RequestSizeError||e instanceof InputLimitError||e instanceof OutputLimitError||(!(e instanceof MediaError)&&(!media||!body.includes('[[mah-media-')))) throw e
        // Local validation is a 400. A failed Files request has its own status;
        // never derive one from an arbitrary error or copy a gateway body.
        const upload = e instanceof VideoUploadError
        const error = upload ? e.brokerError()
          : {code:'MEDIA_INPUT_ERROR',message:/[\u4e00-\u9fff]/u.test(e.message)?e.message:'媒体请求失败，请检查连接及附件'}
        if (e.name === 'AbortError') error.type = 'media_cancelled'
        reply.writeHead(uploadWireStatus(error.status) ?? 400,{'content-type':'application/json','cache-control':'no-store'})
        reply.end(JSON.stringify({error}))
        return
      }
      const forwarded = { 'cache-control': 'no-store' }
      for (const name of ['content-type', 'x-request-id', 'x-oneapi-request-id', 'new-api-request-id', 'request-id', 'retry-after']) { const value = response.headers.get(name); if (value) forwarded[name] = value }
      reply.writeHead(response.status, forwarded)
      if (response.body) await pipeline(Readable.fromWeb(response.body), reply)
      else reply.end()
    } catch (error) {
      if (clock?.signal.aborted && !reply.headersSent) {
        reply.writeHead(400,{'content-type':'application/json'})
        reply.end(JSON.stringify({error:{message:clock.signal.reason.message}}))
        return
      }
      if (error instanceof OutputLimitError && !reply.headersSent) {
        reply.writeHead(400, { 'content-type': 'application/json' })
        reply.end(JSON.stringify({ error: { code: 'invalid_request_error', message: error.message } }))
        return
      }
      if (error instanceof InputLimitError && !reply.headersSent) {
        reply.writeHead(400, { 'content-type': 'application/json' })
        reply.end(JSON.stringify({ error: { code: 'context_length_exceeded', message: error.message + ' (context window exceeded)' } }))
        return
      }
      if (error instanceof RequestSizeError && !reply.headersSent) {
        request.resume()
        reply.writeHead(413, { 'content-type': 'application/json' })
        reply.end(JSON.stringify({error:{code:'REQUEST_TOO_LARGE',message:error.message}}))
        return
      }
      if (reply.headersSent) reply.destroy(); else { reply.writeHead(502, { 'content-type': 'application/json' }); reply.end(JSON.stringify({error:{code:'DESKTOP_TRANSPORT_ERROR',message:networkFailure(error).message}})) }
    } finally {
      clearInterval(keepAlive)
      localClock?.stop()
      requests.delete(abort)
      reply.off('close', closed)
      if (recorded) reportReceipt(onTextFinish, sessionId)
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  return {
    origin: `http://127.0.0.1:${address.port}`, access, epoch,
    previewUrl(id, value) {
      if (revoked || !readPreview || typeof id !== 'string' || !id) throw new Error('预览不可用')
      if (value) {
        if (!supported(value.mimeType)) throw new Error('图片格式不支持')
        readPreview.remember(id, value)
      }
      if (!previewPaths.has(id)) {
        const path = '/assets/' + randomBytes(24).toString('hex')
        images.set(path, { id })
        previewPaths.set(id, path)
      }
      return 'http://127.0.0.1:' + address.port + previewPaths.get(id)
    },
    addImage(bytes, mimeType) {
      if (revoked || !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) throw new Error('图片格式不支持')
      const path = '/assets/' + randomBytes(24).toString('hex'); images.set(path, { bytes, mimeType })
      return `http://127.0.0.1:${address.port}${path}`
    },
    async close() { revoked = true; transfer?.close(); images.clear(); previewPaths.clear(); for (const abort of requests) abort.abort(); await new Promise(resolve => server.close(resolve)) },
  }
}

// Remove SDK defaults, not user content or unrelated generation settings.
function clearThinking(data) {
  delete data.reasoning_effort
  if (data.reasoning && typeof data.reasoning === 'object') {
    delete data.reasoning.effort
    if (data.reasoning.summary === 'auto') delete data.reasoning.summary
    if (!Object.keys(data.reasoning).length) delete data.reasoning
  }
  if (data.generationConfig) {
    delete data.generationConfig.thinkingConfig
    if (!Object.keys(data.generationConfig).length) delete data.generationConfig
  }
  if (data.output_config && typeof data.output_config === 'object') {
    delete data.output_config.effort
    if (!Object.keys(data.output_config).length) delete data.output_config
  }
  delete data.thinking
  delete data.enable_thinking
}

// This header only travels over the private loopback. Keep the public model
// and endpoint intact: the gateway uses both to route and bill the request.
export function applyThinkingControl(body, path, control) {
  const data = JSON.parse(body)
  clearThinking(data)
  if (control === 'implicit') return Buffer.from(JSON.stringify(data))
  const model = normalizedModelId(data.model ?? '')
  if (control === 'enabled' || control === 'disabled') {
    const enabled = control === 'enabled'
    if (path === '/v1/responses') {
      data.reasoning = { ...data.reasoning, effort: enabled ? 'high' : 'none' }
    } else if (path.startsWith('/v1beta/')) {
      data.generationConfig ??= {}
      data.generationConfig.thinkingConfig = { thinkingBudget: enabled ? -1 : 0 }
    } else if (path === '/v1/messages' || /^(?:minimax-m3$|mimo-|deepseek-|glm-)/.test(model)) {
      data.thinking = { type: enabled && model === 'minimax-m3' ? 'adaptive' : control }
    } else {
      data.reasoning_effort = enabled ? 'high' : 'none'
    }
  } else if (path.startsWith('/v1beta/') && /^(minimal|low|medium|high|xhigh)$/.test(control)) {
    // The pinned SDK otherwise sends the same dynamic budget for every
    // non-versioned name (notably gemini-helium).
    data.generationConfig ??= {}
    data.generationConfig.thinkingConfig = { includeThoughts: true, thinkingLevel: control.toUpperCase() }
  } else if (path === '/v1/messages' && /^(low|medium|high|xhigh|max)$/.test(control)) {
    if (model.startsWith('claude-')) {
      // Keep presets distinct even on smaller routes where the SDK's medium
      // and high presets would otherwise tie.
      const ratio = { low: 0.2, medium: 0.5, high: 0.8 }[control]
      if (!ratio || !Number.isSafeInteger(data.max_tokens)) throw new Error('Invalid thinking budget')
      if (data.max_tokens <= 1024) throw new OutputLimitError()
      data.thinking = { type: 'enabled', budget_tokens: Math.max(1024, Math.floor(data.max_tokens * ratio)) }
      if (model.startsWith('claude-opus-')) data.output_config = { ...data.output_config, effort: control }
    } else {
      data.output_config = { ...data.output_config, effort: control }
      if (model.startsWith('minimax-')) data.thinking = { type: 'adaptive' }
    }
  } else throw new Error('Invalid thinking control')
  return Buffer.from(JSON.stringify(data))
}
