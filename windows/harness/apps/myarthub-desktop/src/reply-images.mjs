/** Resolve image assets from the tools belonging to one finalized reply.
 * @param snapshot Current Chat projection, including folded process nodes.
 * @param messageId Durable closing assistant message identity.
 * @returns Ordered, deduplicated native-owned image identities.
 */
export function replyImageAssets(snapshot, messageId) {
  const tail = snapshot.nodes.values().find(node =>
    node.kind === 'turn-tail' && node.data.closing?.finalNode.messageId === messageId)
  if (!tail) return []
  const images = new Map()
  const visit = block => {
    if (block.kind === 'tool-result' && !block.isError &&
      (block.call?.name ?? block.name) === 'myarthub_generate_image') {
      let meta = block.meta
      // Historical results may retain only this plugin's JSON output.
      if (meta === undefined && block.content?.length === 1 && block.content[0].type === 'text') {
        try { meta = JSON.parse(block.content[0].text) }
        catch (error) { /* Non-JSON historical output cannot identify a downloadable image. */ }
      }
      if (['succeeded', 'partial'].includes(meta?.state) && typeof meta.sessionId === 'string' && Array.isArray(meta.images)) {
        for (const image of meta.images) {
          if (typeof image?.assetId !== 'string' || !image.assetId) continue
          const item = { sessionId: meta.sessionId, assetId: image.assetId }
          images.set(JSON.stringify([item.sessionId, item.assetId]), item)
        }
      }
    }
    for (const child of block.subCalls) visit(child)
  }
  for (const key of snapshot.locations.getTurn(tail.data.turn)) {
    const node = snapshot.nodes.get(key)
    if (node?.kind === 'tool-call') visit(node.data.root)
  }
  return [...images.values()]
}
