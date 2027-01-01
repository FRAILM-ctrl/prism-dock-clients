/** Observe each actual model dispatch once, without cloning or buffering its response. */
import { randomUUID } from 'node:crypto'
import { catalogModelId } from './inference-route.mjs'
import { createUsageMeter } from './usage-meter.mjs'

const effortName = /^(none|off|on|enabled|disabled|minimal|low|medium|high|xhigh|max|ultra|persistent|adaptive|auto)$/

function modelName(path, headers, body) {
  const encoded = headers['x-prism-usage-model']
  if (typeof encoded === 'string' && encoded.length <= 1024) {
    const model = Buffer.from(encoded, 'base64url').toString()
    if (catalogModelId.test(model)) return model
  }
  // Local clients predating the projection may only identify the model on the wire.
  let candidate
  if (path.startsWith('/v1beta/')) candidate = path.split('/')[3]?.split(':')[0]
  else if (body.length <= 1_048_576) candidate = JSON.parse(body).model
  return typeof candidate === 'string' && catalogModelId.test(candidate) ? candidate : null
}

/**
 * Start a local write synchronously so a following read queues behind it. A failed
 * observer must not reject the transport, trigger a retry or escape to Electron.
 * @param {Function} record Local history writer that owns its availability warning.
 * @param {Function} collect Collect only the current request's measurements.
 * @returns {Promise<void>} Completion of this observation, not the model request.
 */
export async function reportUsage(record, collect) {
  try { await record(collect()) }
  catch (_unavailable) { /* No retry: the request has already been sent. */ }
}

/**
 * Tap the original byte stream, including intermediate tool rounds. Observation
 * errors must never cause a retry, turn an error into a success or change a byte.
 * @param {object} options Trusted local request metadata. No body is retained.
 * @param {Function} dispatch The single upstream send.
 * @returns {Promise<Response>} Response with original status, headers and bytes.
 */
export async function observeText({ path, headers, body, signal, record }, dispatch) {
  if (!record) return dispatch()
  let model
  try { model = modelName(path, headers, body) } catch (_invalid) { /* A malformed request is the gateway's to reject. */ }
  if (!model) return dispatch()
  const mode = headers['x-prism-usage-effort'] ?? headers['x-prism-thinking']
  const effort = typeof mode === 'string' && effortName.test(mode) ? mode : null
  const at = Date.now()
  let response, meter, onAbort, finished = false
  function finish(fallback) {
    if (finished) return
    finished = true
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    const now = Date.now()
    void reportUsage(record, () => {
      const { terminal, ...usage } = meter?.finish(now, fallback === 'cancelled' || fallback === 'failed') ?? {}
      return { ...usage, at, model, effort, kind: 'text', id: randomUUID(),
        http: response?.status ?? null, elapsedMs: Math.max(0, now - at), status: terminal ?? fallback }
    })
  }
  try {
    response = await dispatch()
  } catch (error) {
    finish(signal?.aborted ? 'cancelled' : 'failed')
    throw error
  }
  if (!response.ok || !response.body) {
    finish(response.ok ? 'ok' : 'failed')
    return response
  }
  try {
    meter = createUsageMeter(path, at)
    const sse = response.headers.get('content-type')?.includes('text/event-stream')
    let output
    const tap = new TransformStream({
      start(controller) { output = controller },
      transform(bytes, controller) {
        try { meter?.push(bytes) } catch { meter = null }
        controller.enqueue(bytes)
      },
      flush() { finish(sse ? 'incomplete' : 'ok') },
      cancel() { finish('cancelled') },
    })
    const forwarded = new Response(tap.readable, { status: response.status, statusText: response.statusText, headers: response.headers })
    // A writable abort also invokes the transformer's cancel hook. Forward source
    // errors separately so only downstream cancellation reaches that hook.
    function interrupt(error) {
      if (finished) return
      output.error(error)
      finish(signal?.aborted ? 'cancelled' : 'failed')
    }
    void response.body.pipeTo(tap.writable, { preventAbort: true }).catch(interrupt)
    // Erroring the tap cancels the source through pipeTo, even during a blocked
    // write. The reader need not wait for the source's cancel promise.
    onAbort = () => interrupt(signal.reason)
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    return forwarded
  } catch {
    finish('incomplete')
    return response
  }
}
