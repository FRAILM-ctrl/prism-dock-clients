/** Image selectors resolve only against the original DSH message and attachment services. */

/** Freeze one edit reference from actual user messages, without reading model locations.
 * @param args Tool JSON selectors.
 * @param messages Current session.deriveMessages() result.
 * @returns An asset selector, frozen attachment selector, or undefined for generation.
 */
export function resolveImageSource(args, messages) {
  if (['url', 'path', 'data', 'base64', 'images', 'source'].some(key => args[key] !== undefined)) throw new Error('图片来源必须来自原对话，不能使用模型提供的位置或字节')
  const operation = args.operation ?? 'generate'
  if (!['generate', 'edit'].includes(operation)) throw new Error('图片操作无效')
  if (args.assetId !== undefined && args.imageIndex !== undefined) throw new Error('assetId 和 imageIndex 互斥')
  if (operation === 'generate') {
    if (args.assetId !== undefined || args.imageIndex !== undefined) throw new Error('图片来源选择器仅用于编辑')
    return undefined
  }
  if (args.assetId !== undefined) {
    if (typeof args.assetId !== 'string' || !args.assetId || args.assetId.length > 200) throw new Error('图片素材标识无效')
    return { kind: 'asset', assetId: args.assetId }
  }
  const message = messages.findLast(message => message.role === 'user' && message.source?.kind === 'user' && Array.isArray(message.content) && message.content.some(block => block.type === 'image'))
  if (!message) throw new Error('当前对话没有可编辑的用户图片；压缩移除的附件请重新上传')
  const images = message.content.filter(block => block.type === 'image')
  const index = args.imageIndex ?? (images.length === 1 ? 1 : undefined)
  if (!Number.isSafeInteger(index) || index < 1 || index > images.length) throw new Error('请提供有效的 one-based imageIndex；多张图片必须明确选择')
  return Object.freeze({ kind: 'attachment', messageId: String(message.id), imageIndex: index, ref: Object.freeze(structuredClone(images[index - 1].attachment)) })
}

/** Freeze ordered references and an optional mask from the current conversation.
 * @param args Tool JSON containing references, mask or legacy single-image selectors.
 * @param messages Current session.deriveMessages() result.
 * @returns Up to ten reference selectors and an optional separate mask selector.
 */
export function resolveImageSources(args, messages) {
  if (['url', 'path', 'data', 'base64', 'images', 'source'].some(key => args[key] !== undefined)) throw new Error('图片来源必须来自原对话，不能使用模型提供的位置或字节')
  const operation = args.operation ?? 'generate'
  if (!['generate', 'edit'].includes(operation)) throw new Error('图片操作无效')
  if (args.references !== undefined && (args.assetId !== undefined || args.imageIndex !== undefined)) throw new Error('references 与旧图片选择器互斥')
  let references
  if (args.references !== undefined) {
    if (!Array.isArray(args.references) || args.references.length > 10) throw new Error('最多支持 10 张参考图')
    references = args.references.map(selector => resolveSelector(selector, messages))
  } else {
    const selected = resolveImageSource(args, messages)
    references = selected ? [selected] : []
  }
  if ((operation === 'edit' || args.mask !== undefined) && !references.length) throw new Error('图片编辑或蒙版需要至少一张参考图')
  return { references, ...(args.mask === undefined ? {} : { mask: resolveSelector(args.mask, messages, false) }) }
}

const currentImagePhrase = '(?:这(?:一)?张(?:参考)?(?:图(?:片|像)?|照片)|(?:刚)?上传的(?:这张)?(?:参考)?(?:图(?:片|像)?|照片)|附件(?:图片)?|参考图)'
const chineseReferenceRequest = new RegExp(
  '(?:以|把|将|用|拿)\\s*' + currentImagePhrase + '\\s*(?:为|作为|作|做|当作|当成)\\s*(?:参考|原型|蓝本)' +
  '|(?:参考|参照|基于|按(?:照)?|根据|照着)\\s*' + currentImagePhrase + '(?:的(?:主体|构图|风格|配色))?[\\s，,]*(?:再|重新)?(?:生成|绘制|画|制作)',
)
const englishReferenceRequest = /\b(?:based on|using|use|inspired by)\s+(?:the\s+(?:attached|uploaded|reference)|this)\s+(?:reference\s+)?(?:image|picture|photo)\b/i
const referenceOptOut = /(?:不要|不用|无需|不必|别|不)\s*(?:使用|用|参考|参照|基于|根据|按|照着)|忽略\s*(?:这张图|附件|参考图)|纯文生图|\b(?:do not|don't|without)\s+(?:use|using|refer(?:ring)?\s+to)|\bignore\s+(?:the|this)\s+(?:attached|uploaded|reference|image|picture|photo)\b|\btext[- ]only\b/i

/** Resolve each output's sources before sending anything to the native image service. */
export function resolveImageBatchSources(items, messages, human) {
  const selected = items.map(item => resolveImageSources(item, messages))
  if (selected.some(item => item.references.length)) return selected
  const blocks = Array.isArray(human.content) ? human.content : []
  const text = typeof human.content === 'string'
    ? human.content
    : blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')
  if (referenceOptOut.test(text) || !(chineseReferenceRequest.test(text) || englishReferenceRequest.test(text))) return selected

  // A request for this image can use its only same-message attachment when the tool omits selectors.
  if (items.length === 1 && blocks.filter(block => block.type === 'image').length === 1) {
    return [{ references: [resolveSelector({ messageId: String(human.id) }, messages)] }]
  }
  throw new Error('本轮要求使用参考图。请为相应输出填写 references，找不到原图时请让用户重新附上')
}

function resolveSelector(selector, messages, allowPurpose = true) {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)) throw new Error('图片选择器无效')
  const allowed = ['assetId', 'messageId', 'messageIndex', 'imageIndex', ...(allowPurpose ? ['purpose'] : [])]
  if (Object.keys(selector).some(key => !allowed.includes(key))) throw new Error('图片来源必须来自原对话，不能使用模型提供的位置或字节')
  if (selector.purpose !== undefined && (typeof selector.purpose !== 'string' || !selector.purpose.trim() || selector.purpose.length > 200)) throw new Error('参考图用途无效')
  const purpose = selector.purpose === undefined ? {} : { purpose: selector.purpose }
  if (selector.assetId !== undefined) {
    if (selector.messageId !== undefined || selector.messageIndex !== undefined || selector.imageIndex !== undefined) throw new Error('assetId 与附件选择器互斥')
    if (typeof selector.assetId !== 'string' || !selector.assetId || selector.assetId.length > 200) throw new Error('图片素材标识无效')
    return Object.freeze({ kind: 'asset', assetId: selector.assetId, ...purpose })
  }
  if (selector.messageId !== undefined && selector.messageIndex !== undefined) throw new Error('messageId 和 messageIndex 互斥')
  if (selector.messageId !== undefined && (typeof selector.messageId !== 'string' || !selector.messageId || selector.messageId.length > 200)) throw new Error('图片消息标识无效')
  const isUserImage = message => message.role === 'user' && message.source?.kind === 'user'
    && Array.isArray(message.content) && message.content.some(block => block.type === 'image')
  const imageMessages = messages.filter(isUserImage)
  if (selector.messageIndex !== undefined && (!Number.isSafeInteger(selector.messageIndex) || selector.messageIndex < 1 || selector.messageIndex > imageMessages.length)) throw new Error('请提供有效的 one-based messageIndex；仅按当前对话保留的真实用户带图消息计数')
  const message = selector.messageId !== undefined
    ? imageMessages.find(message => String(message.id) === selector.messageId)
    : selector.messageIndex === undefined ? imageMessages.at(-1) : imageMessages[selector.messageIndex - 1]
  if (!message) throw new Error('当前对话没有对应用户图片；压缩移除的附件请重新上传')
  const images = message.content.filter(block => block.type === 'image')
  const index = selector.imageIndex ?? (images.length === 1 ? 1 : undefined)
  if (!Number.isSafeInteger(index) || index < 1 || index > images.length) throw new Error('请提供有效的 one-based imageIndex；多张图片必须明确选择')
  return Object.freeze({ kind: 'attachment', messageId: String(message.id), imageIndex: index,
    ref: Object.freeze(structuredClone(images[index - 1].attachment)), ...purpose })
}

/** Read a frozen selector through the trusted attachment service with caller cancellation.
 * @param selected Attachment selector from resolveImageSource or resolveImageSources.
 * @param attachments Original ctx.get('attachments') service.
 * @param signal Tool execution cancellation signal.
 * @returns Normalized bytes and identity for trusted Host IPC only.
 */
export async function readSelectedImage(selected, attachments, signal) {
  signal?.throwIfAborted()
  if (!attachments) throw new Error('图片附件服务不可用，请重新上传')
  const stored = await attachments.readImage(selected.ref, signal)
  signal?.throwIfAborted()
  if (stored.ref.attachmentId !== selected.ref.attachmentId || stored.ref.mediaType !== selected.ref.mediaType || stored.data.byteLength !== selected.ref.bytes) throw new Error('图片附件身份或字节不匹配，请重新上传')
  return { kind: 'attachment', messageId: selected.messageId, imageIndex: selected.imageIndex, ...selected.ref, data: Buffer.from(stored.data),
    ...(selected.purpose === undefined ? {} : { purpose: selected.purpose }) }
}
