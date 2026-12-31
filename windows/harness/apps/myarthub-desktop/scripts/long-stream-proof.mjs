/** Real wall-clock, zero-cost timeout proof against a loopback mock gateway. */
import { createServer } from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createBroker } from '../src/broker.mjs'
import { fetch, Agent } from 'undici'
const duration = Number(process.env.MYARTHUB_PROOF_DELAY_SECONDS ?? 1500)
if (!Number.isInteger(duration) || duration < 1 || duration > 1500) throw new Error('Invalid proof duration')
const calls = new Map(), timers = new Set()
const mock = createServer(async (request, response) => {
  for await (const _chunk of request) { /* Consume the request before the simulated thinking pause. */ }
  calls.set(request.url, (calls.get(request.url) ?? 0) + 1)
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  response.write(': mock thinking started\n\n')
  const timer = setTimeout(() => {
    timers.delete(timer)
    response.end(request.url.endsWith('/responses') ? 'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n' :
      request.url.endsWith('/messages') ? 'event: message_stop\ndata: {"type":"message_stop"}\n\n' : 'data: [DONE]\n\n')
  }, duration * 1000)
  timers.add(timer)
})
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
const ledger = await mkdtemp(join(tmpdir(), 'myarthub-long-proof-'))
const broker = await createBroker(`http://127.0.0.1:${mock.address().port}`, { credential: 'mahd_' + 'f'.repeat(43) }, undefined, ledger)
const dispatcher = new Agent({ headersTimeout: 1_620_000, bodyTimeout: 1_620_000 })
const started = performance.now()
console.log(JSON.stringify({ started: new Date().toISOString(), durationSeconds: duration, paidCalls: 0, originalDshModified: false }))
try {
  const results = await Promise.all(['/v1/responses', '/v1/messages', '/v1/chat/completions'].map(async (path, index) => {
    const response = await fetch(broker.origin + path, { method: 'POST', body: '{"stream":true}', dispatcher, signal: AbortSignal.timeout(1_620_000), headers: {
      authorization: 'Bearer ' + broker.access, 'x-myarthub-epoch': broker.epoch, 'x-myarthub-request-id': String(index + 1).repeat(64),
    } })
    const body = await response.text()
    if (response.status !== 200 || !body.includes(path.endsWith('/responses') ? 'response.completed' : path.endsWith('/messages') ? 'message_stop' : '[DONE]')) throw new Error('Missing terminal stream event')
    return { path, status: response.status, gatewayPosts: calls.get('/api/desktop' + path), elapsedSeconds: (performance.now() - started) / 1000 }
  }))
  if (results.some(result => result.gatewayPosts !== 1)) throw new Error('Unexpected client retry')
  const result = { thinkingPauseSeconds: duration, paidCalls: 0, results }
  if (process.env.MYARTHUB_PROOF_RESULT) await writeFile(process.env.MYARTHUB_PROOF_RESULT, JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  for (const timer of timers) clearTimeout(timer)
  await broker.close(); await dispatcher.close(); await new Promise(resolve => mock.close(resolve))
}
