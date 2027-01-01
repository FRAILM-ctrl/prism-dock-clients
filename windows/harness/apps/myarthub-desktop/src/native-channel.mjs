/** Product RPC admission and generation ownership; the official Host owns its transport. */
export class ProductHostChannel {
  constructor(operation) { this.operation = operation; this.pending = new Set(); this.requests = new Map(); this.generation = 0; this.accepting = false }
  open() { this.close(); this.accepting = true }
  close() {
    this.accepting = false
    this.sender = undefined
    for (const request of [...this.requests.values()]) {
      this.reply(request, { error: '工作区正在停止，本次操作已取消；已提交结果请通过原任务回执查询，未重新提交' })
    }
    this.generation++
  }
  send(message) { if (this.accepting) this.sender?.(message) }
  async idle() { await Promise.allSettled([...this.pending]) }
  reply(request, result) {
    if (request.replied) return
    request.replied = true
    if (this.requests.get(request.requestId) === request) this.requests.delete(request.requestId)
    try { request.send({ type: 'myarthub-reply', requestId: request.requestId, ...result }) }
    catch (error) { console.error('Product Host reply failed', error) }
  }
  handle(message, send) {
    if (!message || message.type !== 'myarthub-request' || typeof message.requestId !== 'string'
      || !message.requestId || message.requestId.length > 80 || typeof message.action !== 'string') return false
    const request = { requestId: message.requestId, send, replied: false }
    if (!this.accepting) {
      this.reply(request, { error: '工作区正在停止，本次操作未执行' })
      return true
    }
    if (this.requests.has(message.requestId)) return true
    const allowed = ['initialize', 'confirm-ultra', 'media-open', 'media-close', 'personal-default', 'human-message', 'generate-image', 'cancel-image', 'persistent-interrupt', 'billing-links', 'billing-turn-start', 'billing-turn-end', 'pet-wait']
    if (!allowed.includes(message.action)) {
      this.reply(request, { error: '客户端操作不受支持' })
      return true
    }
    this.requests.set(message.requestId, request)
    this.sender = send
    const generation = this.generation
    const task = (async () => {
      let reply
      try {
        reply = { value: await this.operation(message.action, message.value) }
      } catch (error) { reply = { error: error instanceof Error ? error.message : '客户端操作未完成' } }
      if (this.accepting && generation === this.generation) this.reply(request, reply)
    })()
    this.pending.add(task)
    void task.then(() => { this.pending.delete(task) }, error => { this.pending.delete(task); console.error('Product Host reply failed', error) })
    return true
  }
}
