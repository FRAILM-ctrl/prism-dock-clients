/** Which localized copy each stable failure code receives. */
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { LLM_FAILURE_CODES } from '@deepseek-ai/dsh-llm/src/error.ts'
import { describe, expect, it } from 'vitest'
import { FAILURE_RULES, failureCopy } from '../src/client/chat/failure-copy.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locale.ts'

const inChinese = makeTranslate(zh)

/** Codes raised only while registering adapters, listing models, or signing in. */
const OUTSIDE_TURNS = [
  'DISCOVERY_FAILED', 'DISCOVERY_UNSUPPORTED', 'DUPLICATE_ADAPTER', 'DUPLICATE_DIRECTORY', 'DUPLICATE_DISCOVERY',
  'INVALID_ADAPTER', 'INVALID_CATALOG', 'INVALID_DIRECTORY', 'INVALID_DISCOVERY', 'NO_CREDENTIAL_STORE', 'NO_DISCOVERY',
  'REGISTRATION_DISPOSED', 'UNSTORABLE_PROVIDER_ID',
]

describe('failure copy', () => {
  it('classifies every built-in failure code as reaching a Turn or not', () => {
    const classified = [...FAILURE_RULES.keys(), ...OUTSIDE_TURNS]
    expect(Object.keys(LLM_FAILURE_CODES).filter(code => !classified.includes(code))).toEqual([])
    expect(OUTSIDE_TURNS.filter(code => FAILURE_RULES.has(code))).toEqual([])
  })

  it('distinguishes video upload failures from route formatting and does not claim the model saw the video', () => {
    expect(failureCopy('MEDIA_VIDEO_UPLOAD', 'HTTP 503', inChinese).message).toBe('原视频上传未完成，未自动重传或切换读取方式（HTTP 503）')
    expect(failureCopy('MEDIA_VIDEO_FORMAT', '', inChinese).message).toContain('当前线路无法解析视频输入格式')
    expect(failureCopy('MEDIA_TRANSFER_STOPPED', '', inChinese).message).toContain('已停止自动重试')
  })

  it.each(Object.entries({ zh, en, ja, es, fr, de, ru, pt }))('distinguishes Files failures before opening details in %s', (_locale, dictionary) => {
    const t = makeTranslate(dictionary)
    const codes = ['MEDIA_VIDEO_UNSUPPORTED', 'MEDIA_VIDEO_NO_CHANNEL', 'MEDIA_VIDEO_SERVICE', 'MEDIA_VIDEO_SAVE_FAILED',
      'MEDIA_VIDEO_CHANNEL', 'MEDIA_VIDEO_TRANSPORT', 'MEDIA_VIDEO_AUTH_SERVICE', 'MEDIA_VIDEO_FORBIDDEN',
      'MEDIA_VIDEO_PROXY', 'MEDIA_VIDEO_ROUTING', 'MEDIA_VIDEO_TIMEOUT', 'MEDIA_VIDEO_INVALID',
      'MEDIA_VIDEO_FILE', 'MEDIA_VIDEO_ENCODING', 'MEDIA_VIDEO_OFFLINE', 'MEDIA_VIDEO_RECEIPT',
      'MEDIA_VIDEO_AUTH', 'MEDIA_VIDEO_TOO_LARGE', 'MEDIA_VIDEO_LIMITED', 'MEDIA_VIDEO_EXPIRED']
    const rows = codes.map(code => failureCopy(code, 'sensitive text (HTTP 503)', t))
    expect(new Set(rows.map(row => row.message)).size).toBe(codes.length)
    for (const row of rows) {
      expect(row.message.match(/HTTP 503/gu)).toHaveLength(1)
      expect(row.message).not.toContain('message.failure.')
      expect(JSON.stringify(row)).not.toContain('sensitive')
    }
    expect(failureCopy('MEDIA_VIDEO_SERVICE', '', t).message).not.toContain('HTTP')
    expect(failureCopy('MEDIA_VIDEO_SERVICE', 'HTTP 200', t).message).not.toContain('HTTP')
    expect(failureCopy('MEDIA_VIDEO_UPLOAD', 'HTTP 400: not a status suffix', t).message).not.toContain('HTTP')
  })

  it('shows only the cause and observed status, without suggesting a replay of a failed upload', () => {
    expect(failureCopy('MEDIA_VIDEO_NO_CHANNEL', 'HTTP 503', inChinese).message).toBe('当前模型暂无可用的原视频上传渠道（HTTP 503）')
    expect(failureCopy('MEDIA_VIDEO_LIMITED', 'HTTP 429', inChinese).message).toBe('原视频上传请求过于频繁，已被限流（HTTP 429）')
    expect(failureCopy('MEDIA_VIDEO_TIMEOUT', '', inChinese).message).toBe('视频上传或处理超时，未确认上传成功')
    expect(failureCopy('MEDIA_VIDEO_OFFLINE', '', inChinese).message).toBe('未收到上传响应，请检查网络连接')
    expect(failureCopy('MEDIA_VIDEO_RECEIPT', '', inChinese).message).toBe('未收到有效的视频上传回执，无法确认结果')
  })

  it('states the cause and the next step', () => {
    expect(failureCopy('MISSING_CREDENTIAL', 'llm-deepseek: no API key', inChinese)).toEqual({
      cause: '尚未配置 API 密钥',
      message: '尚未配置 API 密钥，请在「设置 → 模型」中添加，或改选其他可用模型',
    })
    expect(failureCopy('RATE_LIMIT', '429 slow down', makeTranslate(en))).toEqual({
      cause: 'Too many requests',
      message: 'Too many requests. Wait a moment, then try again.',
      diagnostic: '429 slow down',
    })
  })

  it('points a signed-in user at the address, because the account sign-in is sent to one origin only', () => {
    expect(failureCopy('ACCOUNT_SIGN_IN_REQUIRED', 'Sign in to DeepSeek', inChinese)).toEqual({
      cause: '需要登录 DeepSeek 账号',
      message: '需要登录 DeepSeek 账号，请登录后重新发送；如已登录，请检查 API 地址',
    })
  })

  it('keeps the HTTP status of an unclassified provider answer', () => {
    expect(failureCopy('HTTP_404', 'not here', inChinese)).toEqual({
      cause: '模型服务拒绝了请求（HTTP 404）',
      message: '模型服务拒绝了请求（HTTP 404），请检查 API 地址和模型',
      diagnostic: 'not here',
    })
  })

  it.each([undefined, 'PLUGIN_EXPLODED', 'constructor'])('reads code %s as an internal error with its diagnostic', (code) => {
    expect(failureCopy(code, 'plugin exploded', inChinese)).toEqual({
      cause: 'DeepSeek Harness 内部出错',
      message: 'DeepSeek Harness 内部出错，请重新发送；多次出现时，请反馈并附上详情',
      diagnostic: 'plugin exploded',
    })
  })

  it.each(['AUTH', 'ACCOUNT_TOKEN_INVALID'])('never offers the text of a rejected credential for %s', (code) => {
    expect(failureCopy(code, 'bad key sk-secret', inChinese)).not.toHaveProperty('diagnostic')
  })

  it('omits an empty diagnostic', () => {
    expect(failureCopy('SERVER', '', inChinese)).not.toHaveProperty('diagnostic')
  })

  it.each(Object.entries({ zh, en, ja, es, fr, de, ru, pt }))('fills the HTTP status and joins the next step in %s', (_locale, dictionary) => {
    const { cause, message } = failureCopy('HTTP_404', '', makeTranslate(dictionary))
    expect(cause).toContain('HTTP 404')
    expect(message).toContain(cause)
    expect(message).toContain(dictionary['message.failureAction.checkAddressAndModel'])
  })

  it.each(Object.entries({ zh, en, ja, es, fr, de, ru, pt }))('never names the Continue button in %s', (_locale, dictionary) => {
    const t = makeTranslate(dictionary)
    expect([...FAILURE_RULES.keys()].filter(code => failureCopy(code, '', t).message.includes('\u25B6'))).toEqual([])
  })
})
