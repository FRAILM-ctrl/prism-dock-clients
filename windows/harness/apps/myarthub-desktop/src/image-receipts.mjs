import { readdir, readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'

/** Account-owned operation receipts authorize historical image reads and handoffs. */
export class ImageReceipts {
  constructor(directory, accountId) { this.directory = directory; this.accountId = accountId; this.records = new Map(); this.warnings = []; this.running = new Map() }
  async run(key, action) {
    if (this.running.has(key)) return this.running.get(key)
    const job = Promise.resolve().then(action)
    this.running.set(key, job)
    try { return await job } finally { if (this.running.get(key) === job) this.running.delete(key) }
  }
  async load() {
    await mkdir(this.directory, { recursive: true })
    for (const file of (await readdir(this.directory)).filter(file => /^[a-f0-9]{64}\.json$/.test(file))) {
      try {
        const record = JSON.parse(await readFile(join(this.directory, file), 'utf8'))
        if (record.accountId !== this.accountId || typeof record.operationId !== 'string' || !record.operationId || typeof record.sessionId !== 'string' || !record.sessionId ||
          record.assetIds !== undefined && (!Array.isArray(record.assetIds) || record.assetIds.some(id => typeof id !== 'string' || !id)) || this.records.has(record.operationId)) throw new Error('生图任务记录账号或格式不匹配')
        this.records.set(record.operationId, { file, record })
      } catch (error) { this.warnings.push(file) }
    }
  }
  remember(filename, record) { this.records.set(record.operationId, { file: filename.split(/[\\/]/).at(-1), record }) }
  async create(filename, record) {
    await mkdir(this.directory, { recursive: true })
    await writeFile(filename, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    this.remember(filename, record)
    return record
  }
  async settle(operationId, update) {
    const entry = this.records.get(operationId)
    if (!entry) throw new Error('原生图操作记录不存在')
    const writing = (entry.writing ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (entry.record.taskId && update.taskId && entry.record.taskId !== update.taskId) throw new Error('原生图任务编号不匹配，已保留原任务')
      const record = { ...entry.record, ...update, accountId: this.accountId, operationId, sessionId: entry.record.sessionId }
      if (Array.isArray(entry.record.assetIds)) record.assetIds = [...new Set([...entry.record.assetIds, ...(update.assetIds ?? [])])]
      if (entry.record.state === 'succeeded' && (entry.record.assetIds?.length || entry.record.assetsVerified === true)) { record.state = 'succeeded'; record.phase = 'task-settled'; record.assetsVerified = true }
      const file = join(this.directory, entry.file)
      await writeFile(file + '.new', JSON.stringify(record), { mode: 0o600 }); await rename(file + '.new', file)
      entry.record = record
      return record
    })
    entry.writing = writing
    return writing
  }
  task(sessionId, taskId) {
    if (typeof sessionId !== 'string' || typeof taskId !== 'string') throw new Error('图片任务标识无效')
    const entry = [...this.records.values()].find(entry => entry.record.accountId === this.accountId && entry.record.sessionId === sessionId && entry.record.taskId === taskId)
    if (!entry) throw new Error('图片任务不属于此账号和对话')
    return entry.record
  }
  asset(sessionId, assetId) {
    if (typeof sessionId !== 'string' || typeof assetId !== 'string' || !assetId || assetId.length > 200) throw new Error('图片素材标识无效')
    if (![...this.records.values()].some(entry => entry.record.accountId === this.accountId && entry.record.sessionId === sessionId && Array.isArray(entry.record.assetIds) && entry.record.assetIds.includes(assetId))) throw new Error('图片素材不属于此账号和对话')
  }
}
