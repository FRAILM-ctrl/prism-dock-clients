/** Ephemeral image approvals; no grant is stored in preferences or receipts. */

/** Parse an exact decimal CNY amount without floating-point comparisons.
 * @param amount Decimal wire amount.
 * @returns Integer hundred-millionths of one CNY.
 */
export function imageCostUnits(amount) {
  if (typeof amount !== 'string' || !/^\d+(?:\.\d{1,8})?$/.test(amount)) throw new Error('费用格式无效')
  const [whole, fraction = ''] = amount.split('.')
  return BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, '0'))
}
const scopeKey = scope => JSON.stringify([scope.accountId, scope.sessionId, scope.modelId])
const conversationKey = scope => JSON.stringify([scope.accountId, scope.sessionId])

/** Main-process-only grants share one atomic count across generation and editing. */
export class ImageGrants {
  constructor() { this.entries = new Map() }
  /** Establish ten future uses after a confirmed checkbox selection.
   * @param scope Account, conversation and official image model.
   * @param ceiling Confirmed per-image CNY cost ceiling.
   * @returns Nothing; the current confirmation does not consume a future use.
   */
  establish(scope, ceiling) { this.entries.set(scopeKey(scope), { conversation: conversationKey(scope), remaining: 10, ceiling: imageCostUnits(ceiling) }) }
  /** Identify prior conversation approval even when its model, cost or count is no longer eligible.
   * @param scope Account and conversation; the current model does not affect this lookup.
   * @returns Whether this account/conversation has established any future-image grant.
   */
  hasConversation(scope) { return [...this.entries.values()].some(entry => entry.conversation === conversationKey(scope)) }
  /** Check scoped cost eligibility; callers separately verify real-user image intent.
   * @param scope Account, conversation and official image model.
   * @param cost Newly quoted upper cost.
   * @returns Whether a future use remains at this cost.
   */
  eligible(scope, cost) {
    const entry = this.entries.get(scopeKey(scope))
    return Boolean(entry && entry.remaining > 0 && cost != null && imageCostUnits(cost) <= entry.ceiling)
  }
  /** Reserve synchronously immediately before dispatch; restore only unsent reservations.
   * @param scope Account, conversation and official image model.
   * @param cost Newly quoted upper cost.
   * @returns An idempotent reservation, or undefined when ineligible/exhausted.
   */
  reserve(scope, cost) {
    if (!this.eligible(scope, cost)) return undefined
    const key = scopeKey(scope), entry = this.entries.get(key)
    entry.remaining--
    let sent = false, released = false
    return { sent() { sent = true }, release: () => {
      if (sent || released) return
      released = true
      if (this.entries.get(key) === entry) entry.remaining++
    } }
  }
  /** Clear on account/workspace teardown; stale reservations cannot restore cleared grants.
   * @returns Nothing.
   */
  clear() { this.entries.clear() }
}
