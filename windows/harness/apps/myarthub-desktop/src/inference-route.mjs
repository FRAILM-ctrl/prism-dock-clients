// Only the optional public route suffix is separated by @. Keep the full ID on the wire.
const suffix = '(?:@(?=[a-z0-9-]{1,32}(?:$|:))[a-z0-9]+(?:-[a-z0-9]+)*)?'
const ordinaryId = '[A-Za-z0-9][A-Za-z0-9._:/-]*' + suffix

// GW18 accepts these 40 Gemini-count names only in JSON. Fixed groups use
// the bare name, auto uses @gemini-count. Keep both out of native URL paths.
const jsonGeminiNames = [
  /\[官逆\]gemini-3\.1-(?:flash-lite|pro-video|pro-extended-tools)/,
  /\[官逆\]gemini-(?:3\.1-pro(?:-preview)?|3\.8-flash)(?:-(?:canvas|deepsearch|extended|tools))?/,
  /\[官逆\]gemini-(?:helium|4-(?:carbon|hydrogen|neon)(?:-tools)?)/,
  /\[aistudio\]gemini-(?:3\.8-flash|4-hydrogen|(?:4-neon|helium)(?:-抗截断)?)/,
  /\[enterprise\]gemini-(?:3\.1-pro-preview|4-(?:argon|carbon|hydrogen|neon))/,
  /\[Vertex AI Express\]gemini-(?:3\.1-pro-preview|4-argon)/,
  /gemini-3\.8-flash-抗截断(?:-s1)?/,
].map(pattern => pattern.source).join('|')
export const catalogModelId = new RegExp('^(?=.{1,191}$)(?:' + ordinaryId + '|(?:' + jsonGeminiNames + ')(?:@gemini-count)?)$')

const geminiSegment = '(?=[^:]{1,191}(?:$|:))[A-Za-z0-9][A-Za-z0-9._-]*' + suffix
export const geminiModelId = new RegExp('^' + geminiSegment + '$')
const geminiPath = new RegExp('^(/v1beta/models/' + geminiSegment + ':(?:generateContent|streamGenerateContent))(\\?alt=sse)?$')

/** Resolve the owned inference routes and SDK query parameters. */
export function inferenceRoute(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || /\\|%(?:2f|5c|2e)/i.test(raw.split('?')[0])) return null
  if (raw.startsWith('/v1beta/')) {
    // Gemini SDKs can encode the delimiter as %40. Do not decode other URL text.
    const match = geminiPath.exec(raw.replace('%40', '@'))
    if (!match || (match[2] && !match[1].endsWith(':streamGenerateContent'))) return null
    return { path: match[1], query: match[2] ?? '' }
  }
  const url = new URL(raw, 'http://127.0.0.1')
  if (!['/v1/chat/completions', '/v1/responses', '/v1/messages'].includes(url.pathname)) return null
  const parameters = [...url.searchParams]
  if (parameters.length && !(url.pathname === '/v1/messages' && parameters.length === 1 && parameters[0][0] === 'beta' && parameters[0][1] === 'true')) return null
  return { path: url.pathname, query: parameters.length ? '?beta=true' : '' }
}

/** Keep desktop failures actionable without changing the original DSH error renderer. */
export function desktopFailure(failure) {
  const message = failure.message ?? ''
  const known = [
    [/DESKTOP_SESSION_(?:REQUIRED|EXPIRED)/, 'MYARTHUB_SESSION', 'Prism Dock 登录已失效，请从「设置」中的账号菜单重新登录。'],
    [/LOCAL_SCOPE_DENIED/, 'MYARTHUB_LOCAL_ACCESS', 'Prism Dock 本地连接已失效，请退出程序后重新打开。'],
    [/DESKTOP_ROUTE_UNSUPPORTED/, 'MYARTHUB_PROTOCOL', 'Prism Dock 协议路径不兼容，请更新客户端。'],
    [/MODEL_NOT_FOUND|MODEL_UNAVAILABLE|MODEL_DISABLED|模型.*(?:不存在|停售)/i, 'MYARTHUB_MODEL', '当前模型已不可用，请重新选择模型。'],
  ]
  for (const [pattern, code, text] of known) if (pattern.test(message)) return { ...failure, code, message: text }
  if (failure.code === 'AUTH') return { ...failure, code: 'MYARTHUB_AUTH', message: 'Prism Dock 调用鉴权未通过。请检查账号会话、该模型的访问权限或服务端渠道配置。' }
  return failure
}
