import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createTransfer,transferState} from '../src/transfer.mjs'
import {zstdDecompressSync} from 'node:zlib'
import {createHash} from 'node:crypto'

function fixture(t) {
  const state=transferState(), requests=[], base=new Map()
  const url=new URL('https://fixture.invalid/api/desktop/v1/responses')
  let count=0
  const ctx={state,requests,reply:null}
  const sender=createTransfer(async(u,{headers:h,body})=>{
    requests.push({url:u.pathname,headers:h})
    if(ctx.reply)return ctx.reply(h)
    let b=h['content-encoding']?zstdDecompressSync(body):body
    if(h['x-mah-base']){
      const prev=base.get(h['x-mah-base'])
      b=Buffer.concat([prev.subarray(0,b.readUInt32BE()),b.subarray(8),prev.subarray(prev.length-b.readUInt32BE(4))])
    }
    if(h['x-mah-wire'])assert.equal(createHash('sha256').update(b).digest('hex'),h['x-mah-sha256'])
    const token=(++count).toString().padStart(32,'0')
    base.set(token,b)
    return new Response(b,{headers:{'x-mah-base':token,'x-mah-transport':'v1 zstd delta'}})
  },state,url.origin,'sample')
  t.after(()=>sender.close())
  ctx.send=async(session='one',model='a',n=0,signal)=>{
    const body=Buffer.from(JSON.stringify({model,input:['测试'.repeat(6000),n],tools:[{name:'read'}]}))
    const r=await sender.send(url,{body,headers:{},signal},session)
    if(r.ok)assert.ok(Buffer.from(await r.arrayBuffer()).equals(body))
    return r
  }
  return ctx
}

test('negotiation, model and branch isolation, no shared data in compression-only mode',async t=>{
  const {send,state,requests}=fixture(t)
  await send()
  assert.equal(requests[0].headers['x-mah-wire'],undefined)
  await send()
  assert.equal(requests[1].headers['content-encoding'],'zstd')
  await send('one','a',1)
  assert.match(requests.at(-1).url,/delta/)
  await send('two')
  assert.doesNotMatch(requests.at(-1).url,/delta/)
  await send('one','b')
  assert.doesNotMatch(requests.at(-1).url,/delta/)
  state.mode='compress';await send()
  assert.equal(requests.at(-1).headers['x-mah-scope'],undefined)
  state.mode='off';await send()
  assert.deepEqual(requests.at(-1).headers,{})
})
test('only scoped undispatched failures allow a single fallback, two misses pause deltas',async t=>{
  const c=fixture(t)
  c.state.caps='v1 zstd delta'
  for(let i=0;i<2;i++){
    c.reply=null;await c.send()
    c.reply=h=>new Response('{}',{status:409,headers:{'x-mah-undispatched':h['x-mah-wire']+'.delta'}})
    await c.send()
    assert.ok(c.requests.at(-1).headers['x-mah-fallback'])
  }
  assert.equal(c.requests.length,6)
  c.reply=null;await c.send();await c.send()
  assert.doesNotMatch(c.requests.at(-1).url,/delta/)
})
test('timeouts, unrelated errors, cancellation and unknown outcomes cannot replay',async t=>{
  const c=fixture(t);c.state.caps='v1 zstd delta';await c.send()
  for(const status of [409,429,500,503]){
    c.reply=()=>new Response('{}',{status,headers:{'x-mah-undispatched':'different.delta'}})
    assert.equal((await c.send()).status,status)
  }
  c.reply=()=>{throw new Error('uncertain')}
  await assert.rejects(c.send(),/uncertain/)
  const abort=new AbortController()
  c.reply=h=>{abort.abort();return new Response('{}',{status:409,headers:{'x-mah-undispatched':h['x-mah-wire']+'.delta'}})}
  await assert.rejects(c.send('one','a',0,abort.signal),/aborted/i)
  assert.equal(c.requests.length,7)
})
