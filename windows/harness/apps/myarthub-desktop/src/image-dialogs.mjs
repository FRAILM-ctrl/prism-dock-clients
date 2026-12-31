/** Native image labels are selected only by the owned renderer locale. */
const copy = {
  zh: { save: '保存图片', format: '图片格式不受支持，仅支持 PNG、JPEG 和 WebP', extension: '文件扩展名与图片格式不匹配',
    title: 'Prism Dock 生图额度确认', agree: '同意100张', decline: '不同意',
    question: '是否同意再生成100张图片？',
    detail: value => `今日已使用或预留 ${value.used} 张，当前额度 ${value.allowance} 张，本批次需要 ${value.count} 张。\n\n同意后增加100张额度，同一设备和账号的所有模型、对话共用。每日按北京时间零点重置。` },
  en: { save: 'Save Image', format: 'Unsupported image format; only PNG, JPEG and WebP can be saved.', extension: 'The file extension does not match the image format.',
    title: 'Prism Dock Image Allowance', agree: 'Approve 100 images', decline: 'Decline',
    question: 'Approve 100 more images?',
    detail: value => `${value.used} images are used or reserved today, with an allowance of ${value.allowance}. This batch needs ${value.count}.\n\nApproval adds 100 images shared by all models and conversations for this account on this device. The day resets at midnight in Asia/Shanghai.` },
}
/** Select a native image label using the renderer-owned language.
 * @param locale Validated native locale, zh or en.
 * @param key Native label key.
 * @returns Localized text.
 */
export function imageNativeText(locale, key) { return copy[locale === 'en' ? 'en' : 'zh'][key] }

/** Build whole-batch daily authorization with decline as both default and cancel.
 * @param value Fixed quota day, effective usage, allowance and retained batch count.
 * @param locale Validated renderer-owned locale.
 * @returns Electron message-box options adding exactly 100 images on approval.
 */
export function imageConfirmationOptions(value, locale) {
  const text = copy[locale === 'en' ? 'en' : 'zh']
  return { type: 'question', buttons: [text.agree, text.decline], defaultId: 1, cancelId: 1,
    title: text.title, message: text.question, detail: text.detail(value) }
}
