import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LlmAdapter, projectFilesToText} from '@deepseek-ai/dsh-llm'
import {astraVideoDialog, astraUploads, geminiUploads, astraVideoModel, canReadVideo, geminiVideo} from '../src/video-input.mjs'
import {createMediaRelay} from '../src/media-relay.mjs'
import {codec,inspectAttachment} from '../src/media-codec.mjs'
import {createBroker} from '../src/broker.mjs'
import {siteCatalog} from '../src/prism-catalog.mjs'
import {withAttachments} from '../src/media-attachments.mjs'

const {projectedFileOrigin} = LlmAdapter
const dir=process.env.PRISM_TEST_FFMPEG_DIR
const account={origin:'https://shenqivip.com',credential:'fixture'}
const gem='gemini-2.5-pro'
const clipTest=(name,fn)=>test(name,{skip:!dir},async t=>{
  const home=await mkdtemp(join(tmpdir(),'prism-video-'))
  const ctrl=new AbortController()
  t.after(async()=>{ctrl.abort();await rm(home,{recursive:true,force:true})})
  const raw=execFileSync(join(dir,'ffmpeg.exe'),['-loglevel','error','-f','lavfi','-i','testsrc2=s=120x80:r=4','-t','1','-c:v','mpeg4','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{windowsHide:true})
  const hash=createHash('sha256').update(raw).digest('hex')
  const root=join(home,'attachments','v1','file-objects',hash.slice(0,2))
  await mkdir(root,{recursive:true})
  const path=join(root,hash)
  await writeFile(path,raw)
  const ref={name:'private.mp4',attachmentId:'sha256:'+hash,bytes:raw.length}
  const file={...ref,...await inspectAttachment(home,ref,codec(dir),ctrl.signal,false)}
  return fn({raw,home,file,ref,signal:ctrl.signal})
})

test('catalog prefers Gemini transport, respects explicit opt-out and cached models',()=>{
  const {models}=siteCatalog({data:[{id:gem,supported_endpoint_types:['openai-response','gemini']},{id:astraVideoModel},{id:'gemini-3-pro',supported_endpoint_types:['gemini'],capabilities:{video:false}}]})
  assert.equal(models[0].protocol,'gemini')
  assert.deepEqual(models.map(canReadVideo),[true,true,false])
  assert.equal(canReadVideo({protocol:'gemini',publicId:gem}),true)
  assert.equal(canReadVideo({protocol:'responses',publicId:'other'}),false)
})

const gemini = {publicId:gem, protocol:'gemini'}
const limit = 90 * 1024 ** 2
function video(name, bytes=12) {
  const hash = createHash('sha256').update(name).digest('hex')
  return {type:'file', attachment:{name, bytes, attachmentId:'sha256:'+hash}}
}
function user(...content) {
  return {role:'user', source:{kind:'user'}, content}
}

test('switching models keeps unapproved history local and sends current compatible videos in order', async () => {
  const mkv = video('earlier.MKV'), large = video('large.mp4', limit+1)
  const mp4 = video('ok.mp4', limit), mov = video('new.mov')
  const messages = projectFilesToText([
    user(mkv, mp4, large), {role:'assistant', content:[{type:'text', text:'reply'}]},
    user(mov, mp4, {type:'text', text:'compare'}),
  ], ref => '/fixture/'+ref.name)
  const original = structuredClone(messages)
  const opened = []
  const request = async (action, value) => {
    if (action === 'media-close') return
    opened.push(value.refs.map(ref => ref.name))
    return {token:'example', markers:value.refs.map((ref,i) => value.history[i] ? null : 'native:'+ref.name)}
  }
  const run = model => Array.fromAsync(withAttachments({messages}, model, value => [value], request, projectedFileOrigin))
  await run({publicId:astraVideoModel, protocol:'responses'})
  const [result] = await run(gemini)
  await assert.rejects(run({...gemini, capabilities:{video:false}}), /视频/)
  assert.deepEqual(opened, [['earlier.MKV','ok.mp4','large.mp4','new.mov','ok.mp4'], ['ok.mp4','new.mov','ok.mp4']])
  assert.equal(result.messages[0].content[0], messages[0].content[0])
  assert.equal(result.messages[0].content[2], messages[0].content[2])
  assert.equal(result.messages[0].content[1], messages[0].content[1])
  assert.equal(result.messages[2].content[0].text, 'native:new.mov')
  assert.equal(result.messages[2].content[1].text, 'native:ok.mp4')
  assert.deepEqual(messages, original)
})

test('Gemini text follow-up retains a named reference without opening incompatible or injected files', async () => {
  const clip = video('lecture.mkv')
  const messages = [user(clip), user({type:'text',text:'follow-up'}),
    {role:'user',source:{kind:'tool'},content:[video('tool.mp4')]}]
  const [result] = await Array.fromAsync(withAttachments({messages}, gemini, value => [value], assert.fail))
  assert.match(result.messages[0].content[0].text, /lecture\.mkv/)
  assert.equal(result.messages[1].content[0].text, 'follow-up')
  assert.equal(messages[0].content[0], clip)
})

test('Gemini rejects current MKV and oversize videos even with trailing tool and system context', async () => {
  const upload = geminiUploads(account, assert.fail, assert.fail)
  for (const [clip, reason] of [[video('new.mkv'), /MP4/], [video('big.webm', limit+1), /90 MiB/]]) {
    const messages = projectFilesToText([user(clip), user(video('ok.mov'), clip),
      {role:'user',source:{kind:'system-prompt'},content:[]}, {role:'tool',content:[]},
      {role:'user',source:{kind:'tool'},content:[]}], () => undefined)
    await assert.rejects(Array.fromAsync(withAttachments({messages}, gemini, assert.fail, assert.fail, projectedFileOrigin)), reason)
    const oneShot = {messages:[{role:'user',content:[clip]}]}
    await assert.rejects(Array.fromAsync(withAttachments(oneShot, gemini, assert.fail, assert.fail)), reason)
    const file = {...clip.attachment, ext:clip.attachment.name.split('.').pop()}
    await assert.rejects(upload([file], new AbortController().signal, gem), reason)
  }
})

clipTest('Gemini user attachment sends exact video bytes once and no tool or local path',async({home,raw,ref,signal})=>{
  const relay=createMediaRelay(home,dir,()=>{},signal,assert.fail)
  const messages=[{role:'user',content:[{type:'file',attachment:ref},{type:'text',text:'question'}]}]
  const model={publicId:gem,protocol:'gemini'}
  const request=async(name,value)=>name==='media-open'?relay.open(value):relay.close(value.token)
  const stream=async function*({messages}){
    const parts=messages[0].content.map(({text})=>({text}))
    const body=Buffer.from(JSON.stringify({contents:[{role:'user',parts}]}))
    yield await relay.send(body,`/v1beta/models/${gem}:streamGenerateContent`,b=>JSON.parse(b),signal)
  }
  const result=await Array.fromAsync(withAttachments({messages},model,stream,request))
  assert.equal(result.length,1)
  assert.deepEqual(result[0],{contents:[{role:'user',parts:[{inlineData:{mimeType:'video/mp4',data:raw.toString('base64')}},{text:'question'}]}]})
})

clipTest('Astra upload uses user_data, matching server tool and reference, reuses one grant',async({home,ref,raw,signal})=>{
  let uploads=0,choices=0
  const hosted=astraUploads(account,async(url,options)=>{
    uploads++
    assert.equal(url,account.origin+'/v1/files')
    assert.equal(options.redirect,'error')
    assert.equal(options.headers['x-prism-video-model'],astraVideoModel)
    assert.equal(options.body.get('purpose'),'user_data')
    assert.equal(options.body.get('expires_after[seconds]'),'3600')
    assert.deepEqual(Buffer.from(await options.body.get('file').arrayBuffer()),raw)
    return Response.json({id:'file-localfixture',expires_at:Math.floor(Date.now()/1000)+3600})
  },async()=>{choices++;return 'server'})
  const relay=createMediaRelay(home,dir,()=>{},signal,hosted)
  for(let turn=0;turn<2;turn++){
    const {token,markers}=await relay.open({refs:[ref],protocol:'responses',model:astraVideoModel,video:true})
    const body=Buffer.from(JSON.stringify({model:astraVideoModel,input:[{role:'user',content:markers[0]}],tools:[{type:'web_search'}]}))
    const result=await relay.send(body,'/v1/responses',b=>JSON.parse(b),signal)
    assert.deepEqual(result.input[0].content,[{type:'input_video_reference',execution:'server',file_id:'file-localfixture'}])
    assert.deepEqual(result.tools,[{type:'web_search'},{type:'video_read',execution:'server'}])
    relay.close(token)
  }
  assert.equal(uploads,1)
  assert.equal(choices,1)
})

clipTest('local, declined, oversized, modified and failed uploads never silently resubmit',async({file,signal})=>{
  assert.equal(await astraUploads(account,assert.fail,async()=>'client')([file],signal),null)
  await assert.rejects(astraUploads(account,assert.fail,async()=>'cancel')([file],signal),/取消/)
  const oversized = [{...file,bytes:65*1024**2}]
  const local = astraUploads(account,assert.fail,async (_, {localOnly}) => {
    assert.match(localOnly, /64 MiB/)
    return 'client'
  })
  assert.equal(await local(oversized,signal),null)
  await assert.rejects(astraUploads(account,assert.fail,async()=>'server')(oversized,signal), /64 MiB/)
  await assert.rejects(astraUploads(account,assert.fail,async()=>'cancel')([{...file,ext:'webm'}],signal), /取消/)
  await assert.rejects(geminiVideo({...file,bytes:15000001},signal),/限制/)
  let calls=0
  await assert.rejects(astraUploads(account,async()=>{calls++;throw Error('timeout')},async()=>'server')([file],signal),/未自动重传/)
  assert.equal(calls,1)
  await writeFile(file.path,Buffer.alloc(file.bytes))
  await assert.rejects(astraUploads(account,assert.fail,async()=>'server')([file],signal),/变更/)
})

clipTest('loopback broker pins file and model requests; a stale grant prompts without replay',async({home,ref,signal})=>{
  let uploads=0, choices=0
  const seen=[]
  const hosted=astraUploads(account,async()=>{
    uploads++
    return Response.json({id:'file-routefixture',expires_at:Math.floor(Date.now()/1000)+3600})
  },async()=>++choices===1?'server':'cancel')
  const media=createMediaRelay(home,dir,()=>{},signal,hosted)
  const broker=await createBroker(account.origin,account,async(url,opts)=>{
    seen.push([String(url),opts.headers['x-prism-video-file'],JSON.parse(opts.body).input[0].content[0].file_id])
    return new Response(null,{status:400,headers:{'x-prism-video-invalid':'1'}})
  },{media})
  try {
    for (const reason of [/失效/,/取消/]) {
      const ticket=await media.open({refs:[ref],model:astraVideoModel,video:true,protocol:'responses'})
      const response=await fetch(broker.origin+'/v1/responses',{
        method:'POST',headers:{'x-myarthub-epoch':broker.epoch,authorization:'Bearer '+broker.access,'content-type':'application/json'},
        body:JSON.stringify({model:astraVideoModel,input:[{role:'user',content:ticket.markers[0]}]}),
      })
      assert.equal(response.status,400)
      assert.match((await response.json()).error.message,reason)
      media.close(ticket.token)
    }
    assert.deepEqual(seen,[[account.origin+'/v1/responses','file-routefixture','file-routefixture']])
    assert.equal(uploads,1)
    assert.equal(choices,2)
  } finally { await broker.close() }
})


function geminiGrant(id='files/fixture', extra={}) {
  const fileData = {mimeType:'video/mp4', fileUri:'https://provider.invalid/v1beta/'+id}
  return Response.json({id, fileData, expires_at:Math.floor(Date.now()/1000)+3600, ...extra})
}

clipTest('Gemini sends a 25.86 MB file once through the broker, then references it for a text-only followup',async({home,raw,signal})=>{
  // Valid MP4 padding box fixes the regression size across different FFmpeg builds.
  const padding=Buffer.alloc(25862210-raw.length)
  padding.writeUInt32BE(padding.length)
  padding.write('free',4)
  const video=Buffer.concat([raw,padding])
  const hash=createHash('sha256').update(video).digest('hex')
  const root=join(home,'attachments','v1','file-objects',hash.slice(0,2))
  await mkdir(root,{recursive:true})
  await writeFile(join(root,hash),video)
  const ref={name:'private.mp4',attachmentId:'sha256:'+hash,bytes:video.length}
  const calls=[], options=[]
  let uploads=0
  const upload=geminiUploads(account,async(url,init)=>{
    uploads++
    assert.equal(url,account.origin+'/v1/files')
    assert.equal(init.headers.authorization,'Bearer fixture')
    assert.equal(init.headers['x-prism-video-model'],gem)
    assert.equal(init.redirect,'error')
    assert.deepEqual([...init.body.keys()],['file'])
    assert.deepEqual(Buffer.from(await init.body.get('file').arrayBuffer()),video)
    return geminiGrant('files/large',{bytes:video.length})
  },async(files,{model,inline})=>{options.push([files.length,model,inline]);return 'server'})
  const media=createMediaRelay(home,dir,()=>{},signal,assert.fail,upload)
  const request=async(name,value)=>name==='media-open'?media.open(value):media.close(value.token)
  const broker=await createBroker(account.origin,account,async(url,init)=>{
    calls.push({url:String(url),header:init.headers['x-prism-video-file'],body:JSON.parse(init.body)})
    return Response.json({done:true})
  },{media})
  const path='/v1beta/models/'+gem+':streamGenerateContent?alt=sse'
  const stream=async function*({messages}){
    const contents=messages.map(m=>({role:m.role,parts:m.content.map(({text})=>({text}))}))
    const result=await fetch(broker.origin+path,{
      method:'POST',headers:{'x-myarthub-epoch':broker.epoch,authorization:'Bearer '+broker.access,'content-type':'application/json'},
      body:JSON.stringify({contents}),
    })
    yield await result.json()
  }
  const messages=[{role:'user',content:[{type:'file',attachment:ref},{type:'text',text:'question'}]}]
  const turn=()=>Array.fromAsync(withAttachments({messages},{publicId:gem,protocol:'gemini'},stream,request))
  try {
    assert.deepEqual(await turn(),[{done:true}])
    messages.push({role:'model',content:[{type:'text',text:'reply'}]},{role:'user',content:[{type:'text',text:'more'}]})
    assert.deepEqual(await turn(),[{done:true}])
    assert.equal(uploads,1)
    assert.deepEqual(options,[[1,gem,false]])
    assert.equal(calls.length,2)
    for(const call of calls){
      assert.equal(call.url,account.origin+path)
      assert.equal(call.header,'files/large')
      assert.deepEqual(call.body.contents[0].parts[0],{fileData:{fileUri:'https://provider.invalid/v1beta/files/large',mimeType:'video/mp4'}})
      assert.doesNotMatch(JSON.stringify(call.body),/inlineData|private.mp4|mah-media/)
    }
    assert.equal(calls[1].body.contents.at(-1).parts[0].text,'more')
  } finally {await broker.close()}
})

clipTest('small Gemini clip: reuse, preserve on 503, invalidate without retry, ask again and allow cancellation',async({home,ref,signal})=>{
  let uploads=0, prompts=0, sends=0
  const upload=geminiUploads(account,async()=>{uploads++;return geminiGrant()},async(files,{inline})=>{
    assert.equal(inline,true)
    return ++prompts===1?'server':'cancel'
  })
  const media=createMediaRelay(home,dir,()=>{},signal,assert.fail,upload)
  const turn=async result=>{
    const ticket=await media.open({refs:[ref],model:gem,video:true,protocol:'gemini'})
    try{
      const body=Buffer.from(JSON.stringify({contents:[{role:'user',parts:[{text:ticket.markers[0]}]}]}))
      return await media.send(body,'/v1beta/models/'+gem+':generateContent',(data,id)=>{
        sends++
        assert.equal(id,'files/fixture')
        assert.equal(JSON.parse(data).contents[0].parts[0].fileData.mimeType,'video/mp4')
        return result
      },signal)
    } finally {media.close(ticket.token)}
  }
  assert.equal((await turn(new Response(null,{status:503}))).status,503)
  assert.equal((await turn(new Response(null))).status,200)
  await assert.rejects(turn(new Response(null,{status:400,headers:{'x-prism-video-invalid':'1'}})),/失效/)
  await assert.rejects(turn(),/取消/)
  assert.deepEqual([uploads,prompts,sends],[1,2,3])
})

clipTest('Gemini concurrent calls share a grant only within the same model and signed-in resolver',async({file,signal})=>{
  const models=[]
  const make=()=>geminiUploads(account,async(url,init)=>{
    models.push(init.headers['x-prism-video-model'])
    return geminiGrant('files/clip'+models.length)
  },async()=>'server')
  const resolve=make()
  const [one,two]=await Promise.all([resolve([file,file],signal,gem),resolve([file],signal,gem)])
  assert.equal(one.get(file.attachmentId).id,two.get(file.attachmentId).id)
  await resolve([file],signal,'gemini-2.5-flash')
  await make()([file],signal,gem)
  assert.deepEqual(models,[gem,'gemini-2.5-flash',gem])
})

clipTest('Gemini rejects oversize and invalid grants; inline and cancel send no upload',async({file,signal})=>{
  const choose=mode=>geminiUploads(account,assert.fail,async()=>mode)
  assert.equal(await choose('inline')([file],signal,gem,true),null)
  await assert.rejects(choose('cancel')([file],signal,gem,true),/取消/)
  await assert.rejects(choose('inline')([file],signal,gem,false),/取消/)
  await assert.rejects(choose('server')([{...file,bytes:90*1024**2+1}],signal,gem),/90 MiB/)
  for (const extra of [{id:'file-wrong'}, {expires_at:Math.floor(Date.now()/1000)+15},
    {fileData:{mimeType:'video/mp4',fileUri:'https://provider.invalid/v1beta/files/other'}}, {bytes:1}]) {
    const resolve=geminiUploads(account,async()=>geminiGrant('files/fixture',extra),async()=>'server')
    await assert.rejects(resolve([file],signal,gem),/未自动重传/)
  }
})

clipTest('aborting a live upload reports cancellation, never an unknown network failure',async({file})=>{
  for(const make of [astraUploads,geminiUploads]){
    const ctrl=new AbortController()
    let count=0
    const upload=make(account,async()=>{
      count++
      ctrl.abort()
      throw new Error('disconnected')
    },async()=>'server')
    await assert.rejects(upload([file],ctrl.signal,make===astraUploads?astraVideoModel:gem),{name:'AbortError',message:'已取消发送视频'})
    assert.equal(count,1)
  }
})


clipTest('multi-file Gemini upload pins the first file, keeps it on 503 and prompts only for the missing file',async({file,raw,signal,home})=>{
  const secondRaw=Buffer.concat([raw,Buffer.from('0000000866726565','hex')])
  const path=join(home,'second.mp4')
  await writeFile(path,secondRaw)
  const second={...file,path,attachmentId:'sha256:'+createHash('sha256').update(secondRaw).digest('hex'),bytes:secondRaw.length}
  const attempts=[],prompts=[]
  const upload=geminiUploads(account,async(url,init)=>{
    attempts.push(init.headers['x-prism-video-file'])
    if(attempts.length===2)return new Response(null,{status:503})
    return geminiGrant('files/f'+attempts.length)
  },async files=>{prompts.push(files.length);return 'server'})
  await assert.rejects(upload([file,second],signal,gem),/503/)
  assert.deepEqual(attempts,[undefined,'files/f1'])
  const all=await upload([file,second],signal,gem)
  assert.deepEqual(attempts,[undefined,'files/f1','files/f1'])
  assert.deepEqual(prompts,[2,1])
  assert.deepEqual([...all.values()].map(grant=>grant.id),['files/f1','files/f3'])
})

clipTest('video grants require new confirmation when browser authorization changes', async ({ file, signal }) => {
  const owner = { ...account }
  let choices = 0, uploads = 0
  const hosted = astraUploads(owner, async () => {
    uploads++
    return Response.json({ id: 'file-localfixture', expires_at: Math.floor(Date.now()/1000)+3600 })
  }, async () => ++choices === 1 ? 'server' : 'cancel')
  await hosted([file], signal)
  owner.credential = 'fixture-new'
  await assert.rejects(hosted([file], signal), /取消/)
  assert.equal(choices, 2)
  assert.equal(uploads, 1)
})

test('auxiliary requests and text follow-ups never re-open earlier audio', async () => {
  const audio = video('test.ogg')
  for (const purpose of ['compaction','session-title',undefined]) {
    const messages = [user(audio)]
    if (!purpose) messages.push(user({type:'text',text:'next'}))
    const [result] = await Array.fromAsync(withAttachments({purpose,messages},
      {...gemini,capabilities:{audio:true}}, value => [value], assert.fail))
    assert.match(result.messages[0].content[0].text, /test\.ogg/)
  }
})

test('current media denied or not prepared must not be sent as ordinary text', async () => {
  const messages = [user(video('voice.opus'),video('clip.mp4'))]
  for (const model of [{...gemini,capabilities:{audio:false}}, {publicId:'no-audio',protocol:'messages'}]) {
    await assert.rejects(Array.fromAsync(withAttachments({messages},model,assert.fail,assert.fail)), /音频/)
  }
  const events = []
  const request = async (action) => { events.push(action); return {token:'token',markers:['marker',null]} }
  await assert.rejects(Array.fromAsync(withAttachments({messages},{...gemini,capabilities:{audio:true}},assert.fail,request)), /附件/)
  assert.deepEqual(events,['media-open','media-close'])
})

clipTest('inline-only Gemini routes never offer an unsupported file upload', async ({file,signal}) => {
  let asked=0
  const inline=geminiUploads(account,assert.fail,async(files,options)=>{
    asked++
    assert.equal(options.inlineOnly,true)
    return 'inline'
  })
  assert.equal(await inline([file],signal,'gemini-helium-black@count',true),null)
  await assert.rejects(inline([file],signal,'gemini-helium-black@count',false),/随.*消息/)
  assert.equal(asked,1)
})

clipTest('unapproved historical videos do not leave the computer or even require a local file', async ({home,ref,signal}) => {
  const media=createMediaRelay(home,dir,assert.fail,signal,assert.fail,geminiUploads(account,assert.fail,assert.fail))
  const request=async (action,value)=>action==='media-open'?media.open(value):media.close(value.token)
  const earlier={...ref, attachmentId:'sha256:'+'1'.repeat(64)}
  const messages=[user({type:'file',attachment:earlier}),user({type:'text',text:'more'})]
  const [out]=await Array.fromAsync(withAttachments({messages},gemini,v=>[v],request))
  assert.match(out.messages[0].content[0].text, /private\.mp4/)
  assert.doesNotMatch(JSON.stringify(out),/mah-media/)
})

clipTest('Chat and non-Astra Responses send exact media in the gateway DTO, in original order',async({home,raw,ref,signal})=>{
  const sound=execFileSync(join(dir,'ffmpeg.exe'),['-loglevel','error','-f','lavfi','-i','anullsrc=r=16000:cl=mono','-t','1','-f','wav','pipe:1'],{windowsHide:true})
  const hash=createHash('sha256').update(sound).digest('hex')
  const root=join(home,'attachments','v1','file-objects',hash.slice(0,2))
  await mkdir(root,{recursive:true});await writeFile(join(root,hash),sound)
  const wav={name:'voice.wav',attachmentId:'sha256:'+hash,bytes:sound.length}
  for (const [protocol,model] of [['chat','mimo-v2.6-pro'],['responses','[官逆]gemini-3.1-pro-video@gemini-count']]){
    const chat=protocol==='chat'
    const route=chat?'/v1/chat/completions':'/v1/responses'
    const text=chat?'text':'input_text'
    const field=chat?'messages':'input'
    const image={type:chat?'image_url':'input_image',image_url:'data:image/png;base64,AA=='}
    let decisions=0
    const relay=createMediaRelay(home,dir,()=>{},signal,assert.fail,assert.fail,async(files,options)=>{
      assert.equal(options.model,model)
      assert.deepEqual(files.map(f=>f.attachmentId),[ref.attachmentId])
      decisions++
      return decisions===1?'cancel':'inline'
    })
    const ticket=await relay.open({refs:[wav,ref],protocol,model,audio:true,video:true})
    const content=[image,{type:text,text:'A'+ticket.markers[0]+' B '+ticket.markers[1]}]
    const body=Buffer.from(JSON.stringify({model,[field]:[{role:'user',content}]}))
    await assert.rejects(relay.send(body,route,assert.fail,signal),/取消/)
    const partial=Buffer.from(JSON.stringify({model,[field]:[{role:'user',content:ticket.markers[0]}]}))
    await assert.rejects(relay.send(partial,route,assert.fail,signal),/不完整/)
    const wire=await relay.send(body,route,b=>JSON.parse(b),signal)
    assert.equal(decisions,2)
    assert.equal(wire.model,model)
    assert.deepEqual(wire[field][0].content,[image,{type:text,text:'A'},
      {type:'input_audio',input_audio:{format:'wav',data:sound.toString('base64')}},
      {type:text,text:' B '},{type:chat?'video_url':'input_video',video_url:'data:video/mp4;base64,'+raw.toString('base64')}])
    assert.doesNotMatch(JSON.stringify(wire),/video_read|mah-media|private\.mp4|voice\.wav/)
    relay.close(ticket.token)
  }
})

clipTest('track probing refuses an audio-only route for a real video before posting',async({home,ref,signal})=>{
  const relay=createMediaRelay(home,dir,assert.fail,signal)
  await assert.rejects(relay.open({refs:[{...ref,name:'audio.webm'}],protocol:'chat',model:'test',audio:true,video:false}),/视频输入/)
})

test('Astra presents original file upload first; local reading and closing are distinct choices',()=>{
  const spec = astraVideoDialog(1, {model:'gpt-6.3-astra@sale'})
  assert.equal(spec.options.defaultId, 0)
  assert.match(spec.options.buttons[0], /原视频/)
  assert.match(spec.options.detail, /@sale/)
  assert.equal(spec.modes[0], 'server')
  assert.equal(spec.modes[1], 'client')
  assert.equal(spec.modes[spec.options.cancelId], 'cancel')
  const fallback = astraVideoDialog(2, {model:'gpt-6.3-astra@sale',localOnly:'需要 MP4'})
  assert.match(fallback.options.detail, /需要 MP4/)
  assert.ok(!fallback.modes.includes('server'))
  assert.equal(fallback.modes[fallback.options.defaultId], 'cancel')
})

clipTest('Astra @sale preserves full original bytes, model route, and server grant without reading frames', async({home,raw,ref,signal})=>{
  const model = 'gpt-6.3-astra@sale'
  let uploads = 0, prompts = 0
  const hosted = astraUploads(account,async(url,{body,headers})=>{
    assert.equal(headers['x-prism-video-model'],model)
    assert.equal(body.get('file').name,'video.mp4')
    assert.deepEqual(Buffer.from(await body.get('file').arrayBuffer()),raw)
    uploads++
    return Response.json({id:'file-sale',expires_at:Math.floor(Date.now()/1000)+3600})
  },async(files,options)=>{
    prompts++
    const {modes,options:dialog}=astraVideoDialog(files.length,options)
    return modes[dialog.defaultId]
  })
  const relay = createMediaRelay(home,dir,()=>{},signal,hosted)
  for(const prior of [false,true]){
    const ticket=await relay.open({refs:[ref],protocol:'responses',model,video:true,history:[prior]})
    const body=Buffer.from(JSON.stringify({model,input:[{role:'user',content:ticket.markers[0]}]}))
    const wire=await relay.send(body,'/v1/responses',(payload,id)=>{
      assert.equal(id,'file-sale')
      return JSON.parse(payload)
    },signal)
    assert.equal(wire.model,model)
    assert.deepEqual(wire.tools,[{type:'video_read',execution:'server'}])
    assert.deepEqual(wire.input[0].content,[{type:'input_video_reference',execution:'server',file_id:'file-sale'}])
    relay.close(ticket.token)
  }
  assert.equal(uploads,1)
  assert.equal(prompts,1)
})
