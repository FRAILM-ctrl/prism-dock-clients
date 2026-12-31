/** Acceptance decisions shared by the live Electron proof and focused proof regressions. */
import assert from 'node:assert/strict'

const feedbackLabels = {
  zh: { saved: '图片已保存', cancelled: '已取消保存', failed: '图片保存失败' },
  en: { saved: 'Image saved', cancelled: 'Save cancelled', failed: 'Could not save image' },
}

/** Require the specified image card, real locale, feedback state and visible control bounds.
 * @param bounds Measurements collected from the original rendered card.
 * @param expected Asset, locale and explicit feedback state, or null for no feedback.
 * @returns Nothing; invalid evidence throws.
 */
export function assertImageCardLayout(bounds, expected) {
  assert.equal(bounds.assetId, expected.assetId, 'layout asset')
  assert.equal(bounds.locale.split('-')[0], expected.locale, 'layout locale')
  const saveLabel = expected.locale === 'zh' ? '保存到本地' : 'Save locally'
  assert.equal(bounds.saveLabel, saveLabel, 'localized save label')
  assert.equal(bounds.saveTitle, saveLabel, 'localized save title')
  assert.ok(bounds.controls.filter(control => !control.feedback).length >= 3, 'save/video/canvas controls')
  assert.ok(bounds.controls.every(control => control.within && control.inViewport && control.textFits && control.visibleAtCenter), 'control/feedback bounds: ' + JSON.stringify(bounds))
  const feedback = bounds.controls.filter(control => control.feedback)
  if (expected.feedback === null) assert.equal(feedback.length, 0, 'unexpected save feedback')
  else {
    assert.equal(feedback.length, 1, 'expected save feedback')
    assert.equal(feedback[0].label, feedbackLabels[expected.locale][expected.feedback], 'localized save feedback')
    assert.equal(feedback[0].role, expected.feedback === 'failed' ? 'alert' : 'status', 'save feedback role')
  }
}

/** Separate a completed upload-image edit from receipt-only recovery with no edit dispatch.
 * @param view Native result for the uploaded reference operation.
 * @param counts Observed original-upload queries and edit-task POSTs.
 * @returns Accurate booleans for proof JSON.
 */
export function classifyUploadedEdit(view, counts) {
  return {
    uploadedImageEdit: view.state === 'succeeded' && counts.taskPosts > 0,
    receiptRecoveredWithoutDispatch: view.state === 'uploaded' && counts.uploadQueries > 0 && counts.taskPosts === 0,
  }
}
