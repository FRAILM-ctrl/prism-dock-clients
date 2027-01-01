/** Parse only the plugin's single historical text result, never unrelated model text. */
export function imageMetadata(block) {
  if (block?.meta && typeof block.meta === 'object') return block.meta
  if (block?.content?.length === 1 && block.content[0]?.type === 'text') {
    let parsed
    try { parsed = JSON.parse(block.content[0].text) }
    catch { return null } // Historical text need not be JSON.
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  }
  return null
}

const ids = value => Array.isArray(value) ? value.map(image => image?.assetId).filter(id => typeof id === 'string' && id) : []
const relevant = (view, group) => view?.sessionId === group.sessionId && view.operationId === group.operationId &&
  (!group.batchId || view.batchId === group.batchId)

/** Inspect only this closing reply's tools, including folded children, in turn order. */
export function replyImageGroups(snapshot, messageId, sessionId) {
  const tail = snapshot.nodes.values().find(node =>
    node.kind === 'turn-tail' && node.data.closing?.finalNode.messageId === messageId)
  if (!tail) return []
  const groups = []
  const visit = block => {
    if (block?.kind === 'tool-result' && (block.call?.name ?? block.name) === 'myarthub_generate_image') {
      const meta = imageMetadata(block)
      if (typeof meta?.sessionId === 'string' && meta.sessionId && (!sessionId || sessionId === meta.sessionId)) {
        const assets = !block.isError && ['succeeded', 'partial'].includes(meta.state) ? ids(meta.images) : []
        const op = meta.batchId ?? meta.operationId
        // A failed/unknown tool result is never itself authority for new assets.
        // A later local receipt for the same operation may now own them.
        const operationId = typeof op === 'string' && op && (meta.state !== 'succeeded' || !assets.length) ? op : undefined
        if (assets.length || operationId) groups.push({ sessionId: meta.sessionId, operationId, batchId: meta.batchId, assets })
      }
    }
    for (const child of block?.subCalls ?? []) visit(child)
  }
  for (const key of snapshot.locations.getTurn(tail.data.turn)) {
    const node = snapshot.nodes.get(key)
    if (node?.kind === 'tool-call') visit(node.data.root)
  }
  return groups
}

/** Merge completed and retained partial assets; a live retry must not remove an older download. */
export function replyDownloads(groups, tasks = [], restored = []) {
  const images = new Map()
  for (const group of groups) {
    const assets = group.operationId ? [
      ...ids(tasks.find(view => relevant(view, group))?.images),
      ...ids(restored.find(view => relevant(view, group))?.images), ...group.assets,
    ] : group.assets
    for (const assetId of assets) {
      const item = { sessionId: group.sessionId, assetId }
      images.set(JSON.stringify([item.sessionId, item.assetId]), item)
    }
  }
  return [...images.values()]
}

/** Return static assets when there is no native receipt reader. */
export function replyImageAssets(snapshot, messageId) {
  return replyDownloads(replyImageGroups(snapshot, messageId))
}
