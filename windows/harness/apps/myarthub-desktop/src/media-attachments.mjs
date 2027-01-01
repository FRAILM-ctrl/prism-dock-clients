import { fileHandleText } from '@deepseek-ai/dsh-llm'
import { canReadVideo, geminiVideoIssue } from './video-input.mjs'

// DSH also uses the user role for injected context. One-shot inputs have no source.
function userInput(message) {
  return message.role === 'user' && (message.source === undefined || message.source?.kind === 'user')
}

/** Attach only durable file blocks from user messages. Never interpret a user string as a path. */
export async function* withAttachments(options, model, stream, request, origin = () => undefined) {
  const audio = model?.capabilities?.audio === true
  const video = canReadVideo(model)
  if ((!audio && !video) || model.protocol === 'messages') { yield* stream(options); return }

  const current = options.messages.findLastIndex(userInput)
  const pending = []
  const messages = options.messages.map((message, index) => {
    if (!userInput(message) || !Array.isArray(message.content)) return message
    let content
    for (const [position, block] of message.content.entries()) {
      const ref = block.type === 'file' ? block.attachment : origin(block)
      if (!ref) continue
      const clip = video && /\.(webm|mp4|mov|mkv)$/i.exec(ref.name)
      if (!clip && !(audio && /\.(wav|mp3|ogg|m4a|flac|webm)$/i.test(ref.name))) continue
      const issue = clip && model.protocol === 'gemini' && geminiVideoIssue(clip[1].toLowerCase(), ref.bytes)
      if (issue) {
        if (index === current) throw new Error(issue)
        // Preserve DSH's projected handle and read path. Only raw file blocks need a handle.
        if (block.type === 'file') {
          content ??= message.content.slice()
          content[position] = { type: 'text', text: fileHandleText(ref, undefined) }
        }
        continue
      }
      content ??= message.content.slice()
      pending.push({ref, content, position})
    }
    return content ? {...message, content} : message
  })
  const input = {...options, messages}
  if (!pending.length) { yield* stream(input); return }
  const refs = pending.map(item => item.ref)
  const { markers, token } = await request('media-open', { refs, model: model.publicId, protocol: model.protocol, audio, video })
  try {
    for (const [i, {content, position}] of pending.entries()) {
      if (markers[i]) content[position] = { type: 'text', text: markers[i] }
    }
    yield* stream(input)
  } finally { await request('media-close', { token }).catch(() => {}) }
}
