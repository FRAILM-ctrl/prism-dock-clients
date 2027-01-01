import { inferenceMax } from './inference-limits.mjs'
import { Worker } from 'node:worker_threads'
import { randomBytes } from 'node:crypto'

const id = () => randomBytes(16).toString('hex')
const version = /^[a-f0-9]{32}$/
export function transferState() {
  return { mode:'auto', caps:'', raw:0, sent:0, saved:0, tasks:0, listeners:new Set() }
}
export function learnTransfer(state,response) {
  const value = response.headers.get('x-mah-transport')
  if (value != null) state.caps = /^v1( zstd)?( delta)?$/.test(value) ? value : ''
}
export function createTransfer(transport, state, endpoint, credential) {
  let instance = id(), worker, closed = false, pendingBytes = 0, generation = 0
  const activeScopes = new Set()
  const pending = new Map(), failures = {delta:0,zstd:0}, pause = {delta:0,zstd:0}
  function acknowledge(key, next) {
    if (!key) return
    try { worker?.postMessage({ ack:true, key, ...next }) }
    catch { reset() } // Drop the unusable delta cache, never repeat a delivered request.
  }
  function reset() {
    generation++
    const old = worker
    worker = undefined
    for (const finish of [...pending.values()]) finish(null)
    old?.terminate().catch(()=>{})
  }
  function forget() {
    const previous = instance
    instance = id()
    reset()
    if (state.caps.includes('delta')) {
      void Promise.resolve().then(()=>transport(new URL('/api/desktop/transport/forget',endpoint),{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),body:'{}',
        headers:{authorization:'Bearer '+credential,'content-type':'application/json','x-mah-instance':previous}
      })).then(r=>r.body?.cancel()).catch(()=>{})
    }
  }
  state.listeners.add(forget)
  function fail(kind) {
    if (++failures[kind] >= 2) { pause[kind]=Date.now()+600000; failures[kind]=0 }
  }
  async function prepare(msg,signal) {
    if (pending.size >= 4 || pendingBytes+msg.data.length>inferenceMax) return null
    if (!worker) {
      const current = new Worker(new URL('./transfer-worker.cjs', import.meta.url))
      worker = current
      current.on('message',m=>pending.get(m.id)?.(m))
      const broken = ()=>{ if(worker===current) reset() }
      current.on('error',broken)
      current.on('exit',broken)
      current.unref()
    }
    return new Promise(resolve=>{
      const cancel = ()=>finish(null)
      const timer = setTimeout(cancel,Math.min(2000,120+msg.data.length/30000))
      function finish(value) {
        if (!pending.delete(msg.id)) return
        pendingBytes-=msg.data.length
        clearTimeout(timer)
        signal?.removeEventListener('abort',cancel)
        resolve(value)
      }
      pending.set(msg.id,finish)
      pendingBytes+=msg.data.length
      signal?.addEventListener('abort',cancel,{once:true})
      try { worker.postMessage(msg) } catch { cancel() }
    })
  }
  async function send(url, options, session) {
    const {body,signal} = options
    const wire = id(), startGeneration = generation
    // Parallel turns may share a base. Only one of them may advance that chain.
    const scope = JSON.stringify([session,url.pathname,url.search])
    const delta = !activeScopes.has(scope) && state.mode==='auto' && !!session && state.caps.includes('delta') && Date.now()>=pause.delta
    const compress = state.mode!=='off' && state.caps.includes('zstd') && Date.now()>=pause.zstd
    if (delta) activeScopes.add(scope)
    let plan, sent=0, elapsed=0
    if ((delta || compress) && body.length>=16384 && !closed) {
      try {
        const job = await prepare({id:wire,scope,
          data:body,delta,compress},signal)
        if (!job || job.failed) fail(compress?'zstd':'delta')
        else if (startGeneration===generation) { plan=job.result;elapsed=job.ms }
      } catch { fail(compress?'zstd':'delta') }
    }
    const post = async (target, payload, headers) => {
      signal?.throwIfAborted()
      if (closed) throw new Error('客户端会话已结束')
      sent+=payload.length
      const response = await transport(target,{...options,body:payload,headers})
      learnTransfer(state,response)
      return response
    }
    try {
      if (!plan) return await post(url,body,options.headers)
      const {key,base,zipped,digest,packet} = plan
      const target = new URL(url)
      const headers = {...options.headers,'x-mah-wire':wire,'x-mah-size':String(body.length),
        'x-mah-sha256':digest,'x-mah-encode-ms':elapsed.toFixed(2)}
      if(key) Object.assign(headers,{'x-mah-instance':instance,'x-mah-scope':key})
      if(base) {
        target.pathname=target.pathname.replace('/api/desktop/','/api/desktop/delta/')
        headers['x-mah-base']=base
        headers['content-type']='application/vnd.myarthub.delta-v1'
      }
      if(zipped) headers['content-encoding']='zstd'
      const response=await post(target,packet?Buffer.from(packet.buffer,packet.byteOffset,packet.byteLength):body,headers)
      const reject=response.headers.get('x-mah-undispatched')
      const reason=reject===wire+'.delta'?'delta':reject===wire+'.zstd'?'zstd':null
      // A generic HTTP status, broken SSE, missing ACK or a transport error never causes replay.
      if(response.status===409 && reason && (reason==='delta'?base:zipped)) {
        fail(reason)
        await response.body?.cancel().catch(()=>{})
        acknowledge(key)
        return await post(url,body,{...options.headers,'x-mah-fallback':wire})
      }
      if(response.ok && startGeneration===generation){
        if(base)failures.delta=0
        if(zipped)failures.zstd=0
        const v=response.headers.get('x-mah-base')
        acknowledge(key, {version:v,data:version.test(v??'')?body:undefined})
      }
      return response
    } finally {
      if (delta) activeScopes.delete(scope)
      if(sent) {state.raw+=body.length;state.sent+=sent;state.saved=state.raw-state.sent;state.tasks++}
    }
  }
  return {send,close(){closed=true;state.listeners.delete(forget);reset()}}
}
