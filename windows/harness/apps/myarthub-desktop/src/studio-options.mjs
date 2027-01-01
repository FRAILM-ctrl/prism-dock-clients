/** Capability projection shared by the desktop studio, billing preview and request validator. */
const standardSizes = ['1024x1024', '1536x1024', '1024x1536', '1280x720', '720x1280']
const extendedSizes = [...standardSizes, '2048x2048', '2560x1440', '1440x2560', '3840x2160', '2160x3840',
  '1152x864', '864x1152', '1024x1280', '1280x1024', '1792x768']
const qualityNames = { low: '低', medium: '中', high: '高' }
const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']
const choices = (options, initial) => ({ options, initial: options.includes(initial) ? initial : options[0] })
function seedance(min, max, tiers = ['720p'], initial = max) {
  return {
    duration: choices(Array.from({ length: max - min + 1 }, (_, i) => i + min), initial),
    resolution: choices(tiers, '720p'),
    ratio: choices(tiers.length === 1 ? [...ratios, 'auto'] : ratios, '16:9'),
  }
}
// These site routes also appear as `openai` in the Key catalog. Do not infer a video
// route for a chat model from a group suffix or a family name alone.
const siteVideos = new Map([
  ['Seedance2.0-fast-孤勇者', seedance(4, 15)],
  ['Seedance-2.5-满参720-雪花', seedance(5, 30)],
  ['Seedance2.5-满血满参-三挡按条', seedance(4, 30, ['480p', '720p', '1080p'])],
  ['Seedance2.5-满血满参-四挡按条', seedance(5, 30, ['480p', '720p', '1080p', '4k'])],
  ['Seedance2.5-flash-1080', seedance(4, 30, ['1080p'], 5)],
  ['Seedance2.5-满血-费利莎', seedance(5, 30)],
  ['wan-3.0-月牙', {
    duration: choices(Array.from({ length: 17 }, (_, i) => i + 4), 5),
    resolution: choices(['480p', '720p'], '720p'),
    ratio: choices(ratios.slice(0, 5), '16:9'),
  }],
])

/** @param {string} id Authorized public ID. @returns {boolean} Whether a known site route uses a generic endpoint type. */
export function siteVideoRoute(id) {
  return siteVideos.has(id.endsWith('@video') ? id.slice(0, -6) : id)
}

function videoFields(row) {
  const known = siteVideos.get(row.id.replace(/@video$/, ''))
  const profile = row.video_profile
  if (profile == null) return known ?? { seconds: choices(['4', '8', '12']), size: choices(standardSizes, '1280x720') }
  const fields = {}
  for (const key of ['duration', 'resolution', 'ratio']) {
    const rule = profile[key]
    if (rule === undefined && known && !Array.isArray(profile.fields)) {
      // A partial catalog refines just the declared controls; an explicit
      // field list, including an empty one, is authoritative.
      fields[key] = known[key]
      continue
    }
    if (!rule || typeof rule !== 'object') continue
    if (Array.isArray(profile.fields) && !profile.fields.includes(key) && !profile.fields.includes(rule.field)) continue
    const declared = Array.isArray(rule.options) ? rule.options : []
    let values
    if (key === 'duration') {
      const { min = 1, max = 120, step = 1 } = rule
      if (![min, max, step].every(Number.isSafeInteger) || min < 1 || max > 120 || step < 1 || max < min) continue
      if (!declared.length && (rule.min == null || rule.max == null)) continue
      values = Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step)
        .filter(value => !declared.length || declared.includes(value))
    } else {
      const format = key === 'resolution' ? /^(?:\d{3,4}p|[1-8]k)$/i : /^(?:[1-9]\d?:[1-9]\d?|auto|adaptive)$/i
      values = [...new Set(declared.filter(value => typeof value === 'string' && format.test(value)))].slice(0, 32)
    }
    if (known) values = values.filter(v => known[key].options.includes(v))
    if (values.length) fields[key] = choices(values, rule.default ?? known?.[key]?.initial)
  }
  return fields
}

/** @param {string} kind Media type. @param {object} row Authorized catalog row.
 * @returns {object} An allowlist of controls with model-specific choices and initial values.
 */
export function studioFields(kind, row) {
  if (kind === 'video') return videoFields(row)
  const extended = row.image_profile == null ? /^gpt-image-2(?:[.-][a-z0-9]+)*$/.test(row.id.split('@')[0]) : row.image_profile === 'gpt-image-2'
  return {
    size: { ...choices(extended ? extendedSizes : standardSizes), custom: extended },
    ...(extended ? { quality: choices(['', 'low', 'medium', 'high']) } : {}),
    n: choices([1, 2, 3, 4]),
  }
}

/** @param {string} size Requested width x height. @returns {boolean} True for a valid site GPT image size. */
export function validCustomSize(size) {
  if (typeof size !== 'string' || !/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(size)) return false
  const [w, h] = size.split('x').map(Number)
  return w % 16 === 0 && h % 16 === 0 && Math.max(w, h) <= Math.min(3840, 3 * Math.min(w, h))
    && w * h >= 655360 && w * h <= 8294400
}

/** @param {object} fields Trusted main-process rules. @param {object} input Untrusted renderer choices.
 * @returns {object} The only options that may appear in the confirmation, POST and receipt.
 */
export function studioOptions(fields, input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !Object.hasOwn(fields, key))) throw new Error('当前模型不支持这些参数，请重新选择。')
  const result = {}
  for (const [key, field] of Object.entries(fields)) {
    const value = Object.hasOwn(input, key) ? input[key] : field.initial
    if (!field.options.includes(value) && !(field.custom && validCustomSize(value))) throw new Error('生成参数超出当前模型的支持范围。')
    if (value !== '') result[key] = value
  }
  return Object.freeze(result)
}

/** @param {object} options Actual request options. @returns {string} Compact, human-readable parameters. */
export function describeOptions(options = {}) {
  const { size, quality, n, duration, seconds, resolution, ratio } = options
  return [typeof size === 'string' && size.replace('x', ' × '), quality && qualityNames[quality] + '质量', n && n + ' 张',
    (duration || seconds) && (duration || seconds) + ' 秒', resolution, ratio === 'auto' ? '自动比例' : ratio].filter(Boolean).join('  ·  ')
}

/** @param {object} row Authorized image row. @returns {boolean} Whether an image edit is available. */
export function supportsEdit(row) {
  if (row.media_ops != null) return Array.isArray(row.media_ops) && row.media_ops.includes('image_edits')
  if (row.supported_endpoint_types.includes('image-edit')) return true
  // Legacy site catalogs only publish generation. Limit fallback to the
  // verified site aliases, never a similarly named third party or chat route.
  return (row.image_profile == null || row.image_profile === 'gpt-image-2') && /^gpt-image-2\.[56]-(flare|sunburst)(?:@image)?$/.test(row.id)
}

/** @param {object} fields Current controls. @param {object} previous Last settings for this exact ID.
 * @returns {object} Valid choices only; absent quality means automatic.
 */
export function restoredOptions(fields, previous = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, field]) => {
    const value = previous[key]
    const valid = field.options.includes(value) || (field.custom && validCustomSize(value))
    return [key, valid ? value : field.initial]
  }))
}

/** @param {string} size Pixel dimensions. @returns {string|undefined} Nearest valid multiple, never applied implicitly. */
export function alignedSize(size) {
  if (!/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(size)) return
  const aligned = size.split('x').map(n => Math.round(Number(n) / 16) * 16).join('x')
  if (aligned !== size && validCustomSize(aligned)) return aligned
}

/** Size cap shared with the local file picker; decoded pixels are limited separately. */
export const referenceBytes = 12 * 1024 * 1024
