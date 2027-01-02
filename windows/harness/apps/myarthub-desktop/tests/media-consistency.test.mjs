import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withAttachments } from '../src/media-attachments.mjs'
import { createBroker } from '../src/broker.mjs'
import { createMediaRelay } from '../src/media-relay.mjs'
import { astraVideoDialog, geminiUploads, videoReadNotice } from '../src/video-input.mjs'

const account = { origin:'https://shenqivip.com', credential:'fixture' }
const model = 'gpt-6.3-astra@sale'
const route = '/v1/responses'
const responseBody = (content, id=model) => Buffer.from(JSON.stringify({model:id,input:[{role:'user',content}]}))
const mp4 = 'mov,mp4,m4a,3gp,3g2,mj2'

// Exercise the content-addressed store and relay without FFmpeg, Electron or HTTP.
// Only the external probe/decoder and the remote endpoints are simulated.
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(),'prism-media-'))
  const ctrl = new AbortController()
  t.after(async () => { ctrl.abort(); await rm(home,{recursive:true,force:true}) })
  const probes = new Map(), decoded=[], events=[]
  async function put(name, kind='video', format_name=mp4, major_brand='isom') {
    const bytes = Buffer.from(JSON.stringify({name,kind,format_name,major_brand}))
    const hash = createHash('sha256').update(bytes).digest('hex')
    const dir = join(home,'attachments','v1','file-objects',hash.slice(0,2))
    await mkdir(dir,{recursive:true})
    const path = join(dir,hash)
    await writeFile(path,bytes)
    probes.set(path,{format:{duration:'1',format_name,tags:{major_brand}},streams:[{codec_type:kind}]})
    return {name,attachmentId:'sha256:'+hash,bytes:bytes.length}
  }
  async function exec(probe,path,args) {
    if (probe) {
      assert.match(args[1],/format_name:format_tags=major_brand/)
      return JSON.stringify(probes.get(path))
    }
    decoded.push(args)
    if (args.includes('mjpeg')) return Buffer.from('preview')
    assert.ok(args.includes('wav'))
    return Buffer.from('RIFF0000WAVEdata0000sound')
  }
  const {signal} = ctrl
  const relay = (local,gemini,inline) => createMediaRelay(home,'',status=>events.push(status),signal,local,gemini,inline,exec)
  const open = (media,refs,history=[],id=model) =>
    media.open({refs,history,protocol:'responses',model:id,audio:true,video:true})
  return {put,signal,relay,open,decoded,events}
}

test('closed or incomplete tickets never dispatch; hand-typed markers stay literal alongside an image and real media',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  const media = relay(assert.fail)
  const sound = await put('audio.webm','audio','matroska,webm','')
  const ticket = await open(media,[sound])
  const body = responseBody(ticket.markers[0])
  media.close(ticket.token)
  await assert.rejects(media.send(body,route,assert.fail,signal),/失效/)
  const manual = '[[mah-media-invalid]] [[mah-media-'+'0'.repeat(36)+'-1]] [[mah-media-'+ticket.token+'-example]]'
  const literal = responseBody(manual)
  assert.equal(await media.send(literal,route,x=>x,signal),literal)
  const active = await open(media,[sound,sound])
  const [first,second] = active.markers
  await assert.rejects(media.send(responseBody(first),route,assert.fail,signal),/不完整/)
  await assert.rejects(media.send(responseBody(first+second+ticket.markers[0]),route,assert.fail,signal),/失效/)
  const image = {type:'input_image',image_url:'data:image/png;base64,AA=='}
  const content = [image,{type:'input_text',text:manual+first+second}]
  const sent = await media.send(responseBody(content),route,b=>JSON.parse(b),signal)
  assert.deepEqual(sent.input[0].content.slice(0,2),[image,{type:'input_text',text:manual}])
  assert.deepEqual(sent.input[0].content.slice(2).map(x=>x.type),['input_audio','input_audio'])
  media.close(active.token)
})

test('cancelling the dialog or closing a ticket while waiting cannot upload or dispatch',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  const ref = await put('clip.mp4')
  for (const action of ['cancel','close','server','inline',null,undefined,new Map()]) {
    const media = relay(async (count,selection)=>{
      const {modes,options} = astraVideoDialog(count,selection)
      assert.equal(modes[options.defaultId],'cancel')
      assert.equal(count,1)
      if (action==='cancel') return modes[options.cancelId]
      if (action!=='close') return action
      media.close(ticket.token)
      assert.equal(selection.signal.aborted,true)
      return 'client'
    },assert.fail,assert.fail)
    const ticket = await open(media,[ref])
    await assert.rejects(media.send(responseBody(ticket.markers[0]),route,assert.fail,signal),{name:'AbortError'})
    media.close(ticket.token)
  }
  const media = relay(undefined,assert.fail,assert.fail)
  const ticket = await open(media,[ref])
  await assert.rejects(media.send(responseBody(ticket.markers[0]),route,assert.fail,signal),/确认/)
})

test('a supported MP4 requires local video_read without uploading the original',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  let choices=0, calls=0
  const media = relay(async (count,selection)=>{
    choices++
    const {modes} = astraVideoDialog(count,selection)
    assert.deepEqual(modes,['client','cancel'])
    return 'client'
  },assert.fail,assert.fail)
  const ticket = await open(media,[await put('clip.mp4')])
  await media.send(responseBody(ticket.markers[0]),route,b=>{
    calls++
    const value = JSON.parse(b)
    assert.deepEqual(value.tools,[{type:'video_read',execution:'client'}])
    assert.equal(value.input[0].content[0].execution,'client')
    assert.equal(value.input[0].content[0].file_id,undefined)
    return Response.json({status:'completed',output:[]})
  },signal)
  assert.deepEqual([choices,calls],[1,1])
  media.close(ticket.token)
})

test('Astra aliases and renamed containers always get fresh local references and no grants',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  const ref = await put('clip.mp4'), alias = {...ref,name:'alias.mov'}
  const choices=[],seen=new Set()
  const media = relay(async (count,selection)=>{
    choices.push(count)
    assert.deepEqual(astraVideoDialog(count,selection).modes,['client','cancel'])
    return 'client'
  },assert.fail,assert.fail)
  async function turn(refs,id=model) {
    const ticket = await open(media,refs,[],id)
    let calls=0
    await media.send(responseBody(ticket.markers.join(' '),id),route,b=>{
      calls++
      const value = JSON.parse(b)
      assert.deepEqual(value.tools,[{type:'video_read',execution:'client'}])
      const videos = value.input[0].content.filter(x=>x.type==='input_video_reference')
      assert.equal(videos.length,refs.length)
      for(const x of videos){
        assert.equal(x.execution,'client')
        assert.equal(x.file_id,undefined)
        assert.ok(!seen.has(x.video_id))
        seen.add(x.video_id)
      }
      return Response.json({status:'completed',output:[]})
    },signal)
    assert.equal(calls,1)
    media.close(ticket.token)
  }
  await turn([ref,alias])
  await turn([alias,ref])
  await turn([await put('renamed.mp4','video',mp4,'qt  ')])
  await turn([await put('renamed.mp4','video','matroska,webm','')])
  await turn([ref],'gpt-6.3-astra-sale')
  await turn([ref,{...ref,name:'copy.MP4'}])
  await turn([alias])
  await turn([ref])
  await turn([ref,await put('second.mkv')],'openai/gpt-6.3-astra')
  assert.deepEqual(choices,[1,1,1,1,1,1,1,1,2])
})

test('Astra text and audio-only MP4/WebM follow-ups never resubmit a video or open an old grant',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  let prompts=0
  const media = relay(async()=>{prompts++;return 'client'},assert.fail,assert.fail)
  const request = async (action,value)=>action==='media-open'?media.open(value):media.close(value.token)
  const input = (...refs)=>({role:'user',content:refs.map(attachment=>({type:'file',attachment}))})
  const first = await put('clip.mp4','video',mp4,'mp42')
  const history = input(first)
  async function* stream({messages}) {
    const body = Buffer.from(JSON.stringify({model,input:messages}))
    const response=await media.send(body,route,b=>Response.json({wire:JSON.parse(b)}),signal)
    yield (await response.json()).wire
  }
  for (const next of [null,'text','voice.mp4','voice.webm']) {
    const messages = [history]
    if (next==='text') messages.push({role:'user',content:[{type:'text',text:'more'}]})
    else if (next) messages.push(input(await put(next,'audio')))
    const [wire] = await Array.fromAsync(withAttachments({messages},{publicId:model,protocol:'responses'},stream,request))
    assert.doesNotMatch(JSON.stringify(wire),/file_id|video_url|data:video/)
    if (next) assert.doesNotMatch(JSON.stringify(wire),/video_id|video_read|mah-media/)
    else assert.equal(wire.input[0].content[0].execution,'client')
    if (next && next!=='text') assert.match(wire.input[1].content[0].audio_url,/^data:audio\//)
  }
  const other = await open(media,[first,await put('other.webm','video','matroska,webm','')],[true,false])
  assert.equal(other.markers[0],null)
  media.close(other.token)
  assert.equal(prompts,1)
})

test('Gemini Files reuses its grant and Qwen Chat keeps inline video and images without Astra restrictions',async t=>{
  const {put,signal,relay} = await fixture(t)
  const ref = await put('clip.mov','video',mp4,'qt  ')
  const gem = 'gemini-2.5-pro@sale', qwen = 'qwen3-vl-plus@ali'
  let uploads=0
  const fileData = {mimeType:'video/mov',fileUri:'https://fixture.invalid/v1beta/files/clip'}
  const files = geminiUploads(account,async()=>{
    uploads++
    return Response.json({id:'files/clip',fileData,expires_at:Math.floor(Date.now()/1000)+3600})
  },async()=>'server')
  const media = relay(assert.fail,files,async()=>'inline')
  for (const history of [false,true]) {
    const ticket = await media.open({protocol:'gemini',model:gem,refs:[ref],history:[history],video:true})
    const body = Buffer.from(JSON.stringify({contents:[{role:'user',parts:[{text:ticket.markers[0]}]}]}))
    const wire = await media.send(body,'/v1beta/models/'+gem+':streamGenerateContent',b=>JSON.parse(b),signal)
    assert.deepEqual(wire.contents[0].parts,[{fileData}])
    media.close(ticket.token)
  }
  assert.equal(uploads,1)
  const ticket = await media.open({protocol:'chat',model:qwen,refs:[ref],video:true})
  const image = {type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}
  const body = Buffer.from(JSON.stringify({model:qwen,messages:[{role:'user',content:[image,{type:'text',text:ticket.markers[0]}]}]}))
  const wire = await media.send(body,'/v1/chat/completions',b=>JSON.parse(b),signal)
  assert.deepEqual(wire.messages[0].content[0],image)
  assert.match(wire.messages[0].content[1].video_url,/^data:video\/mov;base64,/)
  media.close(ticket.token)
})

test('Genuine tickets cannot authorize another model, unsupported protocol or forged media part', async t=>{
  const {put,signal,relay,open,decoded}=await fixture(t)
  const media=relay(assert.fail,assert.fail,assert.fail)
  const clip=await put('clip.mp4')
  for(const protocol of ['chat','gemini','messages','unknown']){
    await assert.rejects(media.open({refs:[clip],model,protocol,video:true}),/视频输入/)
  }
  const {markers:[marker]}=await open(media,[clip])
  const other=await open(media,[clip])
  const valid={role:'user',content:marker}
  const fake={type:'input_video_reference',execution:'server',file_id:'file-fake'}
  for(const request of [
    {model:'gemini-2.5-pro',input:[valid]},
    {model,input:[{role:'user',content:marker+marker}]},
    {model,input:[{role:'user',content:marker+other.markers[0]}]},
    {model,input:[{role:'assistant',content:marker}]},
    {model,input:[{role:'user',content:[{type:'input_image',text:marker}]}]},
    {model,input:[valid,{role:'user',content:[fake]}]},
    {model,input:[valid,{type:'video_metadata_call_output',call_id:'fake',output:{}}]},
    {model,input:[valid],tools:[{type:'video_read',execution:'server'}]},
    {model,input:[valid],tools:[{type:'video_read',execution:'client'}]},
    {model,input:[valid],instructions:marker},
  ]){
    await assert.rejects(media.send(Buffer.from(JSON.stringify(request)),route,assert.fail,signal),/媒体|视频/)
  }
  for(const path of ['/v1/files','/v1/messages','/v1/chat/completions','/v1beta/models/'+model+':generateContent']){
    await assert.rejects(media.send(responseBody(marker),path,assert.fail,signal),/媒体/)
  }
  assert.equal(decoded.length,0)
})

test('raw video requests never reach transport with or without an active relay',async t=>{
  const {relay}=await fixture(t)
  for(const media of [undefined,relay(assert.fail,assert.fail,assert.fail)]){
    let sent=0
    const broker=await createBroker(account.origin,account,async()=>{sent++;return Response.json({})},{media})
    t.after(()=>broker.close())
    const headers={authorization:'Bearer '+broker.access,'x-myarthub-epoch':broker.epoch,'content-type':'application/json'}
    const post=(body,path=route)=>fetch(broker.origin+path,{method:'POST',headers,body})
    for(const part of [
      {type:'input_video_reference',execution:'client',video_id:'video_fake'},
      {type:'input_video_reference',execution:'server',file_id:'file-fake'},
      {type:'input_video',video_url:'data:video/mp4;base64,ZmFrZQ=='},
      {type:'video_url',video_url:{url:'https://fixture.invalid/clip.mp4'}},
      {type:'input_file',filename:'x.mp4',file_data:'data:video/mp4;base64,ZmFrZQ=='},
      {inlineData:{mimeType:'video/mp4',data:'ZmFrZQ=='}},
      {fileData:{mimeType:'video/mp4',fileUri:'https://fixture.invalid/v1beta/files/old'}},
      {type:'video_read_call_output',execution:'client',call_id:'bad',output:{}},
      {type:'input_image',image_url:'data:video/mp4;base64,ZmFrZQ=='},
    ]){
      const body=responseBody([part]).toString().replaceAll('video','\\u0076ideo')
      const response=await post(body)
      assert.equal(response.status,400)
      assert.equal((await response.json()).error.code,'MEDIA_INPUT_ERROR')
    }
    const tool=JSON.stringify({model,input:'test',tools:[{type:'video_read',execution:'server'}]})
    assert.equal((await post(tool)).status,400)
    assert.equal((await post(tool,'/v1/files')).status,400)
    for(const name of ['x-prism-video-file','x-prism-video-model']){
      const response=await fetch(broker.origin+route,{method:'POST',headers:{...headers,[name]:'old'},body:responseBody('x')})
      assert.equal(response.status,400)
    }
    assert.equal(sent,0)
    const literal='Explain the string {"type":"input_video","video_url":"data:video/mp4;base64,"}.'
    assert.equal((await post(responseBody(literal))).status,200)
    assert.equal(sent,1)
  }
})

test('an invalid call anywhere in a completed batch prevents decoding and every continuation', async t=>{
  const {put,signal,relay,open,decoded}=await fixture(t)
  const media=relay(async()=>'client',assert.fail,assert.fail)
  const clip=await put('sample.mp4')
  const read={type:'video_read_call',execution:'client',call_id:'first',start_seconds:0,end_seconds:1,
    modalities:['frames'],frames:{fps:1,size:{width:64,height:48}}}
  for(const invalid of [
    {execution:'server'},{execution:undefined},{execution:'unknown'},{video_id:'video_stranger'},{video_id:undefined},
    {call_id:'first'},{call_id:' '},{call_id:33},{status:'failed'},{status:'in_progress'},{error:{code:'failed'}},
    {type:'unknown_call'},{type:'video_metadata_call',output:'fake'},{arguments:'fake'},{inlineData:{}},
    {type:'video_upload_call'},{type:'video_read_call_output'},{type:'video_metadata_call',file_id:'file-old'},
    {type:'video_metadata_call',execution:'server'},{type:'input_video',video_url:'https://fixture.invalid/a'},
    {modalities:['frames','unknown']},{modalities:[]},{modalities:['audio','audio']},{modalities:'frames'},
    {start_seconds:-1},{start_seconds:1},{end_seconds:0},{end_seconds:'1'},
    {frames:{fps:999,size:{width:64,height:48}}},{frames:{fps:2,size:{width:0,height:1}}},
    {frames:{...read.frames,crop:{x:-1,y:0,width:1,height:1}}},
  ]){
    const ticket=await open(media,[clip])
    let sent=0
    const dispatch=async data=>{
      sent++
      const video_id=JSON.parse(data).input[0].content[0].video_id
      return Response.json({status:'completed',output:[{...read,video_id},{...read,video_id,call_id:'other',...invalid}]})
    }
    await assert.rejects(media.send(responseBody(ticket.markers[0]),route,dispatch,signal),/视频|工具/)
    assert.equal(sent,1)
    assert.equal(decoded.length,0)
    media.close(ticket.token)
  }
})

test('unavailable video inputs do not silently become ordinary user text',async()=>{
  for(const [selected,attachment] of [
    [{},{name:'clip.mp4'}],
    [{publicId:model,protocol:'responses'},{name:'clip.avi',mimeType:'video/avi'}],
    [{publicId:model,protocol:'chat',capabilities:{video:true}},{name:'clip.mkv'}],
    [{publicId:model,protocol:'responses',capabilities:{video:false}},{name:'clip.mov'}],
  ]){
    const messages=[{role:'user',content:[{type:'text',text:'review'},{type:'file',attachment}]}]
    await assert.rejects(Array.fromAsync(withAttachments({messages},selected,assert.fail,assert.fail)),/视频/)
  }
})

test('a text-only reply and a metadata-only reply both explicitly report that no video was read',async t=>{
  const {put,signal,relay,open,decoded,events}=await fixture(t)
  const media=relay(async()=>'client',assert.fail,assert.fail)
  const clip=await put('private.mp4')
  for(const expected of ['unread','metadata','empty']){
    events.length=0
    let calls=0
    const ticket=await open(media,[clip])
    const final={status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'fixture'}]}]}
    const response=await media.send(responseBody(ticket.markers[0]),route,data=>{
      calls++
      if(expected==='unread'||calls===2)return Response.json(final)
      const {video_id}=JSON.parse(data).input[0].content[0]
      const call={type:'video_metadata_call',call_id:'id',execution:'client',video_id}
      if(expected==='empty')Object.assign(call,{type:'video_read_call',modalities:['audio'],start_seconds:0,end_seconds:1})
      return Response.json({status:'completed',output:[call]})
    },signal)
    assert.deepEqual(await response.json(),final)
    assert.equal(calls,expected==='unread'?1:2)
    assert.equal(decoded.length,0)
    assert.deepEqual(events.at(-1),{model,videoResult:expected})
    assert.doesNotMatch(JSON.stringify(events),/看懂|理解|已分析|private\.mp4/)
    assert.match(videoReadNotice(events.at(-1)),/画面或音轨/)
    assert.match(videoReadNotice(events.at(-1),'en'),/metadata|frames/i)
    media.close(ticket.token)
  }
})


test('a bad local ticket cannot replace GPT video with a text placeholder',async()=>{
  const token='a'.repeat(36)
  const messages=[{role:'user',content:[{type:'file',attachment:{name:'clip.mp4'}}]}]
  for(const markers of [null,[],[null],['file-old'],['placeholder'],['[[mah-media-'+token+'-1]]'],
    ['[[mah-media-'+token+'-0]]','extra'],['[[mah-media-'+'b'.repeat(36)+'-0]]']]){
    const actions=[]
    const request=async action=>{actions.push(action);return {token,markers}}
    const options={publicId:model,protocol:'responses'}
    await assert.rejects(Array.fromAsync(withAttachments({messages},options,assert.fail,request)),/视频附件授权/)
    assert.deepEqual(actions,['media-open','media-close'])
  }
})

test('a client video ticket cannot be reused during confirmation, after cancellation or after a response',async t=>{
  const {put,signal,relay,open}=await fixture(t)
  const ref=await put('clip.mp4')
  for(const choice of ['client','cancel']){
    let prompts=0, sent=0
    const media=relay(async()=>{
      prompts++
      await assert.rejects(media.send(body,route,assert.fail,signal),/授权已失效/)
      return choice
    })
    const ticket=await open(media,[ref])
    const body=responseBody(ticket.markers[0])
    const send=()=>media.send(body,route,()=>{sent++;return Response.json({output:[]})},signal)
    if(choice==='cancel')await assert.rejects(send(),{name:'AbortError'})
    else await send()
    await assert.rejects(send(),/授权已失效/)
    assert.deepEqual([prompts,sent],[1,choice==='client'?1:0])
    media.close(ticket.token)
  }
})
