/** A site returning its home page is reachable but is not a Windows gateway. */
export function gatewayHealth(response) {
  if (response.status === 204 && !response.redirected) return { ok: true, stage: 'http' }
  if (response.status === 407) return { ok: false, stage: 'proxy-auth', message: '代理认证失败，请检查代理用户名和密码' }
  const type = response.headers?.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    return { ok: false, stage: 'gateway', message: '收到了网页，Windows 专属网关应直接返回 HTTP 204。请确认网络是否需要登录，或联系站点管理员检查网关路由' }
  }
  return { ok: false, stage: 'gateway', message: 'Windows 专属网关未直接返回 HTTP 204，请稍后重试或联系站点管理员' }
}

/** Safe user diagnostics never include proxy URLs, passwords or raw HTML. */
export function networkFailure(error, stage='connection') {
  if(error?.name==='MyArtHubNetworkError') return error
  const text=String(error?.message??'')+' '+String(error?.code??'')
  let kind='connection',message='网络连接失败，请检查网络设置和公司代理'
  if(error?.name==='AbortError') {kind='cancelled';message='请求已取消，未自动重新提交'}
  else if(error?.name==='TimeoutError'||/TIMED?_?OUT|TIMEOUT/iu.test(text)) {kind='timeout';message='网络请求超时，请检查代理；未自动重新提交'}
  else if(/CERT_|CERTIFICATE|SSL_/iu.test(text)) {kind='certificate';message='证书验证失败，请由公司管理员确认系统证书信任；TLS 校验保持开启'}
  else if(/PROXY_AUTH|TUNNEL_CONNECTION_FAILED/iu.test(text)) {kind='proxy-auth';message='代理认证或隧道建立失败，请检查代理账号和权限'}
  else if(/PROXY_|PAC_/iu.test(text)) {kind='proxy';message='代理连接失败，请检查代理地址、端口或 PAC 配置'}
  const failure=new Error(message);failure.name='MyArtHubNetworkError';failure.kind=kind;failure.stage=stage
  return failure
}

export async function responseFailure(response, stage='service') {
  let code=''
  try { const body=await response.json();code=String(body.code??body.error?.code??'') } catch { await response.body?.cancel().catch(()=>{}) }
  let kind='service',message='服务请求未完成，请稍后重试'
  if(response.status===407) {kind='proxy-auth';message='代理认证失败，请检查代理用户名和密码'}
  else if(/EMAIL_NOT_VERIFIED|EMAIL_VERIFICATION_REQUIRED/iu.test(code)) {kind='email';message='邮箱尚未验证，请先完成邮箱验证'}
  else if(response.status===401) {kind='credentials';message=stage==='login'?'登录失败：邮箱或密码不正确':'请求未通过鉴权，请检查密钥或模型权限'}
  else if(response.status===403) {kind='permission';message='访问被拒绝，请检查账号权限、邮箱验证或公司网关策略'}
  else if(response.status===429) {kind='rate-limit';message='请求过于频繁，请稍后再试'}
  else if(response.status>=500) message='服务暂时不可用，请稍后重试'
  const error=new Error(message);error.name='MyArtHubNetworkError';error.kind=kind;error.stage=stage;error.status=response.status
  if (response.status === 429) {
    const header = response.headers?.get("retry-after")?.trim()
    const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
    if (Number.isFinite(wait)) error.retryAfterMs = Math.max(0, wait)
  }
  return error
}
