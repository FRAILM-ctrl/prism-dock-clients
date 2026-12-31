/** Owned startup state and bounded, allowlisted diagnostics. No account or request data is recorded. */
import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
const labels = { login: '检查登录', config: '检查模型配置', profile: '准备本地工作区', host: '启动本地工具', page: '加载工作区界面', ready: '工作区已就绪', error: '工作区启动未完成', idle: '等待登录' }
export class StartupMonitor {
  constructor(changed = () => {}, diagnostic = () => {}, timeoutMs = 180000) {
    this.changed = changed; this.diagnostic = diagnostic; this.timeoutMs = timeoutMs; this.generation = 0; this.reset()
  }
  snapshot() { return { stage: this.stage, label: labels[this.stage], startedAt: this.startedAt, stageStartedAt: this.stageStartedAt, error: this.error ?? '' } }
  reset() { clearTimeout(this.timer); this.generation++; this.stage = 'idle'; this.error = ''; this.startedAt = 0; this.stageStartedAt = 0 }
  begin(stage) { this.reset(); this.startedAt = Date.now(); this.advance(stage); return this.generation }
  advance(stage, timeoutMs = this.timeoutMs) {
    clearTimeout(this.timer); this.stage = stage; this.stageStartedAt = Date.now(); this.error = ''
    this.diagnostic({ event: 'stage', stage, elapsedMs: this.startedAt ? Date.now() - this.startedAt : 0 }); this.changed()
    if (stage === 'ready' || stage === 'idle') return
    const generation = this.generation
    this.timer = setTimeout(() => { if (generation === this.generation) this.fail('该阶段等待超时，可继续等待或重试工作区。', 'timeout') }, timeoutMs)
    this.timer.unref?.()
  }
  fail(message, code = 'startup-failed') {
    clearTimeout(this.timer); this.error = message; this.stage = 'error'
    this.diagnostic({ event: 'failure', code, elapsedMs: this.startedAt ? Date.now() - this.startedAt : 0 }); this.changed()
  }
}
export function sizeWorkspace(window, view) {
  const [width, height] = window.getContentSize()
  const rectangle = { x: 0, y: 0, width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
  view.setBounds(rectangle); return rectangle
}
export class StartupLog {
  constructor(filename) { this.filename = filename; this.pending = Promise.resolve() }
  record(value) {
    // Only explicitly selected scalar metadata crosses this boundary. Never stringify an Error or URL.
    const row = { at: new Date().toISOString() }
    for (const key of ['event', 'stage', 'code']) if (typeof value[key] === 'string' && /^[a-z0-9-]{1,60}$/.test(value[key])) row[key] = value[key]
    for (const key of ['elapsedMs', 'width', 'height', 'exitCode']) if (Number.isFinite(value[key])) row[key] = value[key]
    this.pending = this.pending.catch(() => {}).then(async () => {
      await mkdir(dirname(this.filename), { recursive: true })
      const size = await stat(this.filename).then(info => info.size).catch(() => 0)
      if (size > 262144) await writeFile(this.filename, '')
      await appendFile(this.filename, JSON.stringify(row) + '\n', { mode: 0o600 })
    }).catch(() => {})
    return this.pending
  }
}
