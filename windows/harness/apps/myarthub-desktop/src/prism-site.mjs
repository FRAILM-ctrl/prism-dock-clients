import { deviceId } from './client-gateway.mjs'
import { createHash } from 'node:crypto'

export const sites = ['shenqivip.com', 'shenqivip.net', 'shenqivip.org', 'shenqivip.top', 'hajimivip.xyz'].map(host => `https://${host}`)

export function siteOrigin(value) {
  if (!sites.includes(value)) throw new Error('请选择有效的 Prism Dock 站点')
  return value
}

export function siteIdentity(origin, token, userId, expiresAt, devicePrivate) {
  siteOrigin(origin)
  if (devicePrivate !== undefined) {
    if (!userId || deviceId(devicePrivate) !== token) throw new Error('设备与授权不匹配，请重新登录')
  } else if (typeof token !== 'string' || !/^sk-[a-zA-Z0-9_-]{8,512}$/.test(token)) throw new Error('请检查站点 API 密钥')
  const fingerprint = createHash('sha256').update(token).digest('hex')
  if (userId !== undefined && (!Number.isSafeInteger(userId) || userId <= 0)) throw new Error('授权用户无效')
  const id = userId === undefined ? `key:${fingerprint}` : `user:${userId}`
  const name = userId === undefined ? 'API 密钥' : `用户 ${userId}`
  const lifetime = userId && Number.isSafeInteger(expiresAt) && expiresAt > 0 ? { expiresAt } : {}
  return { origin, credential: token, userId, ...(devicePrivate && { devicePrivate }), ...lifetime, account: { id, name, email: new URL(origin).hostname } }
}
