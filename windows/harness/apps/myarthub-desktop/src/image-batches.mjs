/** Durable batch roots preserve the first human request and its ordered native children. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ImageReceipts } from './image-receipts.mjs'

/** Index batch manifests independently of historical single-image receipts. */
export class ImageBatches extends ImageReceipts {
  async load() {
    await super.load()
    for (const entry of this.records.values()) {
      try { this.validate(entry.record, entry.file) }
      catch (error) { entry.invalid = true; this.warnings.push(entry.file) }
    }
  }
  key(sessionId, humanId) { return createHash('sha256').update(`${sessionId}:${humanId}`).digest('hex') }
  validate(record, file) {
    if (record?.version !== 1 || record.kind !== 'image-batch' || record.accountId !== this.accountId ||
      typeof record.sessionId !== 'string' || !record.sessionId || typeof record.humanId !== 'string' || !record.humanId ||
      typeof record.operationId !== 'string' || !record.operationId || !Number.isFinite(Date.parse(record.createdAt)) ||
      !Array.isArray(record.childIds) || !record.childIds.length || record.childIds.length > 10 ||
      record.childIds.some(id => typeof id !== 'string' || !id) || new Set(record.childIds).size !== record.childIds.length ||
      file !== undefined && file !== this.key(record.sessionId, record.humanId) + '.json') throw new Error('原生图批次记录无效，已保留原记录，未重新生成')
    return record
  }
  /** Find the original batch without trusting later model arguments.
   * @param sessionId Owning conversation.
   * @param humanId Stable real-user message identity.
   * @returns The validated original manifest, or undefined when none exists.
   */
  async original(sessionId, humanId) {
    const filename = this.filename(sessionId, humanId)
    let record
    try { record = JSON.parse(await readFile(filename, 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    this.validate(record)
    if (record.sessionId !== sessionId || record.humanId !== humanId) throw new Error('原生图批次不属于此用户指令，未重新生成')
    this.remember(filename, record)
    return record
  }
  filename(sessionId, humanId) { return join(this.directory, this.key(sessionId, humanId) + '.json') }
}

/** Produce a safe, serializable projection of one original native image operation.
 * @param record Account-owned durable receipt.
 * @param state Current state override.
 * @returns Tool/UI metadata without source bytes or credentials.
 */
export function imageRecordView(record, state = record.state ?? (record.phase === 'upload-unknown' || record.phase === 'upload-pending' ? 'upload-unknown' : record.phase === 'uploaded' ? 'uploaded' : record.phase === 'not-submitted' || record.phase === 'prepared' ? 'not-submitted' : record.phase === 'cancelled' ? 'cancelled' : 'unknown')) {
  if (state === 'succeeded' && !record.assetIds?.length && record.assetsVerified !== true) state = 'unknown'
  const unsent = ['prepared', 'uploaded', 'upload-pending', 'upload-unknown', 'cancelled', 'not-submitted'].includes(record.phase)
  return { operationId: record.operationId, ...(record.batchId ? { batchId: record.batchId, childIndex: record.childIndex } : {}),
    sessionId: record.sessionId, callId: record.callId, ...(record.taskId ? { taskId: record.taskId } : {}),
    state, operation: record.operation ?? 'generate', reference: record.reference, references: record.references, mask: record.mask,
    prompt: record.parameters?.prompt, startedAt: Date.parse(record.createdAt), elapsedMs: record.elapsedMs,
    ...(unsent ? { submission: 'not-submitted' } : {}), ...(record.error ? { error: record.error } : {}),
    images: (record.assetIds ?? []).map(assetId => ({ assetId })), }
}

/** Aggregate ordered children into the only model-visible batch result.
 * @param root Original batch manifest.
 * @param children Child result projections, in original output order.
 * @returns All retained assets and per-child terminal/unknown states; succeededCount counts only succeeded children.
 */
export function imageBatchView(root, children) {
  const images = [], seen = new Set()
  for (const child of children) for (const image of child.images ?? []) {
    if (!image?.assetId || seen.has(image.assetId)) continue
    seen.add(image.assetId); images.push(image)
  }
  const retained = children.filter(child => child.state === 'succeeded' || child.images?.length).length
  const succeeded = children.filter(child => child.state === 'succeeded').length
  const unsettled = children.some(child => !['succeeded', 'failed', 'cancelled', 'not-submitted', 'uploaded'].includes(child.state))
  const only = children.length === 1 ? children[0] : undefined
  const state = root.phase !== 'complete' && unsettled ? 'running' : children.every(child => child.state === 'succeeded') ? 'succeeded' : retained ? 'partial' :
    only && ['upload-unknown', 'uploaded', 'not-submitted'].includes(only.state) ? only.state : unsettled ? 'unknown' : children.every(child => child.state === 'cancelled') ? 'cancelled' : 'failed'
  return { operationId: root.operationId, batchId: root.operationId, sessionId: root.sessionId, callId: root.callId,
    state, requestedCount: root.requestedCount, count: root.childIds.length, succeededCount: succeeded,
    recoverable: children.some(child => ['unknown', 'upload-unknown'].includes(child.state)),
    startedAt: Date.parse(root.createdAt), elapsedMs: Math.max(0, ...children.map(child => child.elapsedMs ?? 0)),
    ...(root.notice ? { notice: root.notice } : {}), ...(root.error ? { error: root.error } : {}),
    ...(only ? { operation: only.operation, reference: only.reference, references: only.references, mask: only.mask, prompt: only.prompt } : {}),
    children, images }
}

/** Restore a previously recorded tool result without querying a provider or changing its receipt.
 * @param identity Current conversation and original operation or legacy task identity.
 * @param deps Current account's indexes and loopback preview allocator.
 * @returns An owned, ordered projection. Missing children never hide their successful siblings.
 */
export function localImageView({ sessionId, operationId, taskId }, { accountId, receipts, batches, historyPreview }) {
  const owned = record => record && record.accountId === accountId && record.sessionId === sessionId
  if (!sessionId || typeof sessionId !== 'string') throw new Error('对话标识无效')
  if (taskId !== undefined) operationId = receipts.task(sessionId, taskId).operationId
  if (!operationId || typeof operationId !== 'string') throw new Error('图片操作标识无效')
  const entry = receipts.records.get(operationId)?.record
  const batch = batches.records.get(operationId) ?? (owned(entry) && entry.batchId ? batches.records.get(entry.batchId) : undefined)
  const project = record => {
    const { operationId, taskId, state: saved, startedAt, elapsedMs, images } = imageRecordView(record)
    // A persisted queued/running status is not evidence of a live observer after restart.
    const state = ['succeeded', 'failed', 'cancelled', 'uploaded', 'not-submitted', 'upload-unknown'].includes(saved)
      ? saved : ['rejected', 'expired'].includes(saved) ? 'failed' : saved === 'canceled' ? 'cancelled' : 'unknown'
    return { sessionId, operationId, taskId, state, startedAt, elapsedMs, images: images.map(({ assetId }) => {
      try { return historyPreview(assetId) }
      catch { return { assetId } }
    }) }
  }
  if (!batch) {
    if (!owned(entry) || entry.operationId !== operationId || entry.batchId) throw new Error('原图片记录不可用')
    return project(entry)
  }
  const root = batches.validate(batch.record, batch.file)
  if (!owned(root) || (root.operationId !== operationId && root.childIds[entry?.childIndex] !== operationId)) throw new Error('原批次记录不可用')
  const children = root.childIds.map((id, index) => {
    const child = receipts.records.get(id)?.record
    if (!owned(child) || child.operationId !== id || child.childIndex !== index ||
      child.batchId !== root.operationId || child.userMessageId !== root.humanId) {
      return { operationId: id, sessionId, state: 'unknown', images: [] }
    }
    return project(child)
  })
  return imageBatchView({ ...root, error: undefined, phase: 'complete' }, children)
}
