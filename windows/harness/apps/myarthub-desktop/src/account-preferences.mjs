/** Account defaults are optional at boot, but an unreadable budget must never be treated as permission to dispatch. */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { imageCostUnits } from './image-grants.mjs'

const warning = '本地偏好无法读取或已变化，原文件已保留。请检查 preferences.json 后重启。'

async function source(path) {
  try { return await readFile(path, 'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

/** Keep the last committed selection in memory. Do not replace an unreadable or concurrently edited preference file. */
export class AccountPreferences {
  constructor(filename) {
    this.filename = filename
    this.value = { manualDefault: false }
    this.pending = Promise.resolve()
  }

  async load() {
    try {
      this.original = await source(this.filename)
      if (this.original === undefined) return
      const saved = JSON.parse(this.original)
      if (!saved || typeof saved !== 'object' || Array.isArray(saved) ||
        saved.manualDefault !== undefined && typeof saved.manualDefault !== 'boolean') throw new Error(warning)
      if (saved.imageBudgetCny != null) imageCostUnits(saved.imageBudgetCny)
      this.value = { manualDefault: false, ...saved }
    } catch { this.warning = warning }
  }

  async check() {
    if (this.warning) throw new Error(this.warning)
    try { if (await source(this.filename) === this.original) return }
    catch (_unreadable) { /* A locked or unreadable file must not be overwritten either. */ }
    this.warning = warning
    throw new Error(warning)
  }

  setManual(manualDefault) {
    const write = async () => {
      await this.check()
      const next = { ...this.value, manualDefault }
      const contents = JSON.stringify(next)
      const temporary = this.filename + '.' + randomUUID() + '.new'
      try {
        await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
        await this.check()
        await rename(temporary, this.filename)
      } catch { throw new Error(this.warning || '无法保存本地偏好，请检查磁盘空间及文件权限。') }
      this.original = contents
      this.value = next
    }
    this.pending = this.pending.then(write, write)
    return this.pending
  }
}
