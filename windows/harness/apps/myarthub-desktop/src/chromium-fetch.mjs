/** Fetch-shaped streaming adapter over Chromium without an ambient Cookie jar.
 * Omitting ClientRequest.credentials preserves proxy auth while useSessionCookies:false
 * prevents account cookies. session.fetch(credentials:'omit') also disables proxy auth.
 */
export async function resolveProxyWithDeadline(jar, url, timeoutMs=5_000) {
  let timer
  try {
    return await Promise.race([
      jar.resolveProxy(url),
      new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(new DOMException('Proxy resolution timed out','TimeoutError')),timeoutMs)}),
    ])
  } finally { clearTimeout(timer) }
}

export async function chromiumFetch(net, jar, input, options={}, proxyCredentials=()=>undefined) {
  const url=new URL(input).href
  const signal=options.signal
  if(signal?.aborted) return Promise.reject(signal.reason)
  let payload=options.body
  const headers=new Headers(options.headers)
  if(payload instanceof FormData) {
    const encoded=new Request(url,{method:options.method??'POST',body:payload})
    if(!headers.has('content-type')) headers.set('content-type',encoded.headers.get('content-type'))
    payload=Buffer.from(await encoded.arrayBuffer())
    signal?.throwIfAborted()
  }
  return new Promise((resolve,reject)=>{
    let controller,finished=false,settled=false,authAttempted=false
    const request=net.request({url,session:jar,method:options.method??'GET',redirect:options.redirect??'error',useSessionCookies:options.useSessionCookies===true})
    const complete=()=>{finished=true;signal?.removeEventListener('abort',abort)}
    const fail=error=>{if(finished)return;complete();if(!settled)reject(error);else controller?.error(error)}
    const abort=()=>{fail(signal.reason??new DOMException('Cancelled','AbortError'));request.abort()}
    for(const [name,value] of headers) request.setHeader(name,value)
    request.on('login',(info,reply)=>{
      const credentials=proxyCredentials(info)
      if(authAttempted||!credentials){reply();return}
      authAttempted=true;reply(credentials.username,credentials.password)
    })
    request.once('error',fail)
    request.once('abort',()=>{if(!finished)fail(new DOMException('Cancelled','AbortError'))})
    request.once('response',incoming=>{
      const responseHeaders=new Headers()
      for(const [name,value] of Object.entries(incoming.headers)) for(const item of Array.isArray(value)?value:[value]) if(item!==undefined)responseHeaders.append(name,item)
      const empty=[204,205,304].includes(incoming.statusCode)||options.method==='HEAD'
      const body=empty?null:new ReadableStream({
        start(value){
          controller=value
          incoming.on('data',chunk=>{if(finished)return;controller.enqueue(new Uint8Array(chunk));if(controller.desiredSize<=0)incoming.pause()})
          incoming.once('end',()=>{if(finished)return;complete();controller.close()})
          incoming.once('error',fail)
        },
        pull(){incoming.resume()},
        cancel(){complete();request.abort();incoming.destroy()},
      })
      if(empty){incoming.resume();incoming.once('end',complete);incoming.once('error',fail)}
      settled=true
      resolve(new Response(body,{status:incoming.statusCode,statusText:incoming.statusMessage,headers:responseHeaders}))
    })
    signal?.addEventListener('abort',abort,{once:true})
    if(signal?.aborted){abort();return}
    // The upload boundary admits bounded files before FormData serialization.
    if(payload===undefined||payload===null) request.end()
    else if(typeof payload==='string'||ArrayBuffer.isView(payload)||payload instanceof ArrayBuffer) request.end(payload instanceof ArrayBuffer?Buffer.from(payload):payload)
    else {fail(new Error('Unsupported business request body'));request.abort()}
  })
}
