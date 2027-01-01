import { windowsPoints } from './windows-points.mjs'
import { installStats } from './install-stats.mjs'

/** One window binding. Timers are idle while hidden; teardown drains writes through OwnedJobs. */
export async function createClientActivity({ account, directory, version, transport, signal, jobs, publish, confirm, now = Date.now }) {
  const stats = await installStats({ directory, origin: account.origin, version, transport, now })
  const notify = () => { if (!signal.aborted) publish() }
  const points = windowsPoints({ account, transport, notify, now })
  let target, timer, visible, checking, reporting, changing = false

  function foreground() {
    return !signal.aborted && target && !target.isDestroyed() && target.isVisible() && !target.isMinimized()
  }
  function pause() {
    clearTimeout(timer)
    visible?.abort()
    visible = undefined
  }
  function detach() {
    pause()
    if (!target) return
    for (const name of ['show', 'focus', 'restore']) target.off(name, resume)
    for (const name of ['hide', 'minimize']) target.off(name, pause)
    target.off('closed', detach)
    target = undefined
  }
  function schedule() {
    clearTimeout(timer)
    if (!visible || !foreground()) return
    let due = Infinity
    if (points && !checking) due = points.due()
    if (!reporting) due = Math.min(due, stats.due())
    if (Number.isFinite(due)) {
      timer = setTimeout(resume, Math.max(0, due - now()))
      timer.unref?.()
    }
  }
  function refreshPoints() {
    if (!points || !foreground()) throw new Error('请在 Windows 客户端使用网站账号登录')
    if (!checking) {
      checking = jobs.run(() => points.refresh(signal)).finally(() => {
        checking = undefined
        schedule()
      })
    }
    return checking
  }
  function resume() {
    if (!foreground()) return
    visible ??= new AbortController()
    if (points && !checking && now() >= points.due()) void refreshPoints().catch(() => {})
    if (!reporting && now() >= stats.due()) {
      reporting = jobs.run(() => stats.report(visible.signal)).finally(() => {
        reporting = undefined
        schedule()
      })
      void reporting.catch(() => {})
    }
    schedule()
  }
  function attach(next) {
    if (target === next || signal.aborted) return
    detach()
    target = next
    for (const name of ['show', 'focus', 'restore']) target.on(name, resume)
    for (const name of ['hide', 'minimize']) target.on(name, pause)
    target.once('closed', detach)
    resume()
  }
  async function setStatistics(value) {
    if (typeof value !== 'boolean' || !foreground() || changing) throw new Error('请在工作区修改匿名统计设置')
    if (value === stats.enabled()) return
    changing = true
    const owner = target
    try {
      if (value && !(await confirm(owner, signal))) return
      if (signal.aborted || (value && (target !== owner || !foreground()))) return
      await stats.setEnabled(value)
    } finally {
      changing = false
      notify()
      resume()
    }
  }
  signal.addEventListener('abort', detach, { once: true })
  return {
    attach, detach, refreshPoints, setStatistics,
    snapshot: () => ({ points: points?.snapshot(), statisticsEnabled: stats.enabled() }),
  }
}
