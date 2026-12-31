// Each worker belongs to one broker and one login. It receives no account secrets.
const { parentPort } = require('node:worker_threads')
const { createHash } = require('node:crypto')
const z = require('node:zlib')
const cache = new Map()
const ttl = 600000
let bytes = 0
const hash = b => createHash('sha256').update(b).digest('hex')
function remove(key) {
  const prev = cache.get(key)
  if (prev) bytes -= prev.body.length
  cache.delete(key)
}
setInterval(() => {
  for (const [key, v] of cache) if (v.until <= Date.now()) remove(key)
}, 30000).unref()
function common(a, b, max, tail) {
  let n = 0
  const part = (x,s) => tail ? x.subarray(x.length-n-s,x.length-n) : x.subarray(n,n+s)
  for (let step = 65536; step >= 1; step /= 2)
    while (n+step <= max && part(a,step).equals(part(b,step))) n += step
  return n
}
function encode({data,scope,delta,compress}) {
  const body = Buffer.from(data.buffer,data.byteOffset,data.byteLength)
  let payload = body, base, key, zipped = false
  if (delta && scope && body.length >= 32768) {
    // The model is in the Gemini path or in the JSON root, never inferred from user text.
    const model = scope.includes('/v1beta/') ? '' : JSON.parse(body).model
    if (typeof model === 'string') {
      key = hash(JSON.stringify([scope, model]))
      const prev = cache.get(key)
      if (prev && prev.until > Date.now()) {
        const len = Math.min(prev.body.length, body.length)
        const head = common(prev.body, body, len, false)
        const tail = common(prev.body, body, len-head, true)
        if (head+tail-8 >= Math.max(8192,body.length/10)) {
          payload = Buffer.allocUnsafeSlow(8+body.length-head-tail)
          payload.writeUInt32BE(head)
          payload.writeUInt32BE(tail,4)
          body.copy(payload,8,head,body.length-tail)
          base = prev.version
        }
      }
    }
  }
  const size = payload.length
  if (compress && size >= 16384 && z.zstdCompressSync) {
    const level = size >= 1024*1024 && (payload.includes('base64') || payload.includes('inlineData') || payload.includes('input_audio')) ? 1 : 3
    const out = z.zstdCompressSync(payload,{params:{[z.constants.ZSTD_c_compressionLevel]:level}})
    if (out.length <= .95*size) { payload = out; zipped = true }
  }
  if (!key && !zipped) return null
  return { key, base, size, zipped, digest:hash(body), packet:payload === body ? null : payload }
}
parentPort.on('message', msg => {
  if (msg.ack) {
    const {key,version,data} = msg
    // Late acknowledgements can evict a newer local snapshot, but cannot alias its version.
    remove(key)
    if (!data) return
    while (cache.size && bytes + data.byteLength > 128*1024*1024) remove(cache.keys().next().value)
    const body = Buffer.from(data.buffer,data.byteOffset,data.byteLength)
    cache.set(key,{version,body,until:Date.now()+ttl})
    bytes += body.length
    return
  }
  const start = performance.now()
  try { parentPort.postMessage({id:msg.id,result:encode(msg),ms:performance.now()-start}) }
  catch { parentPort.postMessage({id:msg.id,failed:true}) }
})
