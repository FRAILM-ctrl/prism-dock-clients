import { fileHandleText } from '@deepseek-ai/dsh-llm'
import { canReadAudio, canReadVideo, isGptVideoModel } from './media-catalog.mjs'
import { mediaKind, mediaMarker } from './media-files.mjs'
import { geminiVideoIssue } from './video-input.mjs'
import { errorStatus, legacyVideoUploadReason, localMediaError, videoUploadFailure } from './video-upload-error.mjs'

// DSH also uses the user role for injected context. One-shot inputs have no source.
function userInput(message) {
  return message.role === 'user' && (message.source === undefined || message.source?.kind === 'user')
}

// The normal DSH retry loop recreates the adapter call and its media ticket.
// A transport error does not prove the first upload was never accepted.
const retryableMedia = new Set(['TRANSPORT','TIMEOUT','RATE_LIMIT','SERVER','EMPTY_RESPONSE','INVALID_TOOL_ARGUMENTS'])
function mediaFailure(failure, video, message, envelope) {
  const reported = errorStatus(failure.status) ?? errorStatus(Number(
    /^(?:[\w.-]+ )?API error \(([45]\d{2})\):/i.exec(message)?.[1] ?? /^HTTP ([45]\d{2})\b/i.exec(message)?.[1]))
  // A media probe may identify a real video track even if the OS labeled
  // the MP4 as audio. The Files envelope is definitive, unlike a draft MIME.
  if (envelope?.type === 'video_upload_error') return videoUploadFailure(envelope, reported)
  // Older loopback builds wrapped Files errors in a local HTTP 400.
  const legacy = video && (reported === 400 || reported === undefined) && envelope?.type === undefined &&
    typeof envelope?.message === 'string' && /^(?:整片上传未完成|视频上传结果未知|站点未返回有效的视频文件编号|当前线路不支持原视频上传|站点返回的 Gemini 视频引用无效)/u.test(envelope.message)
  const status = legacy ? errorStatus(Number(/^整片上传未完成（HTTP ([45]\d{2})），/u.exec(envelope.message)?.[1])) : reported
  // Only carry a status/code across, not provider bodies, data URLs, or file paths.
  const safe = (code, reason) => status ? {code, status, message:reason + ' (HTTP ' + status + ')'} : {code, message:reason}
  if (video && /invalid video_url content|cannot unmarshal string into Go value of type v2\.VideoContent/i.test(message)) {
    return safe('MEDIA_VIDEO_FORMAT', 'video_url: 当前线路拒绝视频字段格式，未自动重传。')
  }
  if (legacy) {
    return safe('MEDIA_VIDEO_UPLOAD', legacyVideoUploadReason(envelope.message) ?? '未确认原视频上传成功，未自动重传或改用本地读取。')
  }
  if (retryableMedia.has(failure.code)) return safe('MEDIA_TRANSFER_STOPPED', failure.code)
  return failure
}

/** Only durable user blocks or their trusted DSH projection can request native media. */
export async function* withAttachments(options, model, stream, request, origin = () => undefined) {
  if (!model?.publicId) {
    const current = options.messages.findLast(userInput)?.content
    if (options.purpose == null && Array.isArray(current) && current.some(block => {
      const ref = block.type === 'file' ? block.attachment : origin(block)
      return ref && (mediaKind(ref.name,ref.mimeType) === 'video' || /^video\//i.test(ref.mimeType))
    })) throw new Error('无法确认视频模型，请重新选择线路。')
    yield* stream(options)
    return
  }
  const audio = canReadAudio(model)
  const video = canReadVideo(model)
  const current = options.messages.findLastIndex(userInput)
  const pending = []
  const messages = options.messages.map((message, index) => {
    if (!userInput(message) || !Array.isArray(message.content)) return message
    const history = index !== current
    let content
    for (const [position, block] of message.content.entries()) {
      const ref = block.type === 'file' ? block.attachment : origin(block)
      const kind = ref && mediaKind(ref.name, ref.mimeType)
      if (!kind) {
        if (!history && options.purpose == null && isGptVideoModel(model.publicId) && /^video\//i.test(ref?.mimeType)) {
          throw new Error('无法识别视频附件，请转换为支持的格式后重新添加。')
        }
        continue
      }
      const ext = ref.name.split('.').at(-1).toLowerCase()
      // MP4 and WebM can contain audio only. The main process checks actual tracks.
      const usable = (kind === 'audio' ? audio : video) || ((audio || video) && ['mp4','webm'].includes(ext))
      const issue = kind === 'video' && model.protocol === 'gemini' && geminiVideoIssue(ext, ref.bytes)
      content ??= message.content.slice()
      if (history || options.purpose != null) {
        if (block.type === 'file') content[position] = {type:'text', text:fileHandleText(ref, undefined)}
        // At most reuse a same-model, already granted video. Never upload old
        // media from another route, a generated title, or a compaction call.
        if (options.purpose != null || kind !== 'video' || !video || issue ||
            model.protocol !== 'gemini') continue
      } else {
        if (!usable) throw new Error('当前模型不支持' + (kind === 'audio' ? '音频' : '视频') + '输入，请切换模型或移除附件。')
        if (issue) throw new Error(issue)
      }
      pending.push({ref, content, position, history})
    }
    return content ? {...message, content} : message
  })
  const input = {...options, messages}
  if (!pending.length) { yield* stream(input); return }
  const { markers, token } = await request('media-open', {
    refs: pending.map(item => item.ref), history: pending.map(item => item.history),
    model: model.publicId, protocol: model.protocol, audio, video,
  })
  try {
    // GPT has no historical grants. Only this turn's exact relay markers may
    // replace the attachments, never a stale file ID or a text placeholder.
    if (isGptVideoModel(model.publicId) && pending.some(({ref}) =>
      mediaKind(ref.name,ref.mimeType) === 'video' || /\.(?:mp4|webm)$/i.test(ref.name))) {
      if (typeof token !== 'string' || !/^[a-f0-9]{36}$/.test(token) ||
          !Array.isArray(markers) || markers.length !== pending.length ||
          pending.some((_,i) => markers[i] !== mediaMarker(token,i))) {
        throw new Error('视频附件授权无效，请重新添加。')
      }
    }
    for (const [i, {content, position, history}] of pending.entries()) {
      const marker = markers?.[i]
      if (history && marker === null) continue
      if (typeof marker !== 'string' || !marker) throw new Error('媒体附件未准备完成，请重新添加。')
      content[position] = { type: 'text', text: marker }
    }
    // Do not change retry policy for text turns that only reference history.
    const currentMedia = pending.filter(item => !item.history)
    if (!currentMedia.length) { yield* stream(input); return }
    const hasVideo = currentMedia.some(({ref}) => mediaKind(ref.name, ref.mimeType) === 'video')
    for await (const chunk of stream(input)) {
      if (chunk.type !== 'finish' || chunk.reason?.kind !== 'error') { yield chunk; continue }
      const original = chunk.reason.failure
      if (!original) { yield chunk; continue }
      const message = typeof original.message === 'string' ? original.message : ''
      const envelope = message.includes('MEDIA_INPUT_ERROR') ? localMediaError(message) : undefined
      if (envelope?.type === 'media_cancelled') {
        yield {...chunk, reason:{kind:'aborted', failure:{code:'ABORTED', message:'媒体发送已取消'}}}
        continue
      }
      const failure = mediaFailure(original, hasVideo, message, envelope)
      yield failure === chunk.reason.failure ? chunk : { ...chunk, reason: { ...chunk.reason, failure } }
    }
  } finally { await request('media-close', { token }).catch(() => {}) }
}
