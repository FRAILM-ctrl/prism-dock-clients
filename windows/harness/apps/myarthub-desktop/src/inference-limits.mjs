// Measured after media and reasoning adaptation, before compression.
export const inferenceMax = 128 * 1024 ** 2
export class RequestSizeError extends Error {
  constructor(size, limit) {
    const unit = limit === inferenceMax ? '128 MiB' : String(limit) + ' 字节'
    super('请求体为 ' + size + ' 字节，超过传输上限 ' + unit + '，请缩短视频片段、减少附件或新建对话。')
  }
}
export function checkRequestSize(size, limit = inferenceMax) {
  if (size > limit) throw new RequestSizeError(size, limit)
}
