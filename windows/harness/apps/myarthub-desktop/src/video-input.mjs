import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { siteOrigin } from './prism-site.mjs'

export const astraVideoModel = 'gpt-6.3-astra'
export const geminiBodyLimit = 20_000_000
const geminiLimit = 90 * 1024 ** 2
const hostedLimit = 64 * 1024 ** 2
const videoMime = new Map([['mp4','video/mp4'],['mov','video/mov'],['webm','video/webm']])

export function canReadVideo(model) {
  if (!model || model.capabilities?.video === false) return false
  const base = model.publicId?.split('@', 1)[0]
  if (model.protocol === 'responses') return base === astraVideoModel || model.capabilities?.video === true
  if (model.protocol !== 'gemini') return false
  return model.capabilities?.video === true || (/^gemini-[0-9]/i.test(base) &&
    !/(?:^|-)(?:image|embedding|tts|audio|robotics)(?:-|$)/i.test(base))
}

// Recheck the exact bytes that leave the machine, not just the prior ffprobe input.
async function original(file, limit, signal) {
  if (file.bytes > limit) throw new Error('视频超过上传限制，请缩短片段或使用本地按需读取')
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

export function geminiMime(file) {
  const issue = geminiVideoIssue(file.ext, file.bytes)
  if (issue) throw new Error(issue)
  return videoMime.get(file.ext)
}

export async function geminiVideo(file, signal) {
  const mimeType = geminiMime(file)
  const bytes = await original(file, Math.floor(geminiBodyLimit / 4) * 3, signal)
  return {inlineData:{mimeType, data:bytes.toString('base64')}}
}

const cancelled = () => new DOMException('已取消发送视频', 'AbortError')

function verifyGrant(result, file, gemini) {
  const id = result?.id
  const now = Date.now()
  if (typeof id !== 'string' || !Number.isSafeInteger(result.expires_at) || result.expires_at * 1000 <= now + 30000) {
    throw new Error('站点未返回有效的视频文件编号或到期时间，未自动重传')
  }
  const grant = {id, until:Math.min(now + 3600000, result.expires_at * 1000) - 30000}
  if (gemini) {
    const {fileUri, mimeType} = result.fileData ?? {}
    const url = typeof fileUri === 'string' && URL.canParse(fileUri) ? new URL(fileUri) : null
    if (!/^files\/[a-zA-Z0-9_-]{1,128}$/.test(id) || mimeType !== geminiMime(file) ||
        !url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !url.pathname.endsWith('/v1beta/' + id) || (result.bytes !== undefined && result.bytes !== file.bytes)) {
      throw new Error('站点返回的 Gemini 视频引用无效，未自动重传')
    }
    grant.fileData = {mimeType, fileUri}
  } else if (!/^file-[A-Za-z0-9_-]{1,59}$/.test(id)) {
    throw new Error('站点未返回有效的视频文件编号，未自动重传')
  }
  return grant
}

// A resolver belongs to one signed-in workspace and one protocol. Only opaque
// references are kept in memory. The gateway validates the bound key and group.
function videoUploads(account, fetch, choose, gemini) {
  const origin = siteOrigin(account.origin)
  const records = new Map()
  let grantOwner = account.credential
  let serial = Promise.resolve()
  const keyOf = (model,file) => model + ':' + file.attachmentId
  function invalidate(ids, model = astraVideoModel) {
    const invalid = new Set(ids)
    for (const [key,entry] of records) if (entry.model === model && invalid.has(entry.id)) records.delete(key)
  }

  async function upload(model, file, signal, previous) {
    const bytes = await original(file, gemini ? geminiLimit : hostedLimit, signal)
    const form = new FormData()
    if (!gemini) {
      form.append('purpose','user_data')
      form.append('expires_after[anchor]','created_at')
      form.append('expires_after[seconds]','3600')
    }
    form.append('file', new Blob([bytes], {type:gemini ? geminiMime(file) : 'video/mp4'}), 'video.' + file.ext)
    signal.throwIfAborted()
    const timeout = AbortSignal.timeout(180000)
    const response = await fetch(origin + '/v1/files', {
      method:'POST', redirect:'error', signal:AbortSignal.any([signal, timeout]),
      headers:{authorization:'Bearer ' + account.credential, 'x-prism-video-model':model,
        ...(previous ? {'x-prism-video-file':previous} : {})}, body:form,
    }).catch(error => {
      if (signal.aborted || (error?.name === 'AbortError' && !timeout.aborted)) throw cancelled()
      throw new Error('视频上传结果未知，未自动重传。请检查网络。')
    })
    signal.throwIfAborted()
    if (!response.ok) {
      await response.body?.cancel()
      if (response.siteAuthorizationMessage) throw new Error(response.siteAuthorizationMessage)
      if (previous && response.headers.get('x-prism-video-invalid') === '1') {
        invalidate([previous], model)
        throw new Error('先前的视频引用已失效，请重新确认。未自动重传。')
      }
      throw new Error('整片上传未完成（HTTP ' + response.status + '），请检查站点支持。未自动重传。')
    }
    const result = await response.json().catch(()=>null)
    signal.throwIfAborted()
    return {...verifyGrant(result, file, gemini), model}
  }

  async function resolve(files, signal, model, canInline) {
    signal.throwIfAborted()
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
    if (saved.every(item=>item?.local)) return null
    const pending = [...unique.values()].filter(file=>!records.get(keyOf(model,file))?.id)
    if (pending.length) {
      if (gemini) {
        for (const file of pending) geminiMime(file)
      } else if ([...unique.values()].some(file=>file.ext !== 'mp4' || file.bytes > hostedLimit)) return null
      const inline = gemini && canInline && pending.length === unique.size
      const mode = await choose(gemini ? pending : [...unique.values()], {model,inline,signal})
      signal.throwIfAborted()
      checkOwner()
      if (inline && mode === 'inline') return null
      if (!gemini && mode === 'client') {
        for (const file of unique.values()) records.set(keyOf(model,file),{local:true,until:Date.now()+3600000})
        return null
      }
      if (mode !== 'server') throw cancelled()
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
      grants.set(hash,gemini ? grant : grant.id)
    }
    for (const file of unique.values()) if (!(records.get(keyOf(model,file))?.until > Date.now())) {
      throw new Error('视频引用已失效，请重新确认。未自动重传。')
    }
    return grants
  }
  // Serialize pending grants so concurrent turns cannot double-upload the same file.
  const select = (files, signal, model = astraVideoModel, canInline = false) => {
    const next = serial.then(()=>resolve(files,signal,model,canInline)).catch(error=>{
      if (signal.aborted) throw cancelled()
      throw error
    })
    serial = next.catch(()=>{})
    return next
  }
  select.invalidate = invalidate
  return select
}

export function astraUploads(account, fetch, choose) {
  return videoUploads(account, fetch, choose, false)
}

export function geminiUploads(account, fetch, choose) {
  return videoUploads(account, fetch, choose, true)
}
