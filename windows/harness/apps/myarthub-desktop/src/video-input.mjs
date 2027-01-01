import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { astraUploadLimit, astraOriginal } from './media-files.mjs'
import { astraFileRoute, astraVideoModel } from './media-catalog.mjs'
import { siteOrigin } from './prism-site.mjs'

export { astraVideoModel }
export const geminiBodyLimit = 20_000_000
const geminiLimit = 90 * 1024 ** 2
export function astraVideoDialog(count, {model, localOnly, signal}, locale = 'zh') {
  const en = locale === 'en'
  const local = en ? 'Read locally on demand' : '本地按需读取'
  const cancel = en ? 'Cancel' : '取消'
  const info = localOnly
    ? en ? 'Original uploads require a standard Astra route and MP4 files up to 64 MiB each. Local mode shares only the requested frames and audio.'
      : localOnly + '。本地按需读取只发送模型请求的画面和音频。'
    : en ? 'Upload the original MP4 files through Prism Dock for this model to read. References expire after one hour. Local mode shares only the requested frames and audio.'
      : '通过本站上传完整 MP4，由模型直接读取。文件引用约 1 小时后过期，期间追问可复用。本地按需读取只发送模型请求的画面和音频。'
  const buttons = localOnly ? [local,cancel] : [en ? 'Upload original video' : '上传原视频',local,cancel]
  return {
    modes: localOnly ? ['client','cancel'] : ['server','client','cancel'],
    options: { type:'question', title:'Prism Dock',
      message:en ? 'How should Astra read the video?' : 'Astra 如何读取视频？',
      detail:model + ' · ' + count + (en ? ' video(s)\n' : ' 个视频\n') + info,
      buttons, defaultId:localOnly ? 1 : 0, cancelId:buttons.length-1, noLink:true, signal },
  }
}
const videoMime = new Map([['mp4','video/mp4'],['m4v','video/mp4'],['mov','video/mov'],['webm','video/webm']])

export { canReadVideo } from './media-catalog.mjs'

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

// Names safe for :streamGenerateContent are not necessarily accepted by
// the gateway's hosted Files route. Never try a second transport on failure.
export function hostedGeminiModel(id) {
  const base = id.split('@', 1)[0]
  return /^gemini-[0-9][a-z0-9.-]{0,94}$/.test(base) && !/-(image|embedding|tts|audio|robotics)(-|$)/.test(base)
}

export function videoPrefix(file) {
  const mime = videoMime.get(file.ext)
  if (!mime) throw new Error('此线路仅支持 MP4、MOV 或 WebM 视频，请转换后再试')
  return 'data:' + mime + ';base64,'
}

export async function inlineVideoUrl(file, signal) {
  return videoPrefix(file) + (await original(file, geminiLimit, signal)).toString('base64')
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
  } else if ((result.bytes !== undefined && result.bytes !== file.bytes) || !/^file-[A-Za-z0-9_-]{1,59}$/.test(id)) {
    throw new Error('站点未返回有效的视频文件编号，未自动重传')
  }
  return grant
}

// A resolver belongs to one signed-in workspace and one protocol. Only opaque
// references are kept in memory. The gateway validates the bound key and group.
function videoUploads(account, fetch, choose, gemini) {
  const origin = siteOrigin(account.origin)
  const records = new Map()
  // A local-only decision belongs to this attachment ticket, not every future turn with identical bytes.
  let local = new WeakSet()
  let grantOwner = account.credential
  let serial = Promise.resolve()
  const keyOf = (model,file) => model + ':' + file.attachmentId
  function invalidate(ids, model = astraVideoModel) {
    const invalid = new Set(ids)
    for (const [key,entry] of records) if (entry.model === model && invalid.has(entry.id)) records.delete(key)
  }

  async function upload(model, file, signal, previous) {
    const bytes = await original(file, gemini ? geminiLimit : astraUploadLimit, signal)
    const form = new FormData()
    if (!gemini) {
      form.append('purpose','user_data')
      form.append('expires_after[anchor]','created_at')
      form.append('expires_after[seconds]','3600')
    }
    form.append('file', new Blob([bytes], {type:gemini ? geminiMime(file) : 'video/mp4'}), 'video.' + (file.ext === 'm4v' ? 'mp4' : file.ext))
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
      if (!gemini && response.status === 409) throw new Error('当前线路不支持原视频上传，可重新发送并选择本地按需读取。未自动重传。')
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
      local = new WeakSet()
      grantOwner = account.credential
    }
    const checkOwner = () => {
      if (grantOwner !== account.credential) throw new Error('站点授权已更新，请重新确认视频。未自动重传。')
    }
    // A single content hash may have several display names. Check every
    // current reference before deduplication or reusing an earlier grant.
    const localOnly = !gemini && (!astraFileRoute('responses', model) ||
      files.some(file => !astraOriginal('file.' + file.ext, file.bytes) || (!file.history && !file.mp4)))
      ? '本站原片上传仅支持标准 Astra 线路及单个不超过 64 MiB 的 MP4' : undefined
    const unique = new Map(files.map(file => [file.attachmentId, file]))
    for (const [key,record] of records) if (record.until <= Date.now()) records.delete(key)
    const saved = [...unique.values()].map(file=>records.get(keyOf(model,file)))
    if (files.some(file => file.history && !records.get(keyOf(model,file))?.id)) {
      throw new Error('历史视频引用已失效，请重新添加视频。未自动重传。')
    }
    if (files.length && files.every(file=>local.has(file))) return null
    const pending = [...unique.values()].filter(file=>!records.get(keyOf(model,file))?.id)
    if (pending.length || localOnly) {
      if (gemini) {
        for (const file of pending) geminiMime(file)
      }
      const inline = gemini && canInline && pending.length === unique.size
      const inlineOnly = gemini && !hostedGeminiModel(model)
      if (inlineOnly && !inline) throw new Error('该 Gemini 线路仅支持随本次消息发送，完整请求不得超过 20 MB，请缩短片段。')
      const mode = await choose(gemini ? pending : [...unique.values()], {model,inline,inlineOnly,localOnly,signal})
      signal.throwIfAborted()
      checkOwner()
      if (inline && mode === 'inline') return null
      if (!gemini && mode === 'client') {
        for (const file of files) local.add(file)
        return null
      }
      if (inlineOnly || mode !== 'server') throw cancelled()
      if (localOnly) throw new Error(localOnly)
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
  select.hasGrant = (model,file) => {
    if (!gemini && (!astraFileRoute('responses', model) ||
        !astraOriginal(file.name ?? 'file.' + file.ext, file.bytes))) return false
    const record = records.get(keyOf(model,file))
    return grantOwner === account.credential && !!record?.id && record.until > Date.now()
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
