import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { astraVideoModel, hostedGeminiModel, videoProtocolAllowed } from './media-catalog.mjs'
import { siteOrigin } from './prism-site.mjs'
import { needsUploadDiagnostic, uploadReason, VideoUploadError } from './video-upload-error.mjs'

export { astraVideoModel, hostedGeminiModel }
export const geminiBodyLimit = 20_000_000
const geminiLimit = 90 * 1024 ** 2
/** Closing the native prompt or pressing Enter cancels the whole turn. */
export function astraVideoDialog(count, {model, signal}, locale = 'zh') {
  const en = locale === 'en'
  const info = en
    ? 'The video stays on this computer. The model can request metadata, frames and audio from specific intervals for this turn.'
    : '视频原文件保留在本机。本轮只会发送模型请求的视频信息、指定时段的画面和音频。'
  return {
    modes: ['client','cancel'],
    options: { type:'question', title:'Prism Dock',
      message:en ? 'Allow on-demand video reading?' : '允许本轮按需读取视频吗？',
      detail:model + ' · ' + count + (en ? ' video(s)\n' : ' 个视频\n') + info,
      buttons:en ? ['Read locally on demand','Cancel'] : ['本地按需读取','取消'],
      defaultId:1, cancelId:1, noLink:true, signal },
  }
}
/** State which parts of the video were absent from the model request. */
export function videoReadNotice(result,locale='zh') {
  if(!result)return ''
  const en=locale==='en'
  const messages={
    unread: en ? 'The model did not request video frames or audio.' : '模型未请求视频画面或音轨。',
    metadata: en ? 'The model requested only video metadata.' : '模型只请求了视频信息，未请求画面或音轨。',
    empty: en ? 'No frames or audio from the video were sent.' : '本次未能提供视频画面或音轨。',
  }
  return result.model+' · '+messages[result.videoResult]
}

const videoMime = new Map([['mp4','video/mp4'],['m4v','video/mp4'],['mov','video/mov'],['webm','video/webm']])

export { canReadVideo } from './media-catalog.mjs'

// Recheck the exact bytes that leave the machine, not just the prior ffprobe input.
async function original(file, limit, signal) {
  if (file.bytes > limit) throw new Error('视频超过上传限制，请缩短片段')
  const chunks = [], hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(file.path,{signal})) {
    size += chunk.length
    if (size > file.bytes || size > limit) throw new Error('视频大小已变更，请重新添加')
    hash.update(chunk)
    chunks.push(chunk)
  }
  if (size !== file.bytes || 'sha256:' + hash.digest('hex') !== file.attachmentId) throw new Error('视频已变更，请重新添加')
  return Buffer.concat(chunks, size)
}

export function geminiVideoIssue(ext, bytes) {
  if (!videoMime.has(ext)) return 'Gemini 原生视频请选择 MP4、MOV 或 WebM 文件'
  if (bytes > geminiLimit) return 'Gemini 单个视频不能超过 90 MiB，请缩短片段'
}

function originalVideoMime(file) {
  const mime = videoMime.get(file.container)
  if (!mime) throw new Error('无法确认支持的视频容器或编码，请转换为 MP4、MOV 或 WebM 后重试')
  return mime
}

export function geminiMime(file) {
  const issue = geminiVideoIssue(file.ext, file.bytes)
  if (issue) throw new Error(issue)
  // History only reserves space until the verified grant replaces inlineData.
  if (file.history) return videoMime.get(file.ext)
  return originalVideoMime(file)
}

export async function geminiVideo(file, signal) {
  const mimeType = geminiMime(file)
  const bytes = await original(file, Math.floor(geminiBodyLimit / 4) * 3, signal)
  return {inlineData:{mimeType, data:bytes.toString('base64')}}
}

export function videoPrefix(file) {
  if (!videoMime.has(file.ext)) throw new Error('此线路仅支持 MP4、MOV 或 WebM 视频，请转换后再试')
  return 'data:' + originalVideoMime(file) + ';base64,'
}

export async function inlineVideoUrl(file, signal) {
  return videoPrefix(file) + (await original(file, geminiLimit, signal)).toString('base64')
}

const cancelled = () => new DOMException('已取消发送视频', 'AbortError')

function verifyGrant(result, file) {
  const id = result?.id
  const now = Date.now()
  if (typeof id !== 'string' || !Number.isSafeInteger(result.expires_at) || result.expires_at * 1000 <= now + 30000) {
    throw new VideoUploadError(undefined, 'receipt')
  }
  const grant = {id, until:Math.min(now + 3600000, result.expires_at * 1000) - 30000}
  const {fileUri, mimeType} = result.fileData ?? {}
  const url = typeof fileUri === 'string' && URL.canParse(fileUri) ? new URL(fileUri) : null
  if (!/^files\/[a-zA-Z0-9_-]{1,128}$/.test(id) || mimeType !== geminiMime(file) ||
      !url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      !url.pathname.endsWith('/v1beta/' + id) || (result.bytes !== undefined && result.bytes !== file.bytes)) {
    throw new VideoUploadError(undefined, 'receipt')
  }
  grant.fileData = {mimeType, fileUri}
  return grant
}

async function uploadIssue(response, signal) {
  const limit = 4096
  // The body is optional evidence. Never let another reader hide the status.
  if (response.body?.locked) return
  if (!needsUploadDiagnostic(response.status) || !response.body || response.siteAuthorizationMessage ||
      response.headers.get('x-prism-video-invalid') === '1' || Number(response.headers.get('content-length')) > limit ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => {})
    return
  }
  const reader = response.body.getReader()
  const stop = () => { void reader.cancel().catch(() => {}) }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1000)])
  deadline.addEventListener('abort', stop, { once:true })
  try {
    const data = Buffer.alloc(limit)
    let bytes = 0
    while (!deadline.aborted) {
      const {done, value} = await reader.read()
      if (done) break
      if (bytes + value.byteLength > limit) return
      data.set(value, bytes)
      bytes += value.byteLength
    }
    if (deadline.aborted) return
    const error = JSON.parse(data.toString('utf8', 0, bytes))?.error
    return uploadReason(response.status, error)
  } catch {
    // A broken error stream or invalid JSON cannot change the HTTP status.
    return undefined
  } finally {
    deadline.removeEventListener('abort', stop)
    stop()
  }
}

// A resolver belongs to one signed-in workspace and one protocol. Only opaque
// references are kept in memory. The gateway validates the bound key and group.
export function geminiUploads(account, fetch, choose) {
  const origin = siteOrigin(account.origin)
  const records = new Map()
  let grantOwner = account.credential
  let serial = Promise.resolve()
  const keyOf = (model,file) => model + ':' + file.attachmentId
  function invalidate(ids, model) {
    const invalid = new Set(ids)
    for (const [key,entry] of records) if (entry.model === model && invalid.has(entry.id)) records.delete(key)
  }

  async function upload(model, file, signal, previous) {
    const bytes = await original(file, geminiLimit, signal)
    const form = new FormData()
    form.append('file', new Blob([bytes], {type:geminiMime(file)}), 'video.' + file.container)
    signal.throwIfAborted()
    const timeout = AbortSignal.timeout(180000)
    const response = await fetch(origin + '/v1/files', {
      method:'POST', redirect:'error', signal:AbortSignal.any([signal, timeout]),
      headers:{authorization:'Bearer ' + account.credential, 'x-prism-video-model':model,
        ...(previous ? {'x-prism-video-file':previous} : {})}, body:form,
    }).catch(error => {
      if (signal.aborted) throw cancelled()
      if (timeout.aborted || error?.name === 'TimeoutError' || error?.kind === 'timeout') throw new VideoUploadError(undefined, 'timeout')
      if (error?.name === 'AbortError' || error?.kind === 'cancelled') throw cancelled()
      if (error?.kind === 'proxy-auth') throw new VideoUploadError(undefined, 'proxy')
      throw new VideoUploadError(undefined, 'offline')
    })
    signal.throwIfAborted()
    if (!response.ok) {
      const issue = await uploadIssue(response, signal)
      signal.throwIfAborted()
      if (response.siteAuthorizationMessage) {
        throw new VideoUploadError(response.siteAuthorizationPreflight ? undefined : response.status, 'auth')
      }
      if (previous && response.headers.get('x-prism-video-invalid') === '1') {
        invalidate([previous], model)
        throw new VideoUploadError(response.status, 'expired')
      }
      throw new VideoUploadError(response.status, issue)
    }
    const result = await response.json().catch(()=>null)
    signal.throwIfAborted()
    return {...verifyGrant(result, file), model}
  }

  async function resolve(files, signal, model, canInline) {
    signal.throwIfAborted()
    if (!videoProtocolAllowed('gemini', model)) throw new Error('该模型不支持 Gemini 视频发送方式')
    if (grantOwner !== account.credential) {
      records.clear()
      grantOwner = account.credential
    }
    const checkOwner = () => {
      if (grantOwner !== account.credential) throw new Error('站点授权已更新，请重新确认视频。未自动重传。')
    }
    const unique = new Map(files.map(file => [file.attachmentId, file]))
    for (const [key,record] of records) if (record.until <= Date.now()) records.delete(key)
    const saved = [...unique.values()].map(file=>records.get(keyOf(model,file)))
    if (files.some(file => file.history && !records.get(keyOf(model,file))?.id)) {
      throw new Error('历史视频引用已失效，请重新添加视频。未自动重传。')
    }
    const pending = [...unique.values()].filter(file=>!records.get(keyOf(model,file))?.id)
    if (pending.length) {
      for (const file of pending) geminiMime(file)
      const inline = canInline && pending.length === unique.size
      const inlineOnly = !hostedGeminiModel(model)
      if (inlineOnly && !inline) throw new Error('该 Gemini 线路仅支持随本次消息发送，完整请求不得超过 20 MB，请缩短片段。')
      const mode = await choose(pending, {model,inline,inlineOnly,signal})
      signal.throwIfAborted()
      checkOwner()
      if (inline && mode === 'inline') return null
      if (inlineOnly || mode !== 'server') throw cancelled()
    }
    let previous = saved.find(item=>item?.id)?.id
    const grants = new Map()
    for (const [hash,file] of unique) {
      const key = keyOf(model,file)
      if (!records.get(key)?.id) {
        const uploaded = await upload(model,file,signal,previous)
        checkOwner()
        records.set(key, uploaded)
      }
      const grant = records.get(key)
      previous ??= grant.id
      grants.set(hash,grant)
    }
    for (const file of unique.values()) if (!(records.get(keyOf(model,file))?.until > Date.now())) {
      throw new Error('视频引用已失效，请重新确认。未自动重传。')
    }
    return grants
  }
  // Serialize pending grants so concurrent turns cannot double-upload the same file.
  const select = (files, signal, model, canInline = false) => {
    const next = serial.then(()=>resolve(files,signal,model,canInline)).catch(error=>{
      if (signal.aborted) throw cancelled()
      throw error
    })
    serial = next.catch(()=>{})
    return next
  }
  select.hasGrant = (model,file) => {
    if (!hostedGeminiModel(model)) return false
    const record = records.get(keyOf(model,file))
    return grantOwner === account.credential && !!record?.id && record.until > Date.now()
  }
  select.invalidate = invalidate
  return select
}
