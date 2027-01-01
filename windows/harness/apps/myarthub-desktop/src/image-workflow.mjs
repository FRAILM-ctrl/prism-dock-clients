/** Native image workflow persists side-effect identity and never resubmits uncertain operations. */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { imageCostUnits } from './image-grants.mjs'
import { normalizeImageBatch } from './image-batch-input.mjs'
import { imageRecordView as view, imageBatchView } from './image-batches.mjs'
import { withImageExecution } from './image-execution.mjs'
function trustedReference(source) {
  const data = Buffer.isBuffer(source?.data) ? source.data : source?.data?.type === 'Buffer' && Array.isArray(source.data.data) ? Buffer.from(source.data.data) : source?.data instanceof Uint8Array ? Buffer.from(source.data) : undefined
  if (source?.kind !== 'attachment' || typeof source.messageId !== 'string' || !source.messageId || typeof source.attachmentId !== 'string' || !source.attachmentId ||
    !Number.isSafeInteger(source.imageIndex) || source.imageIndex < 1 || !data || data.length !== source.bytes ||
    !Number.isSafeInteger(source.width) || source.width < 1 || !Number.isSafeInteger(source.height) || source.height < 1) throw new Error('用户图片附件来源无效，请重新上传')
  return { data, reference: { kind: 'attachment', messageId: source.messageId, attachmentId: source.attachmentId, imageIndex: source.imageIndex,
    mediaType: source.mediaType, bytes: data.length, width: source.width, height: source.height, sha256: createHash('sha256').update(data).digest('hex') } }
}
function imageInputs(value, operation, deps) {
  if (value.references !== undefined && (!Array.isArray(value.references) || value.references.length > 10)) throw new Error('参考图最多支持 10 张')
  if (value.references !== undefined && [value.assetId, value.imageIndex, value.source].some(item => item !== undefined)) throw new Error('新旧图片来源选择器不能混用')
  if (value.assetId !== undefined && value.imageIndex !== undefined) throw new Error('assetId 和 imageIndex 互斥')
  if (operation === 'generate' && [value.assetId, value.imageIndex, value.source].some(item => item !== undefined)) throw new Error('旧图片来源选择器仅用于编辑，请使用 references')
  if (value.assetId !== undefined && value.source !== undefined) throw new Error('图片来源互斥')
  const normalize = source => {
    if (source?.purpose !== undefined && (typeof source.purpose !== 'string' || !source.purpose.trim() || source.purpose.length > 200)) throw new Error('参考图用途无效')
    const purpose = source?.purpose === undefined ? {} : { purpose: source.purpose.trim() }
    if (source?.kind === 'asset') {
      deps.receipts.asset(value.sessionId, source.assetId)
      return { reference: { kind: 'asset', assetId: source.assetId, ...purpose } }
    }
    const selected = trustedReference(source)
    return { ...selected, reference: { ...selected.reference, ...purpose } }
  }
  const inputs = value.references ?? (operation === 'edit' ? [value.assetId !== undefined ? { kind: 'asset', assetId: value.assetId } : value.source] : [])
  const references = inputs.map(normalize)
  if (operation === 'edit' && !references.length) throw new Error('图片编辑需要至少一张原图')
  const mask = value.mask === undefined ? undefined : normalize(value.mask)
  if (mask && !references.length) throw new Error('蒙版需要同时指定原图')
  if (mask?.reference.kind === 'attachment' && references[0]?.reference.kind === 'attachment' &&
    (mask.reference.width !== references[0].reference.width || mask.reference.height !== references[0].reference.height)) throw new Error('蒙版需要与第一张参考图尺寸一致')
  return { references, mask }
}
function imageParameters(value, model, references) {
  if (value.n !== undefined && value.n !== 1) throw new Error('每次仅支持输出一张图片')
  if (value.resolution !== undefined && !['1k', '2k', '4k'].includes(value.resolution)) throw new Error('图片分辨率无效')
  const size = value.size ?? (value.resolution === undefined ? model.adapter.sizes[0] : undefined)
  const presets = ['auto', '1k', '2k', '4k', 'square', 'square_hd', 'landscape_16_9', 'landscape_4_3', 'portrait_16_9', 'portrait_4_3']
  if (size !== undefined && (typeof size !== 'string' || !model.adapter.sizes.includes(size) &&
    !presets.includes(size) && !/^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size) && !/^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(size))) throw new Error('图片尺寸无效')
  const quality = value.quality ?? model.adapter.qualities[0]
  if (!model.adapter.qualities.includes(quality)) throw new Error('图片画质不在所选模型配置中')
  const purposes = references.flatMap((source, index) => source.reference.purpose ? [`图${index + 1}：${source.reference.purpose}`] : [])
  const prompt = purposes.length ? `参考图用途（按输入顺序）：\n${purposes.join('\n')}\n\n${value.prompt}` : value.prompt
  if (prompt.length > 16000) throw new Error('图片提示词与参考用途合计过长')
  return { prompt, ...(size !== undefined ? { size } : {}), quality, n: 1,
    ...(value.resolution !== undefined ? { resolution: value.resolution } : {}) }
}
function settled(record) {
  if (!record || ['upload-pending', 'upload-unknown'].includes(record.phase)) return false
  if (record.state === 'succeeded') return !!record.assetIds?.length || record.assetsVerified === true
  return ['failed', 'cancelled', 'canceled', 'expired', 'rejected'].includes(record.state)
}

/** Recover only incomplete roots and legacy operations, with bounded startup work. */
export async function recoverImageRecords(records, deps) {
  const roots = [...(deps.batches?.records.values() ?? [])].map(entry => entry.record)
  const work = [
    ...roots.filter(root => !root.childIds?.every(id => settled(deps.receipts.records.get(id)?.record)))
      .map(root => () => recoverImageBatch(root, deps)),
    ...records.filter(record => !record.batchId && !settled(record)).map(record => () => recoverImageRecord(record, deps)),
  ]
  const results = []
  let index = 0
  async function worker() {
    while (index < work.length && !deps.signal?.aborted) {
      const i = index++
      try { results[i] = { status: 'fulfilled', value: await work[i]() } }
      catch (reason) { results[i] = { status: 'rejected', reason } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, work.length) }, worker))
  return results
}

/** Recover only a persisted original upload or task, never continue toward new dispatch.
 * @param record Durable native image record, including legacy generation records.
 * @param deps Native-owned request, upload, receipt, observation and lifecycle functions.
 * @returns Safe result view; failed queries reject while retaining a published unknown projection.
 */
export async function recoverImageRecord(record, deps) {
  if (record.accountId !== deps.accountId || !record.operationId || !record.sessionId) throw new Error('图片记录不属于此账号和对话')
  return deps.receipts.run(record.operationId, () => withImageExecution(deps, scoped => recoverOriginal(deps.receipts.records.get(record.operationId)?.record ?? record, scoped)))
}
async function recoverOriginal(record, deps) {
  deps.assertCurrent()
  if (settled(record)) {
    const result = view(record)
    if (deps.historyPreview) result.images = result.images.map(({ assetId }) => deps.historyPreview(assetId))
    return result
  }
  if (['upload-pending', 'upload-unknown'].includes(record.phase)) {
    deps.publish(view(record, 'upload-unknown')); deps.assertCurrent()
    if (Array.isArray(record.uploads)) {
      for (const upload of record.uploads) {
        if (!['upload-pending', 'upload-unknown'].includes(upload.phase)) continue
        const uploaded = await deps.upload({ operationId: record.operationId, ...upload }, undefined, true)
        deps.assertCurrent()
        upload.uploadedAssetId = uploaded.assetId; upload.phase = 'uploaded'
        if (upload.uploadKey === record.uploadKey) record.uploadedAssetId = uploaded.assetId
        await deps.receipts.settle(record.operationId, { uploads: record.uploads, uploadedAssetId: record.uploadedAssetId })
        deps.assertCurrent()
      }
      const complete = record.uploads.every(upload => upload.phase === 'uploaded')
      await deps.receipts.settle(record.operationId, { phase: complete ? 'uploaded' : 'prepared' })
      await deps.ledger?.settle(record.operationId, { released: true })
      deps.assertCurrent()
      const result = view(record, complete ? 'uploaded' : 'not-submitted'); deps.publish(result); return result
    }
    const uploaded = await deps.upload(record, undefined, true)
    deps.assertCurrent()
    await deps.receipts.settle(record.operationId, { uploadedAssetId: uploaded.assetId, phase: 'uploaded' })
    await deps.ledger?.settle(record.operationId, { released: true })
    deps.assertCurrent()
    const result = view(record, 'uploaded'); deps.publish(result); return result
  }
  if (['uploaded', 'cancelled', 'prepared', 'not-submitted'].includes(record.phase)) {
    await deps.ledger?.settle(record.operationId, { released: true })
    const result = view(record, record.phase === 'cancelled' ? 'cancelled' : 'not-submitted'); deps.publish(result); return result
  }
  deps.publish(view(record, 'unknown')); deps.assertCurrent()
  const response = await deps.request('/api/desktop/tasks/by-operation/' + encodeURIComponent(record.operationId))
  deps.assertCurrent()
  const result = await response.json(); deps.assertCurrent()
  return deps.observe(result, record)
}

/** Execute the first requested batch; subsequent calls only recover its original children.
 * @param value Native request in the legacy single form or complete items form.
 * @param human Latest real user identity and content.
 * @param deps Account-owned receipt, batch, quota and cancellable I/O capabilities.
 * @param recordKey Optional historical message-key digest.
 * @returns One ordered batch result, retaining successful assets on partial failure.
 */
export async function runImageOperation(value, human, deps, recordKey) {
  if (!value || typeof value.sessionId !== 'string' || !value.sessionId || !human?.id) throw new Error('未找到本轮用户指令或生图参数无效')
  const key = recordKey ?? createHash('sha256').update(`${value.sessionId}:${human.id}`).digest('hex')
  const deadlineAt = Math.min(...[deps.deadlineAt, value.deadlineAt].filter(Number.isFinite))
  return deps.batches.run(key, () => withImageExecution({ ...deps, deadlineAt }, scoped => runBatch(value, human, scoped, key)))
}
async function runBatch(value, human, deps, key) {
  deps.assertCurrent()
  const original = await deps.batches.original(value.sessionId, human.id)
  if (original) return recoverBatch(original, deps)
  let legacy
  try { legacy = JSON.parse(await readFile(join(deps.receipts.directory, key + '.json'), 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  deps.assertCurrent()
  if (legacy) {
    if (legacy.accountId !== deps.accountId || legacy.sessionId !== value.sessionId) throw new Error('图片记录不属于此账号和对话')
    deps.receipts.remember(join(deps.receipts.directory, key + '.json'), legacy)
    return recoverImageRecord(legacy, deps)
  }
  if (deps.dispatchBlock) throw new Error(deps.dispatchBlock)
  if (deps.receipts.warnings.length || deps.batches.warnings.length) throw new Error('部分本地生图记录无效，无法核对每日用量，已停止派发')
  const normalized = normalizeImageBatch(value, human.content, { truncated: value.batchTruncated === true })
  const children = normalized.items.map((item, index) => {
    const input = { ...item, sessionId: value.sessionId }, operation = input.operation ?? 'generate'
    if (!['generate', 'edit'].includes(operation)) throw new Error('图片操作无效')
    const model = deps.content.models.find(model => model.kind === 'image' && model.publicId === (input.model ?? deps.content.defaults.image))
    if (!model) throw new Error('所选官方图片模型不可用')
    if ((operation === 'edit' || input.references?.length || input.mask) && model.adapter.imageEdit !== true) throw new Error('所选模型不支持图片编辑或参考图')
    const { references, mask } = imageInputs(input, operation, deps)
    const parameters = imageParameters(input, model, references)
    return { model, references, mask, record: { operationId: randomUUID(), childIndex: index, operation, model: model.publicId, parameters,
      accountId: deps.accountId, sessionId: value.sessionId, callId: value.callId, userSeq: human.seq, userMessageId: human.id,
      createdAt: new Date().toISOString(), phase: 'prepared', trackBilling: true, ...(references.length ? { references: references.map(source => source.reference), reference: references[0].reference } : {}),
      ...(mask ? { mask: mask.reference } : {}) } }
  })
  const root = { version: 1, kind: 'image-batch', operationId: randomUUID(), accountId: deps.accountId, sessionId: value.sessionId, callId: value.callId,
    humanId: human.id, createdAt: new Date().toISOString(), requestedCount: normalized.requestedCount, notice: normalized.notice,
    childIds: children.map(child => child.record.operationId), phase: 'preparing' }
  const results = children.map(child => view(child.record, 'preparing'))
  const publish = result => { deps.assertCurrent(); deps.publish(result ?? imageBatchView(root, results)) }
  const sent = new Set()
  await deps.batches.create(deps.batches.filename(value.sessionId, human.id), root)
  try {
    for (const child of children) {
      deps.assertCurrent(); child.record.batchId = root.operationId
      const filename = join(deps.receipts.directory, createHash('sha256').update(`${root.operationId}:${child.record.childIndex}`).digest('hex') + '.json')
      await deps.receipts.create(filename, child.record)
    }
    const prepared = await Promise.allSettled(children.map(child => prepareImageChild(child, deps)))
    const failure = prepared.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    deps.assertCurrent()
    const quota = await deps.ledger.authorize(root.operationId, root.childIds, { confirm: deps.confirm, assertCurrent: deps.assertCurrent, signal: deps.signal })
    Object.assign(root, await deps.batches.settle(root.operationId, { phase: 'dispatching', quotaDay: quota.day }))
    deps.assertCurrent(); publish()
    const settled = await Promise.allSettled(children.map(async ({ record }, index) => {
      try {
        deps.assertCurrent()
        Object.assign(record, await deps.receipts.settle(record.operationId, { phase: 'task-pending', quotaDay: quota.day }))
        deps.assertCurrent()
        results[index] = view(record, 'submitting'); publish()
        deps.assertCurrent(); sent.add(record.operationId)
        const response = await deps.request('/api/desktop/tasks', { method: 'POST', body: JSON.stringify({ quoteId: record.quoteId, parameters: record.parameters }), headers: { 'idempotency-key': record.operationId } })
        const wire = await response.json()
        deps.assertCurrent()
        const result = await deps.observe(wire, record, update => { results[index] = update; publish() })
        const latest = deps.receipts.records.get(record.operationId).record
        await deps.ledger.settle(record.operationId, { assetIds: latest.assetIds, pending: latest.state === 'unknown',
          released: (['failed', 'cancelled', 'canceled'].includes(latest.state) || latest.state === 'succeeded' && latest.assetsVerified === true) && !latest.assetIds?.length })
        return result
      } catch (error) {
        const latest = deps.receipts.records.get(record.operationId).record
        if (latest.state === 'succeeded' || latest.assetIds?.length) return { ...view(latest), previewUnavailable: true }
        const submitted = sent.has(record.operationId)
        Object.assign(record, await deps.receipts.settle(record.operationId, { phase: submitted ? 'task-unknown' : 'not-submitted', state: submitted ? 'unknown' : 'cancelled', error: error.message }))
        if (!submitted) await deps.ledger.settle(record.operationId, { released: true })
        return view(record)
      } finally {
        const latest = deps.receipts.records.get(record.operationId).record
        results[index] = view(latest)
        try { publish() } catch (cancelled) { /* The batch final result remains durable after cancellation. */ }
      }
    }))
    for (let index = 0; index < settled.length; index++) results[index] = settled[index].status === 'fulfilled' ? settled[index].value : { ...view(deps.receipts.records.get(root.childIds[index]).record), error: settled[index].reason.message }
    Object.assign(root, await deps.batches.settle(root.operationId, { phase: 'complete' }))
    const result = imageBatchView(root, results)
    try { publish(result) } catch (cancelled) { /* Final persistence is independent of preview/deadline cancellation. */ }
    return result
  } catch (error) {
    for (const { record } of children) {
      if (sent.has(record.operationId)) continue
      const entry = deps.receipts.records.get(record.operationId)
      if (entry && !['upload-pending', 'upload-unknown'].includes(entry.record.phase)) await deps.receipts.settle(record.operationId, { phase: error.code === 'IMAGE_APPROVAL_DECLINED' ? 'cancelled' : 'not-submitted', state: 'cancelled', error: error.message })
      await deps.ledger.settle(record.operationId, { released: true })
    }
    await deps.batches.settle(root.operationId, { phase: 'complete', error: error.message })
    throw error
  }
}
async function prepareImageChild({ record, model, references, mask }, deps) {
  const persist = async update => { deps.assertCurrent(); Object.assign(record, await deps.receipts.settle(record.operationId, update)); deps.assertCurrent() }
  const sources = [...references, ...(mask ? [mask] : [])]
  const uploads = sources.filter(source => source.data).map(source => ({ source, upload: { reference: source.reference, uploadKey: randomUUID(), phase: 'prepared' } }))
  if (uploads.length) {
    await persist({ uploads: uploads.map(item => item.upload), uploadKey: uploads[0].upload.uploadKey })
    for (const { source, upload } of uploads) {
      upload.phase = 'upload-pending'; await persist({ phase: 'upload-pending', uploads: record.uploads })
      try {
        const uploaded = await deps.upload({ operationId: record.operationId, ...upload }, source.data, false)
        deps.assertCurrent(); source.assetId = uploaded.assetId
        upload.uploadedAssetId = uploaded.assetId; upload.phase = 'uploaded'
        await persist({ phase: 'uploaded', uploads: record.uploads, ...(upload.uploadKey === record.uploadKey ? { uploadedAssetId: uploaded.assetId } : {}) })
      } catch (error) {
        upload.phase = 'upload-unknown'
        await deps.receipts.settle(record.operationId, { phase: 'upload-unknown', uploads: record.uploads })
        throw error
      }
    }
  }
  const parameters = record.parameters
  if (references.length) parameters.assetIds = references.map(source => source.assetId ?? source.reference.assetId)
  if (mask) parameters.maskAssetId = mask.assetId ?? mask.reference.assetId
  const response = await deps.request('/api/desktop/quotes', { method: 'POST', body: JSON.stringify({ variantId: model.publicId, parameters }) })
  const quoted = await response.json(); deps.assertCurrent()
  const quotedParameters = quoted.quote?.parameters
  if (!quoted.quote || typeof quoted.quote.id !== 'string' || !quoted.quote.id ||
    !quotedParameters || typeof quotedParameters !== 'object' || Array.isArray(quotedParameters) ||
    typeof quotedParameters.prompt !== 'string' || !quotedParameters.prompt.trim() || quotedParameters.n !== 1) throw new Error('原生图报价无效，本批次未派发')
  const cost = quoted.quote.maximumCny ?? quoted.quote.exactCny, budget = deps.preferences.imageBudgetCny
  if (cost != null) imageCostUnits(cost)
  if (cost != null && budget != null && imageCostUnits(cost) > imageCostUnits(budget)) throw Object.assign(new Error('图片报价超过单张预算，本批次未派发'), { code: 'IMAGE_BUDGET_EXCEEDED' })
  await persist({ parameters: quotedParameters, quoteId: quoted.quote.id, phase: 'prepared' })
}

/** Recover the original ordered batch, using local settled receipts and querying only unresolved children.
 * @param root Account-owned batch manifest.
 * @param deps Bound image services.
 * @returns One aggregate result with partial successes and unknown children preserved.
 */
export async function recoverImageBatch(root, deps) {
  const key = deps.batches.key(root.sessionId, root.humanId)
  return deps.batches.run(key, () => withImageExecution(deps, scoped => recoverBatch(root, scoped)))
}
async function recoverBatch(root, deps) {
  deps.assertCurrent()
  try { deps.batches.validate(root, deps.batches.records.get(root.operationId)?.file) }
  catch (error) {
    const result = { operationId: root.operationId, batchId: root.operationId, sessionId: root.sessionId, callId: root.callId, state: 'unknown', recoverable: true, error: error.message, children: [], images: [] }
    deps.publish(result); return result
  }
  const children = root.childIds.map(operationId => ({ operationId, sessionId: root.sessionId, state: 'unknown', images: [] }))
  const publish = () => { deps.assertCurrent(); deps.publish(imageBatchView({ ...root, phase: 'complete' }, children)) }
  const settled = await Promise.allSettled(root.childIds.map(async (operationId, index) => {
    const entry = deps.receipts.records.get(operationId)
    if (!entry || entry.record.accountId !== deps.accountId || entry.record.sessionId !== root.sessionId || entry.record.batchId !== root.operationId ||
      entry.record.userMessageId !== root.humanId || entry.record.childIndex !== index || entry.record.operationId !== operationId) throw new Error('原批次子任务记录无效或缺失，未重新生成')
    const childPublish = update => { children[index] = update; publish() }
    try {
      return await recoverImageRecord(entry.record, { ...deps, publish: childPublish, observe: (wire, record) => deps.observe(wire, record, childPublish) })
    } catch (error) {
      const latest = deps.receipts.records.get(operationId).record
      return { ...view(latest, latest.assetIds?.length || latest.state === 'succeeded' ? latest.state : 'unknown'), error: error.message }
    }
  }))
  for (let index = 0; index < settled.length; index++) children[index] = settled[index].status === 'fulfilled' ? settled[index].value : { ...children[index], error: settled[index].reason.message }
  const result = imageBatchView({ ...root, phase: 'complete' }, children)
  deps.assertCurrent(); deps.publish(result)
  return result
}
