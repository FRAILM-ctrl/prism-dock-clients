import { fileHandleText } from '@deepseek-ai/dsh-llm'
import { canReadAudio, canReadVideo } from './media-catalog.mjs'
import { mediaKind } from './media-files.mjs'
import { geminiVideoIssue } from './video-input.mjs'

// DSH also uses the user role for injected context. One-shot inputs have no source.
function userInput(message) {
  return message.role === 'user' && (message.source === undefined || message.source?.kind === 'user')
}

/** Only durable user blocks or their trusted DSH projection can request native media. */
export async function* withAttachments(options, model, stream, request, origin = () => undefined) {
  if (!model?.publicId) { yield* stream(options); return }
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
      if (!kind) continue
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
            !['gemini','responses'].includes(model.protocol)) continue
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
    for (const [i, {content, position, history}] of pending.entries()) {
      const marker = markers?.[i]
      if (history && marker === null) continue
      if (typeof marker !== 'string' || !marker) throw new Error('媒体附件未准备完成，请重新添加。')
      content[position] = { type: 'text', text: marker }
    }
    yield* stream(input)
  } finally { await request('media-close', { token }).catch(() => {}) }
}
