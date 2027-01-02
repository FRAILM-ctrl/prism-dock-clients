// Only these reasons may cross Files -> loopback -> chat. Never forward a
// response body: it can contain file data, paths, provider details or tokens.
const reasons = new Map([
  ['unsupported', ['MEDIA_VIDEO_UNSUPPORTED', '当前线路不支持原视频上传，请切换到支持原视频的线路']],
  ['unavailable', ['MEDIA_VIDEO_NO_CHANNEL', '当前模型暂无可用的原视频上传渠道']],
  ['service', ['MEDIA_VIDEO_SERVICE', '原视频上传服务异常，未确认上传成功']],
  ['channel', ['MEDIA_VIDEO_CHANNEL', '当前线路暂不提供原视频上传']],
  ['transport', ['MEDIA_VIDEO_TRANSPORT', '站点的视频传输服务暂不可用']],
  ['authorization', ['MEDIA_VIDEO_AUTH_SERVICE', '站点的视频授权服务暂不可用']],
  ['save_failed', ['MEDIA_VIDEO_SAVE_FAILED', '文件可能已上传，但站点未保存读取授权，请勿重复上传']],
  ['auth', ['MEDIA_VIDEO_AUTH', '请重新确认站点授权后再上传视频']],
  ['forbidden', ['MEDIA_VIDEO_FORBIDDEN', '站点拒绝了视频上传请求，请检查上传权限']],
  ['proxy', ['MEDIA_VIDEO_PROXY', '上传连接需要代理认证，请检查代理设置']],
  ['routing', ['MEDIA_VIDEO_ROUTING', '视频上传请求被发往错误的服务器']],
  ['timeout', ['MEDIA_VIDEO_TIMEOUT', '视频上传或处理超时，结果未确认']],
  ['invalid', ['MEDIA_VIDEO_INVALID', '视频上传参数无效或请求体不符合要求']],
  ['file', ['MEDIA_VIDEO_FILE', '视频无法读取或上传格式不受支持']],
  ['encoding', ['MEDIA_VIDEO_ENCODING', '站点未能编码视频上传请求']],
  ['too_large', ['MEDIA_VIDEO_TOO_LARGE', '上传请求超过当前线路的大小限制']],
  ['limited', ['MEDIA_VIDEO_LIMITED', '原视频上传请求过于频繁']],
  ['offline', ['MEDIA_VIDEO_OFFLINE', '视频上传结果未知，请检查网络']],
  ['receipt', ['MEDIA_VIDEO_RECEIPT', '站点未返回有效的视频文件编号或读取授权']],
  ['expired', ['MEDIA_VIDEO_EXPIRED', '先前的视频引用已失效，请重新确认']],
  ['transfer', ['MEDIA_TRANSFER_STOPPED', '音视频请求未完成，已停止自动重试']],
  ['unknown', ['MEDIA_VIDEO_UPLOAD', '未确认原视频上传成功，未自动重传或改用本地读取。']],
])

// Older gateways did not give the upload controller its own stable codes.
// Only recognize exact message/status pairs, never echo the message.
const controllerErrors = new Map([
  ['unsupported video upload model', [400, 'unsupported']],
  ['invalid or oversized video upload', [400, 'invalid']],
  ['multipart video required', [400, 'invalid']],
  ['invalid video fields', [400, 'invalid']],
  ['invalid video parameters', [400, 'invalid']],
  ['unsupported video format', [400, 'file']],
  ['unreadable video', [400, 'file']],
  ['upload requires a compatible single-key channel', [409, 'unsupported']],
  ['this channel does not support Astra Files', [409, 'unsupported']],
  ['this channel does not support Gemini Files', [409, 'unsupported']],
  ['video encoding failed', [500, 'encoding']],
  ['invalid video transport', [500, 'transport']],
  ['video upload outcome unknown', [502, 'receipt']],
  ['video upload could not be confirmed', [502, 'receipt']],
  ['Gemini video upload outcome unknown; do not automatically retry', [502, 'receipt']],
  ['Gemini video not ready or invalid file reference', [502, 'receipt']],
  ['Gemini video already expired', [502, 'expired']],
  ['video upload unavailable on this channel', [503, 'channel']],
  ['invalid Gemini video channel', [503, 'channel']],
  ['video transport unavailable', [503, 'transport']],
  ['video authorization store unavailable', [503, 'authorization']],
  ['video upload authorization could not be saved; do not automatically retry', [503, 'save_failed']],
])
const diagnosticStatuses = new Set(Array.from(controllerErrors.values(), ([status]) => status))

export const needsUploadDiagnostic = status => diagnosticStatuses.has(status)

export function uploadReason(status, error) {
  if (error?.type !== 'video_upload_error' && error?.type !== 'new_api_error') return
  if (status === 409 && error.code === 'video_input_unsupported') return 'unsupported'
  if (error.type === 'video_upload_error') {
    // The controller also uses video_input_unavailable for transport and
    // storage failures. In particular, the file may already have been saved.
    const entry = controllerErrors.get(error.message)
    return entry && entry[0] === status ? entry[1] : undefined
  }
  if (status !== 503) return
  if (error.code === 'video_input_unavailable') return 'unavailable'
  // The legacy distributor uses model_not_found for both no candidates and
  // a failed lookup. Match only the no-candidate templates, not arbitrary 503s.
  if (error.code === 'model_not_found' && typeof error.message === 'string' &&
      /^(?:No available channel for model .+ under group |分组 .+ 下模型 .+ 无可用渠道|分組 .+ 下模型 .+ 無可用管道)/u.test(error.message)) {
    return 'unavailable'
  }
}

export function errorStatus(value) {
  return Number.isInteger(value) && value >= 400 && value <= 599 ? value : undefined
}

// The local Fetch client hides 407 and can replay POST on 421. Neither is
// an instruction to the desktop SDK. Tunnel only those two through a local
// 502, with the actual status in the typed envelope. Never replay Files.
export function uploadWireStatus(status) {
  return status === 407 || status === 421 ? 502 : status
}

function defaultReason(status) {
  if (status === 401) return 'auth'
  if (status === 403) return 'forbidden'
  if (status === 407) return 'proxy'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 413) return 'too_large'
  if (status === 415) return 'file'
  if (status === 421) return 'routing'
  if (status === 429) return 'limited'
  return status >= 500 ? 'service' : 'unknown'
}

export class VideoUploadError extends Error {
  constructor(status, reason = defaultReason(status)) {
    const http = errorStatus(status)
    const [, detail] = reasons.get(reason)
    const summary = reason === 'expired' || reason === 'transfer' ? '媒体请求未完成' : '整片上传未完成'
    super(summary + (http ? '（HTTP ' + http + '）' : '') + '，' + detail + (reason === 'unknown' ? '' : '。未自动重传。'))
    this.name = 'VideoUploadError'
    this.status = http
    this.reason = reason
  }

  brokerError() {
    const error = {code:'MEDIA_INPUT_ERROR', type:'video_upload_error', upload_reason:this.reason, status:this.status, message:this.message}
    const wire = uploadWireStatus(this.status)
    if (wire !== this.status) error.wire_status = wire
    return error
  }
}

// Responses prefixes its JSON with "API error (status):"; Gemini can return
// the JSON alone. Decode our own envelope, not free text from a model endpoint.
export function localMediaError(message) {
  if (message.length > 4096) return
  const start = message.indexOf('{')
  if (start < 0 || (start !== 0 && !/^(?:[\w.-]+ )?API error \([45]\d{2}\):\s*$/iu.test(message.slice(0, start)))) return
  // Legacy SDK diagnostics may append a trace field after the JSON.
  const end = message.lastIndexOf('}') + 1
  if (end <= start || !/^(?:\s+trace=\S+)?\s*$/u.test(message.slice(end))) return
  let payload
  try { payload = JSON.parse(message.slice(start, end)) } catch { return }
  const error = payload?.error ?? payload
  if (error?.code === 'MEDIA_INPUT_ERROR') return error
}

export function videoUploadFailure(error, reportedStatus) {
  // No inner HTTP status means the upload was stopped locally. Otherwise
  // prefer the SDK's observed status over a contradictory JSON field.
  const inner = errorStatus(error.status)
  const tunneled = inner && error.wire_status === 502 && reportedStatus === 502 && uploadWireStatus(inner) !== inner
  let status = tunneled ? inner : reportedStatus ?? inner
  if (!inner && reportedStatus === 400) status = undefined
  const reason = inner === status ? reasons.get(error.upload_reason) : undefined
  const [code, detail] = reason ?? reasons.get('unknown')
  if (!status) return {code, message:detail}
  return {code, status, message:detail + ' (HTTP ' + status + ')'}
}

// An older broker only included the inner status and fixed copy in its text.
export function legacyVideoUploadReason(message) {
  for (const [status, reason] of controllerErrors.values()) {
    if (status !== 503) continue
    const [, detail] = reasons.get(reason)
    if (message.startsWith('整片上传未完成（HTTP 503），' + detail + '。')) return detail
  }
}
