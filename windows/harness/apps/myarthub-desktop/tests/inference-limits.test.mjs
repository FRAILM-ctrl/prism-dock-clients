import test from 'node:test'
import assert from 'node:assert/strict'
import {createBroker} from '../src/broker.mjs'
import {inferenceMax,checkRequestSize,RequestSizeError} from '../src/inference-limits.mjs'
import {fitVideoReply} from '../src/media-relay.mjs'
import {persistentHeader} from '../src/persistent.mjs'

test('video replies count UTF-8, punctuation and history before accepting a clip',()=>{
  const clip={type:'video_read_call_output',call_id:'a',execution:'client',status:'completed',output:{frames:['中'.repeat(250)]}}
  const used=513
  const exact=used+1+Buffer.byteLength(JSON.stringify(clip))
  assert.equal(fitVideoReply(clip,used,exact).next,exact)
  const smaller=fitVideoReply(clip,used,exact-1)
  assert.match(smaller.reply.output,/shorter segment/)
  assert.equal(smaller.reply.call_id,clip.call_id)
  assert.ok(smaller.next<exact)
  assert.throws(()=>fitVideoReply(clip,used,used+1),RequestSizeError)
  assert.throws(()=>fitVideoReply({...clip,type:'video_metadata_call_output'},used,exact-1),RequestSizeError)
})

test('loopback checks final body after Persistent and media adaptation, before dispatch',async t=>{
  assert.equal(inferenceMax,134217728)
  checkRequestSize(inferenceMax)
  assert.throws(()=>checkRequestSize(inferenceMax+1),/128 MiB/)
  let sent=0
  const media={async send(body,path,invoke){
    const reasoning=JSON.parse(body).reasoning
    assert.equal(reasoning.effort,undefined)
    assert.deepEqual(reasoning.experimental,{persistent:{deadline:'24h'}})
    return invoke({byteLength:inferenceMax+1})
  }}
  const broker=await createBroker('https://fixture.invalid',{credential:'fixture'},async()=>{sent++;return new Response('bad')},{media})
  t.after(()=>broker.close())
  const response=await fetch(broker.origin+'/v1/responses',{method:'POST',headers:{
    authorization:'Bearer '+broker.access,'x-myarthub-epoch':broker.epoch,[persistentHeader]:'1'
  },body:JSON.stringify({input:'[[mah-media-test]]'})})
  assert.equal(response.status,413)
  const {error}=await response.json()
  assert.equal(error.code,'REQUEST_TOO_LARGE')
  assert.match(error.message,/134217729.*128 MiB/)
  assert.equal(sent,0)
})

test('real loopback accepts a full request and rejects a larger declaration before upload', {timeout:30000}, async t=>{
  const {request}=await import('node:http')
  let sent=0
  const broker=await createBroker('https://fixture.invalid',{credential:'fixture'},async (_url,{body})=>{
    sent++
    assert.equal(body.length,inferenceMax)
    return new Response('ok')
  })
  t.after(()=>broker.close())
  function post(size,upload){
    return new Promise((resolve,reject)=>{
      const req=request(broker.origin+'/v1/responses',{method:'POST',agent:false,headers:{
        authorization:'Bearer '+broker.access,'x-myarthub-epoch':broker.epoch,
        'content-type':'application/json','content-length':String(size)
      }},res=>{
        const chunks=[]
        res.on('data',chunk=>chunks.push(chunk))
        res.on('end',()=>{resolve([res.statusCode,Buffer.concat(chunks).toString()]);req.destroy()})
      })
      req.on('error',reject)
      req.setTimeout(15000,()=>req.destroy(new Error('loopback timeout')))
      if(upload){
        const b=Buffer.alloc(size,32)
        b.write('{"model":"test","input":[]}')
        req.end(b)
      }else req.flushHeaders()
    })
  }
  assert.deepEqual(await post(inferenceMax,true),[200,'ok'])
  const [status,details]=await post(inferenceMax+1,false)
  assert.equal(status,413)
  assert.equal(JSON.parse(details).error.code,'REQUEST_TOO_LARGE')
  assert.equal(sent,1)
})
