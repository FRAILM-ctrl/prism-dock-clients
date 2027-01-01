/** Unsaved work belongs only to the active account's renderer lifetime. */
import { restoredOptions } from './studio-options.mjs'

/** @returns {object} Isolated image and video drafts. No prompt or reference goes into preferences. */
export function createStudioDrafts() {
  const data = new Map()
  return {
    read(kind) { return data.get(kind) ?? { model:'', prompt:'', choices:new Map() } },
    write(kind, draft) { data.set(kind, draft) },
  }
}

/** @param {object} draft Active draft. @param {object} row A current authorized model.
 * @returns {object} Settings keyed by the full model and group ID, including an unfinished custom size.
 */
export function settingsFor(draft, row) {
  if (!row) return { options:{}, custom:false }
  const prior = draft.choices.get(row.id)
  const options = restoredOptions(row.fields, prior?.options)
  if (row.fields.size?.custom && prior?.custom && typeof prior.options?.size === 'string') {
    options.size = prior.options.size
  }
  const custom = !!row.fields.size?.custom && (!!prior?.custom || !row.fields.size.options.includes(options.size))
  return { options, custom }
}

/** @param {object} draft Active draft. @param {string} model Authorized route.
 * @param {object} settings Unsubmitted model controls. @returns {object} Next draft.
 */
export function withSettings(draft, model, settings) {
  const choices = new Map(draft.choices)
  choices.set(model, settings)
  return { ...draft, model, choices }
}

/** @param {object} draft Current work. @param {object} receipt A local historical result.
 * @returns {object} A draft that must be reviewed before any new request.
 */
export function fromReceipt(draft, receipt) {
  const { model, prompt, options, usedReference } = receipt
  return {
    ...withSettings(draft, model, { options }), prompt, reference:undefined,
    copied:true, needsReference:usedReference === true,
  }
}
