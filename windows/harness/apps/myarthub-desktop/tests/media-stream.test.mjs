import test from 'node:test'
import assert from 'node:assert/strict'
import {readRounds} from '../src/media-relay.mjs'

const headers = {'content-type':'text/event-stream; charset=utf-8','x-request-id':'final-id'}
const comment = {type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'先看看画面。'}]}
const reason = {type:'reasoning',encrypted_content:'fixture'}
const read = {type:'video_read_call',execution:'client',video_id:'video_1',call_id:'clip',modalities:['frames','audio']}
const meta = {...read,type:'video_metadata_call',call_id:'meta'}
const text = {type:'response.output_text.delta',delta:comment.content[0].text}
const added = item => ({type:'response.output_item.added',item})
const completed = output => ({type:'response.completed',response:{status:'completed',output}})
const events = (...items) => items.map(x=>'data: '+JSON.stringify(x)+'\r\n\r\n').join('')
const result = events({...text,delta:'最终答案'},completed([]))+'data: [DONE]\r\n\r\n'
function fragmented(value){
  const data=Buffer.from(value)
  let offset=0
  return new Response(new ReadableStream({pull(c){
    if(offset>=data.length)return c.close()
    c.enqueue(data.subarray(offset,offset+5))
    offset+=5
  }}),{headers})
}
for(const phase of ['commentary',undefined])test('a text preface before a video call is internal, phase '+phase,async()=>{
  const prefix={...comment,phase}
  const output=[reason,prefix,read]
  const replies=[fragmented(events(added(prefix),text,added(read),completed(output))),fragmented(result)]
  const requests=[]
  const final=await readRounds({input:[]},async bytes=>{
    requests.push(JSON.parse(bytes));return replies.shift()
  },async call=>{
    assert.deepEqual(call,read)
    return {type:'video_read_call_output',call_id:call.call_id,output:{frames:[],audio:{}}}
  },new AbortController().signal)
  assert.equal(requests.length,2)
  assert.deepEqual(requests[1].input.slice(0,3),JSON.parse(JSON.stringify(output)))
  assert.equal(requests[1].input.at(-1).call_id,'clip')
  assert.equal(final.headers.get('x-request-id'),'final-id')
  assert.equal(await final.text(),result)
})
test('metadata and clip calls can arrive only in the final snapshot after text',async()=>{
  const responses=[events(text,completed([meta])),events(text,completed([read])).trimEnd(),result]
  const ids=[]
  const final=await readRounds({input:[]},async()=>fragmented(responses.shift()),async call=>{
    ids.push(call.call_id)
    return {type:call.type+'_output',call_id:call.call_id,output:{}}
  },new AbortController().signal)
  assert.deepEqual(ids,['meta','clip'])
  assert.equal(await final.text(),result)
})
test('failed, incomplete and truncated streams never dispatch a video continuation',async()=>{
  for(const terminal of ['response.failed','response.incomplete','response.cancelled','error',undefined]){
    const raw=events(text,added(read))+(terminal?events({type:terminal,response:{output:[read]}}):'')
    let calls=0
    const final=await readRounds({input:[]},async()=>{calls++;return fragmented(raw)},assert.fail,new AbortController().signal)
    assert.equal(calls,1)
    assert.equal(await final.text(),raw)
  }
})
test('a declared final answer can stream before completion; cancel reaches upstream',{timeout:2000},async()=>{
  let cancelled=false
  const first=events(added({...comment,phase:'final_answer'}),text)
  const response=new Response(new ReadableStream({
    start(c){c.enqueue(Buffer.from(first))},cancel(){cancelled=true}
  }),{headers})
  const final=await readRounds({input:[]},async()=>response,assert.fail,new AbortController().signal)
  const reader=final.body.getReader()
  assert.equal(Buffer.from((await reader.read()).value).toString(),first)
  await reader.cancel()
  assert.equal(cancelled,true)
})
test('aborting while waiting for the remainder of a preface cancels the read',{timeout:2000},async()=>{
  const controller=new AbortController()
  let cancelled=false
  const response=new Response(new ReadableStream({
    start(c){c.enqueue(Buffer.from(events(text)))},cancel(){cancelled=true}
  }),{headers})
  const pending=readRounds({input:[]},async()=>response,assert.fail,controller.signal)
  await new Promise(resolve=>setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending,{name:'AbortError'})
  assert.equal(cancelled,true)
})
test('mixed local and ordinary tools fail before executing either',async()=>{
  const fn={type:'function_call',call_id:'tool'}
  const raw=events(added(fn),completed([fn,read]))
  await assert.rejects(readRounds({input:[]},async()=>fragmented(raw),assert.fail,new AbortController().signal),/同一轮/)
})


test('a completed snapshot containing an error or a failed status cannot authorize a read', async()=>{
  for (const payload of [{status:'failed'}, {status:'incomplete'}, {status:'cancelled'}, {error:{code:'fixture'}}]) {
    const data={status:'completed',output:[read],...payload}
    for (const wire of [Response.json(data),fragmented(events(added(read),{type:'response.completed',response:data}))]) {
      let sent=0
      const final=await readRounds({input:[]},async()=>{sent++;return wire},assert.fail,new AbortController().signal)
      assert.equal(sent,1)
      await final.text()
    }
  }
})

test('invalid or non-client calls in a fragmented stream stop the batch before the first answer', async()=>{
  for(const patch of [{execution:'server'},{execution:undefined},{type:'video_read_call_output'},
    {type:'unknown_call'},{type:'video_metadata_call',status:'failed'},{file_id:'file-old'}]){
    let sent=0
    const invalid={...read,call_id:'other',...patch}
    const wire=fragmented(events(added(read),added(invalid),completed([read,invalid])))
    await assert.rejects(readRounds({input:[]},async()=>{sent++;return wire},assert.fail,new AbortController().signal),/视频|工具/)
    assert.equal(sent,1)
  }
})
