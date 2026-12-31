/** Persist generated asset ownership before attempting optional loopback previews. */
import { setTimeout as delay } from 'node:timers/promises'
import { imageRecordView } from './image-batches.mjs'
import { awaitImageWork } from './image-execution.mjs'
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'canceled', 'rejected', 'expired'])

/** Poll one original task using the owning execution deadline and settle its quota once known.
 * Malformed asset results remain unknown; only an explicit validated array verifies an empty success.
 * @param wire Original submission or query response.
 * @param record Account-owned child receipt.
 * @param deps Bound request, receipt, ledger, preview and publication capabilities.
 * @returns All generated assets, including download-capable assets whose previews failed.
 */
export async function observeImageTask(wire, record, deps) {
  let task = wire.task
  const priorPhase = record.phase
  const validate = () => {
    if (!task || typeof task.id !== 'string' || !task.id || record.taskId && record.taskId !== task.id) throw new Error('原生图任务返回无效或编号不匹配，仍保留原操作编号')
  }
  validate()
  Object.assign(record, await deps.receipts.settle(record.operationId, { taskId: task.id, phase: record.phase === 'task-settled' ? record.phase : 'task-pending' }))
  if (record.trackBilling === true) deps.recordBillingTask?.(record.sessionId, record.taskId)
  const project = state => imageRecordView(record, state)
  while (!terminal.has(task.state)) {
    deps.assertCurrent()
    deps.publish(project(task.state ?? 'running'))
    await delay(3000, undefined, { signal: deps.signal })
    deps.assertCurrent()
    const response = await deps.request('/api/desktop/tasks/' + encodeURIComponent(record.taskId), { signal: deps.signal })
    task = (await response.json()).task
    validate()
  }
  const validAsset = asset => typeof asset?.id === 'string' && !!asset.id.trim()
  const assets = Array.isArray(task.assets) ? task.assets.filter(validAsset) : []
  const assetsVerified = Array.isArray(task.assets) && task.assets.every(validAsset)
  const malformed = !assetsVerified && (task.state === 'succeeded' || task.assets !== undefined)
  const assetIds = [...new Set([...(record.assetIds ?? []), ...assets.map(asset => asset.id)])]
  const knownSuccess = record.state === 'succeeded' && (!!record.assetIds?.length || record.assetsVerified === true)
  const state = knownSuccess ? 'succeeded' : malformed ? 'unknown' : task.state === 'canceled' ? 'cancelled' : ['rejected', 'expired'].includes(task.state) ? 'failed' : task.state
  const elapsedMs = record.elapsedMs ?? Math.max(0, Date.now() - Date.parse(record.createdAt))
  Object.assign(record, await deps.receipts.settle(record.operationId, { phase: state === 'unknown' ? 'task-pending' : 'task-settled', state, assetIds,
    assetsVerified: knownSuccess || assetsVerified, elapsedMs }))
  await deps.ledger?.settle(record.operationId, { assetIds: record.assetIds, pending: record.state === 'unknown',
    released: record.state !== 'unknown' && !record.assetIds.length })
  if (record.trackBilling === true && priorPhase !== 'task-settled' && record.phase === 'task-settled') {
    deps.recordBillingTask?.(record.sessionId, record.taskId, { recheck: true })
  }
  const settled = project(record.state)
  deps.assertCurrent()
  if (deps.historyPreview) {
    const result = { ...settled, images: record.assetIds.map(deps.historyPreview) }
    deps.publish(result)
    return result
  }
  const previews = await Promise.allSettled(record.assetIds.map(assetId => awaitImageWork(deps.signal, async () => {
    const response = await deps.request('/api/desktop/assets/' + encodeURIComponent(assetId) + '/content', { signal: deps.signal })
    const bytes = new Uint8Array(await response.arrayBuffer())
    deps.assertCurrent()
    return { assetId, url: deps.preview(assetId, bytes, response.headers.get('content-type') ?? assets.find(asset => asset.id === assetId)?.mediaType ?? 'image/png') }
  })))
  const images = record.assetIds.map((assetId, index) => previews[index].status === 'fulfilled' ? previews[index].value : { assetId, previewUnavailable: true })
  deps.assertCurrent()
  const result = { ...settled, images }
  deps.publish(result)
  return result
}
