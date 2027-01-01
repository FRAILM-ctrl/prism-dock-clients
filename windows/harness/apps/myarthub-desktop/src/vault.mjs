/** Account credentials are encrypted by Electron safeStorage and never exposed to the Host or renderer. */
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { siteIdentity } from './prism-site.mjs'
import { deviceId, exchangeDevice, legacyDeviceRoute } from './client-gateway.mjs'

const restore = value => siteIdentity(value.origin, value.credential, value.userId, value.expiresAt, value.devicePrivate)
const same = (a, b) => a?.userId === b.userId && a.origin === b.origin
const empty = () => ({ version: 2, active: null, devices: [] })
export const pendingNotice = '本机已退出，网站尚未确认停用。请联网重试，或先在网站禁用客户端授权。'

async function stopDevice(item, transport, signal, confirmLegacy) {
  try {
    const timeout = AbortSignal.timeout(6000)
    const response = await exchangeDevice(item.origin, item.devicePrivate, {
      body: '{}', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }, transport, 'deactivate')
    if (response.status === 204) return true
    if (await legacyDeviceRoute(response) && confirmLegacy) {
      signal?.throwIfAborted()
      const acknowledged = await confirmLegacy(item.origin)
      signal?.throwIfAborted()
      return acknowledged === true
    }
  } catch { /* Keep the pending marker if the website cannot confirm. */ }
  return false
}

/** Own one protected credential file; corruption preserves the original bytes for recovery. */
export class AccountVault {
  constructor(filename, protection) { this.filename = filename; this.protection = protection }
  // Version 1 was a single active account. A dormant identity is NEVER an
  // active account and contains no bearer token, session or model directory.
  async readState() {
    let bytes
    try { bytes = await readFile(this.filename) } catch (error) { if (error.code === 'ENOENT') return empty(); throw error }
    const value = JSON.parse(this.protection.decryptString(bytes))
    if (value.version !== 2) return { ...empty(), active: restore(value) }
    const state = empty()
    if (value.active) state.active = restore(value.active)
    for (const { origin, userId, devicePrivate, pending } of value.devices) {
      const device = siteIdentity(origin, deviceId(devicePrivate), userId, undefined, devicePrivate)
      if (typeof pending !== 'boolean' || state.devices.some(item => same(item, device)) ||
          same(state.active, device) || (state.active && pending)) throw new Error('设备授权记录不一致，请检查保护存储')
      state.devices.push({ origin, userId, devicePrivate, pending })
    }
    return state
  }
  async load() { return (await this.readState()).active }
  async dormant(origin) {
    const state = await this.readState()
    if (state.devices.some(item => item.pending)) throw new Error(pendingNotice)
    return state.devices.filter(item => item.origin === origin).map(({ devicePrivate, userId }) =>
      siteIdentity(origin, deviceId(devicePrivate), userId, undefined, devicePrivate))
  }
  async save(value) {
    const state = await this.readState()
    if (state.devices.some(item => item.pending)) throw new Error(pendingNotice)
    state.active = restore(value)
    state.devices = state.devices.filter(item => !same(item, value))
    await this.writeState(state)
  }
  // Lock the local session before the network call. A crash or offline logout
  // leaves a sealed retry marker, never an apparently successful sign-out on the server.
  async suspend(value, transport) {
    if (!value?.devicePrivate) { await this.clear(); return true }
    const device = restore(value)
    const state = await this.readState()
    if (state.active && (!same(state.active, device) || state.active.credential !== device.credential)) {
      throw new Error('账号状态已变化，请重新确认退出')
    }
    state.active = null
    state.devices = state.devices.filter(item => !same(item, device))
    state.devices.push({ origin: device.origin, userId: device.userId, devicePrivate: device.devicePrivate, pending: true })
    await this.writeState(state)
    return this.finishSignOut(transport)
  }
  // A successful exchange can precede a local disk/OS protection failure.
  // Even if the newly approved identity cannot be persisted, attempt to
  // withdraw ONLY that device's grant, never the currently stored account.
  async cancelLogin(value, transport) {
    if (!value?.devicePrivate) return
    const device = restore(value)
    let done
    try { done = await this.suspend(device, transport) }
    catch {
      if (!await stopDevice(device, transport)) throw new Error('登录未完成，网站尚未确认停用，请在网站禁用本次客户端授权')
      throw new Error('本次授权已停用，但本机未能保存设备身份，请检查系统保护存储')
    }
    if (!done) throw new Error(pendingNotice)
  }
  async finishSignOut(transport, signal, confirmLegacy) {
    const state = await this.readState()
    for (const item of state.devices) {
      if (!item.pending) continue
      try {
        if (!await stopDevice(item, transport, signal, confirmLegacy)) return false
        item.pending = false
        await this.writeState(state)
      } catch { return false }
    }
    return true
  }
  async clear() {
    const state = await this.readState()
    if (state.devices.length) return this.writeState({ ...state, active: null })
    try { await unlink(this.filename) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  async writeState(value) {
    if (!this.protection.isEncryptionAvailable()) throw new Error('系统保护存储不可用，登录凭证未保存')
    const encrypted = this.protection.encryptString(JSON.stringify(value))
    await mkdir(dirname(this.filename), { recursive: true })
    const temporary = this.filename + '.new'
    await writeFile(temporary, encrypted, { mode: 0o600 })
    await rename(temporary, this.filename)
  }
}
