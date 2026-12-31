/** Private parent/Host IPC; neither the renderer nor model arguments can supply a login grant. */
import { randomUUID } from 'node:crypto'
const pending = new Map()
const listeners = new Set()
const policies = new Set()
let initialized
function rejectPending(error) {
  const reason = error instanceof Error ? error : new Error(String(error))
  for (const [requestId, request] of pending) {
    pending.delete(requestId)
    clearTimeout(request.timer)
    request.reject(reason)
  }
}
process.on('disconnect', () => rejectPending(new Error('Prism Dock 宿主连接已断开')))
process.on('error', error => rejectPending(error))
process.on('message', message => {
  if (!message || typeof message !== 'object' || message.type !== 'myarthub-reply') return
  const request = pending.get(message.requestId)
  if (request) { pending.delete(message.requestId); clearTimeout(request.timer); message.error ? request.reject(new Error(message.error)) : request.resolve(message.value) }
})
process.on('message', message => { if (message?.type === 'myarthub-config') for (const listener of listeners) listener(message.value) })
process.on('message', message => { if (message?.type === 'myarthub-default-policy') for (const listener of policies) listener(message.value) })
/** Send one native operation; the parent validates its fixed action and the owning Host process. */
export function nativeRequest(action, value) {
  if (!process.connected || !process.send) return Promise.reject(new Error('Prism Dock 只在专属桌面宿主中运行'))
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('客户端操作结果待确认，未重新提交')) }, 1_620_000)
    pending.set(requestId, { resolve, reject, timer })
    try {
      process.send({ type: 'myarthub-request', requestId, action, value }, error => {
        if (!error) return
        const request = pending.get(requestId)
        if (!request) return
        pending.delete(requestId)
        clearTimeout(request.timer)
        request.reject(error)
      })
    } catch (error) {
      const request = pending.get(requestId)
      if (!request) return
      pending.delete(requestId)
      clearTimeout(request.timer)
      request.reject(error)
    }
  })
}
/** Initialize once for all mounted Prism Dock extensions. */
export function initialization() {
  if (initialized) return initialized
  initialized = nativeRequest('initialize', {}).catch(error => {
    initialized = undefined
    throw error
  })
  return initialized
}
/** Register an official-config replacement without mutating in-flight snapshots. */
export function onConfig(listener) { listeners.add(listener); return () => listeners.delete(listener) }
/** Explicit native recommendation restores do not stop agents or change existing conversation selections. */
export function onDefaultPolicy(listener) { policies.add(listener); return () => policies.delete(listener) }
