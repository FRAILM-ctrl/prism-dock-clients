/** Account credentials are encrypted by Electron safeStorage and never exposed to the Host or renderer. */
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { siteIdentity } from './prism-site.mjs'

/** Own one protected credential file; corruption preserves the original bytes for recovery. */
export class AccountVault {
  constructor(filename, protection) { this.filename = filename; this.protection = protection }
  async load() {
    let bytes
    try { bytes = await readFile(this.filename) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
    const value = JSON.parse(this.protection.decryptString(bytes))
    return siteIdentity(value.origin, value.credential, value.userId, value.expiresAt, value.devicePrivate)
  }
  async save(value) {
    if (!this.protection.isEncryptionAvailable()) throw new Error('系统保护存储不可用，登录凭证未保存')
    const encrypted = this.protection.encryptString(JSON.stringify(value))
    await mkdir(dirname(this.filename), { recursive: true })
    const temporary = this.filename + '.new'
    await writeFile(temporary, encrypted, { mode: 0o600 })
    await rename(temporary, this.filename)
  }
  async clear() { try { await unlink(this.filename) } catch (error) { if (error.code !== 'ENOENT') throw error } }
}
