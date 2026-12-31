/** Normalize one model request before reading attachments or performing native side effects. */
export const IMAGE_BATCH_LIMIT = 10
export const IMAGE_BATCH_LIMIT_NOTICE = '单次生成最多10张图片'
const fields = ['prompt', 'model', 'size', 'resolution', 'quality', 'operation', 'references', 'mask', 'assetId', 'imageIndex', 'source', 'n']
const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']
function quantity(text) {
  if (/^\d+$/.test(text)) return Number(text)
  if (['a', 'an', 'single'].includes(text.toLowerCase())) return 1
  const word = words.indexOf(text.toLowerCase())
  if (word >= 0) return word
  let total = 0, digit = 0
  for (const character of text) {
    if (Object.hasOwn(digits, character)) digit = digits[character]
    else { total += (digit || 1) * ({ 十: 10, 百: 100, 千: 1000 }[character] ?? 0); digit = 0 }
  }
  return total + digit
}

/** Extract explicit output counts, excluding depicted objects and reference-image counts.
 * @param content The latest real user's text or content blocks.
 * @returns An explicit output count, two for an unnumbered plural request, or undefined.
 */
export function requestedImageCount(content) {
  const text = Array.isArray(content) ? content.filter(block => block.type === 'text').map(block => block.text).join('\n') : String(content ?? '')
  const englishNumber = `\\d+|a|an|single|${words.slice(1).join('|')}`
  const english = new RegExp(`\\b(?:generate|create|draw|make|edit|give\\s+me)\\s+(?:me\\s+)?(?:a\\s+set\\s+of\\s+)?(${englishNumber})\\s+(?:(?:different|new|output|separate)\\s+){0,2}(?:images?|pictures?|photos?|illustrations?|versions?|variations?)\\b`, 'gi')
  const chinese = /(?:生成|绘制|生图|制作|画|编辑|修改|给我|来)\s*(?:这|那)?([\d零一二两三四五六七八九十百千]+)\s*(?:张|幅)(?:(?:图片|图像|照片|画作|图画|插画|画|图)|(?:包含|带有|展示|描绘|画着)[^，。！？、;；,!.?\n]{0,120}(?:图片|图像|照片|画作|图画|插画|画|图)|(?=$|[\s，。！？、;；,!.?]))/g
  const chineseSuffix = /(?:生成|绘制|生图|制作|画|给我|来)\s*(?:图片|图像|照片|画作|插画)\s*([\d零一二两三四五六七八九十百千]+)\s*(?:张|幅)/g
  const counts = [...text.matchAll(english), ...text.matchAll(chinese), ...text.matchAll(chineseSuffix)].map(match => quantity(match[1]))
  if (counts.length) return counts.reduce((sum, count) => sum + count, 0)
  if (/(?:生成|绘制|生图|制作|画|编辑|修改|给我|来)\s*(?:(?:多张|几张|多幅)(?:(?:图片|图像|照片|画作|插画|图)|(?=$|[\s，。！？、;；,!.?]))|多图|一组图片|一组图像|一组照片)|\b(?:generate|create|draw|make|edit|give\s+me)\s+(?:(?:some|multiple|several|many|a\s+few)\s+)?(?:images|pictures|photos|illustrations|variations|versions)\b/i.test(text)) return 2
}

/** Resolve the legacy single-image form or a complete, ordered batch.
 * @param value Tool JSON or the native image request.
 * @param content Optional latest real-user content to resolve the requested output count.
 * @param options Native-only notice retained when the Host has already truncated its inputs.
 * @returns Retained per-image inputs, original count and optional truncation notice.
 */
export function normalizeImageBatch(value, content, { truncated = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('生图参数无效')
  const batch = value.items !== undefined
  if (!batch && value.requestedCount !== undefined) throw new Error('requestedCount 必须与 items 一起使用')
  if (batch && fields.some(key => value[key] !== undefined)) throw new Error('单图参数与 items 批次参数不能混用，每张图片需要完整参数')
  if (batch && (!Array.isArray(value.items) || !value.items.length)) throw new Error('items 需要至少一张图片的完整参数')
  if (value.requestedCount !== undefined && (!Number.isSafeInteger(value.requestedCount) || value.requestedCount < 1)) throw new Error('requestedCount 必须为正安全整数')
  const requestedCount = requestedImageCount(content) ?? (batch ? value.requestedCount ?? value.items.length : 1)
  if (!Number.isSafeInteger(requestedCount) || requestedCount < 1) throw new Error('requestedCount 必须为正安全整数')
  const count = Math.min(requestedCount, IMAGE_BATCH_LIMIT)
  if (count > 1 && !batch) throw new Error(`用户需要 ${count} 张图片，请用 items 提供每张图片的完整参数`)
  if (batch && value.items.length < count) throw new Error(`需要提供至少 ${count} 张图片的完整参数，不能少生成`)
  const items = batch ? value.items.slice(0, count) : [Object.fromEntries(fields.filter(key => value[key] !== undefined).map(key => [key, value[key]]))]
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.prompt !== 'string' || !item.prompt.trim() || item.prompt.length > 16000) throw new Error('每张图片需要有效的完整提示词')
    if (item.items !== undefined || item.requestedCount !== undefined) throw new Error('图片参数不能再嵌套批次')
    if (item.n !== undefined && item.n !== 1) throw new Error('每个独立请求仅支持输出一张图片')
  }
  return { items, requestedCount, ...(truncated || requestedCount > IMAGE_BATCH_LIMIT || batch && value.items.length > IMAGE_BATCH_LIMIT ? { notice: IMAGE_BATCH_LIMIT_NOTICE } : {}) }
}
