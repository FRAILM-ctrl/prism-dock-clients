/** One native image operation owns a finite deadline, including its recovery and preview reads. */
export const IMAGE_EXECUTION_TIMEOUT_MS = 25 * 60 * 1000

/** Await an abortable worker; callers must also pass the same signal to its underlying I/O.
 * @param signal Shared image execution signal.
 * @param action Worker to start while the signal remains active.
 * @returns The worker result, or the original cancellation reason.
 */
export async function awaitImageWork(signal, action) {
  signal.throwIfAborted()
  let aborted
  const cancellation = new Promise((_resolve, reject) => {
    aborted = () => reject(signal.reason)
    signal.addEventListener('abort', aborted, { once: true })
  })
  try {
    return await Promise.race([Promise.resolve().then(() => { signal.throwIfAborted(); return action() }), cancellation])
  } finally { signal.removeEventListener('abort', aborted) }
}

/** Bind all workers to one deadline; durable finalization remains outside the aborted I/O scope.
 * @param deps Native account services, optionally already bound to an image execution.
 * @param action Workflow using the bound services.
 * @returns The workflow result.
 */
export async function withImageExecution(deps, action) {
  if (deps.imageExecution) return action(deps)
  const controller = new AbortController()
  const deadlineAt = Math.min(Date.now() + IMAGE_EXECUTION_TIMEOUT_MS, Number.isFinite(deps.deadlineAt) ? deps.deadlineAt : Infinity)
  const timeout = setTimeout(() => controller.abort(Object.assign(new Error('生图处理已达到25分钟上限；未提交请求已停止，原任务可继续查询'), { code: 'IMAGE_DEADLINE' })), Math.max(0, deadlineAt - Date.now()))
  timeout.unref?.()
  const signal = deps.signal ? AbortSignal.any([deps.signal, controller.signal]) : controller.signal
  const scoped = { ...deps, signal, deadlineAt, imageExecution: true,
    assertCurrent() { deps.assertCurrent(); signal.throwIfAborted() },
    request: (path, options = {}) => awaitImageWork(signal, () => deps.request(path, { ...options, signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal })),
    upload: (record, data, receiptOnly) => awaitImageWork(signal, () => deps.upload(record, data, receiptOnly, signal)),
    confirm: value => awaitImageWork(signal, () => deps.confirm(value, signal)),
    // Observation owns receipt commits and must finish those writes during cancellation.
    observe: (result, record, publish = scoped.publish) => deps.observe(result, record, signal, publish),
  }
  try { return await action(scoped) }
  finally { clearTimeout(timeout); controller.abort(new Error('图片操作已结束')) }
}
