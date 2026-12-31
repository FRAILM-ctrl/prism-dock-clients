/** Original-byte image saving through the native Save As dialog. */
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { imageNativeText } from './image-dialogs.mjs'

/** Detect supported encoded image formats; magic bytes take precedence over MIME.
 * @param bytes Original encoded bytes.
 * @param mime Server media type.
 * @param locale Renderer-owned locale for unsupported-format errors.
 * @returns Canonical extension, accepted extensions and MIME.
 */
export function imageFileType(bytes, mime, locale) {
  const data = Buffer.from(bytes)
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { extension: 'png', extensions: ['png'], mime: 'image/png' }
  if (data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255) return { extension: 'jpg', extensions: ['jpg', 'jpeg'], mime: 'image/jpeg' }
  if (data.length >= 12 && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return { extension: 'webp', extensions: ['webp'], mime: 'image/webp' }
  throw new Error(imageNativeText(locale, 'format'))
}

/** Check receipt ownership, download once, then write the original bytes after native selection.
 * @param value Renderer sessionId and assetId, never a destination or URL.
 * @param deps Native-owned receipt, network, dialog, Downloads path and lifecycle functions.
 * @returns A saved or cancelled status; failures reject.
 */
export async function saveOwnedImage(value, deps) {
  deps.assertCurrent()
  deps.receipts.asset(value?.sessionId, value?.assetId)
  const response = await deps.read(value.assetId)
  deps.assertCurrent()
  const bytes = Buffer.from(await response.arrayBuffer())
  deps.assertCurrent()
  const type = imageFileType(bytes, response.headers.get('content-type'), deps.locale)
  const safeId = value.assetId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)
  const decision = await deps.showSaveDialog({ title: imageNativeText(deps.locale, 'save'), defaultPath: join(deps.downloads, `myarthub-${safeId}.${type.extension}`),
    filters: [{ name: type.mime, extensions: type.extensions }] })
  deps.assertCurrent()
  if (decision.canceled || !decision.filePath) return { status: 'cancelled' }
  let file = decision.filePath
  if (!extname(file)) file += '.' + type.extension
  if (!type.extensions.includes(extname(file).slice(1).toLowerCase())) throw new Error(imageNativeText(deps.locale, 'extension'))
  deps.assertCurrent()
  await writeFile(file, bytes)
  deps.assertCurrent()
  return { status: 'saved' }
}
