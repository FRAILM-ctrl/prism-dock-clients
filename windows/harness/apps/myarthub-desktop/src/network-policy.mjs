/** Business routing shares the pinned kernel's environment and bypass semantics. */
import { resolveProxyPolicy, proxyForUrl, isLoopbackHost, bypassesProxy } from '../../../packages/util/http-proxy/src/policy.ts'

export function validateSettings(input) {
  if (!input || !['auto', 'manual', 'direct'].includes(input.mode)) throw new Error('网络配置模式无效')
  if (input.mode !== 'manual') return { mode: input.mode }
  const protocol = input.protocol ?? 'http'
  const host = String(input.host ?? '').trim()
  const port = Number(input.port)
  if (!['http','https'].includes(protocol) || !host || /[\s/@?#\\,;=*]/u.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('手动代理需要有效的 HTTP/HTTPS 地址和端口')
  let url
  try { url = new URL(`${protocol}://${host}:${port}`) } catch { throw new Error('代理主机地址无效') }
  if (url.hostname !== host.toLowerCase() || url.username || url.password) throw new Error('代理主机应单独填写，不包含协议、路径或认证信息')
  const bypass = String(input.bypass ?? '').trim()
  if (bypass.length > 4096 || /[\/;<>@?#]/u.test(bypass)) throw new Error('绕过列表仅支持主机、域名、可选端口或 *，不支持 CIDR')
  const username = String(input.username ?? '')
  const password = String(input.password ?? '')
  if (username.length > 1024 || password.length > 4096 || /[\r\n\0]/u.test(username + password)) throw new Error('代理认证信息无效')
  return { mode: 'manual', protocol, host: url.hostname, port, bypass, username, password }
}

export function resolveBusinessPolicy(settings, environment) {
  settings = validateSettings(settings)
  if (settings.mode === 'direct') return { source: 'direct' }
  if (settings.mode === 'manual') {
    const url = new URL(`${settings.protocol}://${settings.host}:${settings.port}`)
    if (settings.username || settings.password) { url.username = encodeURIComponent(settings.username); url.password = encodeURIComponent(settings.password) }
    return { source: 'manual', policy: { httpProxy: url.href.replace(/\/$/u,''), httpsProxy: url.href.replace(/\/$/u,''), noProxy: settings.bypass, source: 'env' } }
  }
  const result = resolveProxyPolicy({ get: name => environment[name] === undefined ? undefined : {value: String(environment[name])} })
  if (result.diagnostics.length) throw new Error(`代理环境变量无效：${result.diagnostics.map(d => d.origin).join('、')}。请修正后重启，或选择手动代理/直连；本次未发起请求。`)
  for(const value of [result.policy.httpProxy,result.policy.httpsProxy]) {
    if(!value) continue
    try { const url=new URL(value);decodeURIComponent(url.username);decodeURIComponent(url.password) }
    catch { throw new Error('代理环境变量的认证信息编码无效，请修正后重启；本次未发起请求。') }
  }
  const noProxy=[environment.no_proxy,environment.NO_PROXY].find(value=>typeof value==='string'&&value.trim())??''
  return result.policy.source === 'env' ? {source:'environment',policy:result.policy} : {source:'system',noProxy}
}

export function routeFor(resolved, input) {
  const url = new URL(input)
  if (!['http:','https:'].includes(url.protocol)) throw new Error('业务网络仅支持 HTTP/HTTPS')
  if (isLoopbackHost(url.hostname) || resolved.source === 'direct') return 'direct'
  if (resolved.source === 'system') return bypassesProxy(resolved.noProxy??'',url)?'direct':'system'
  return proxyForUrl(resolved.policy, url) ?? 'direct'
}

export function proxyConfiguration(route) {
  if (route === 'direct' || route === 'system') return {mode:route}
  const url = new URL(route)
  return {mode:'fixed_servers',proxyRules:`${url.protocol}//${url.host}`}
}

export function safeProxyDescription(value) {
  // PAC output can contain userinfo without a URL scheme. Never forward the endpoints.
  const routes = String(value).split(';').map(part => part.trim().split(/\s/u)[0].toUpperCase())
  const known = routes.filter(route => ['DIRECT','PROXY','HTTP','HTTPS','SOCKS','SOCKS4','SOCKS5','QUIC'].includes(route))
  return known.join(' → ')
}
