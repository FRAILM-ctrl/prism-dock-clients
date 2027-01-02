import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LlmAdapter, projectFilesToText} from '@deepseek-ai/dsh-llm'
import {astraVideoDialog, geminiUploads, astraVideoModel, canReadVideo, geminiVideo} from '../src/video-input.mjs'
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
    if (value.protocol==='responses') {
      const token='a'.repeat(36)
      return {token,markers:value.refs.map((_,i)=>'[[mah-media-'+token+'-'+i+']]')}
    }
    return {token:'example', markers:value.refs.map((ref,i) => value.history[i] ? null : 'native:'+ref.name)}
  }
  const run = model => Array.fromAsync(withAttachments({messages}, model, value => [value], request, projectedFileOrigin))
  await run({publicId:astraVideoModel, protocol:'responses'})
  const [result] = await run(gemini)
  await assert.rejects(run({...gemini, capabilities:{video:false}}), /视频/)
  assert.deepEqual(opened, [['new.mov','ok.mp4'], ['ok.mp4','new.mov','ok.mp4']])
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

clipTest('Astra uses only local references on every turn and preserves unrelated tools',async({home,ref,raw,signal})=>{
  let choices=0
  const relay=createMediaRelay(home,dir,()=>{},signal,async (count,{model})=>{
    assert.equal(count,1)
    assert.equal(model,astraVideoModel)
    choices++
    return 'client'
  },assert.fail,assert.fail)
  const ids=new Set()
  for(let turn=0;turn<2;turn++){
    const {token,markers}=await relay.open({refs:[ref],protocol:'responses',model:astraVideoModel,video:true})
    const body=Buffer.from(JSON.stringify({model:astraVideoModel,input:[{role:'user',content:markers[0]}],
      tools:[{type:'web_search'}],previous_response_id:'resp_old',store:true,parallel_tool_calls:true}))
    await relay.send(body,'/v1/responses',(data,grant)=>{
      assert.equal(grant,undefined)
      assert.ok(!data.includes(raw.toString('base64')))
      const result=JSON.parse(data)
      const {video_id}=result.input[0].content[0]
      assert.match(video_id,/^video_[0-9a-f]{36}$/)
      ids.add(video_id)
      assert.deepEqual(result.input[0].content,[{type:'input_video_reference',execution:'client',video_id}])
      assert.deepEqual(result.tools,[{type:'web_search'},{type:'video_read',execution:'client'}])
      assert.equal(result.store,false)
      assert.equal(result.parallel_tool_calls,false)
      assert.equal(result.previous_response_id,undefined)
      return Response.json({status:'completed',output:[]})
    },signal)
    relay.close(token)
  }
  assert.equal(ids.size,2)
  assert.equal(choices,2)
})

clipTest('Gemini rejects GPT and unknown upload targets, oversize inline data and modified files',async({file,signal})=>{
  for(const id of [undefined,'unknown','gpt-6.3-astra','openai/gpt-6.3-astra','GPT-6.3-ASTRA@sale','gemini-2.5-pro@bad@route']){
    await assert.rejects(geminiUploads(account,assert.fail,assert.fail)([file],signal,id,true),/Gemini/)
  }
  await assert.rejects(geminiVideo({...file,bytes:15000001},signal),/限制/)
  let calls=0
  const upload=geminiUploads(account,async()=>{calls++;throw Error('timeout')},async()=>'server')
  await assert.rejects(upload([file],signal,gem),/未自动重传/)
  assert.equal(calls,1)
  await writeFile(file.path,Buffer.alloc(file.bytes))
  await assert.rejects(upload([file],signal,gem),/变更/)
  assert.equal(calls,1)
})

clipTest('Files 503 diagnostics are bounded, match only exact site failures and never replay the upload', async({file,signal})=>{
  const failure = (message,type='video_upload_error') => Response.json({error:{message,type,extra:'ignored-private'}},{status:503})
  for (const [response,expect] of [
    [failure('video upload unavailable on this channel'),/当前线路暂不提供原视频上传/],
    [failure('video transport unavailable'),/站点的视频传输服务暂不可用/],
    [failure('video authorization store unavailable'),/站点的视频授权服务暂不可用/],
    [failure('video upload authorization could not be saved; do not automatically retry'),/文件可能已上传.*请勿重复上传/],
    [failure('video transport unavailable','unknown'),/原视频上传服务异常/],
    [failure('video transport unavailable ignored-private'),/原视频上传服务异常/],
    [failure('ignored-private'.repeat(350)),/原视频上传服务异常/],
    [new Response('ignored-private',{status:503,headers:{'content-type':'application/json'}}),/原视频上传服务异常/],
    [new Response('<html>ignored-private</html>',{status:503}),/原视频上传服务异常/],
  ]) {
    let calls=0
    const resolve=geminiUploads(account,async()=>{calls++;return response},async()=>'server')
    await assert.rejects(resolve([file],signal,gem),error=>{
      assert.match(error.message,/HTTP 503.*未自动重传/)
      assert.match(error.message,expect)
      assert.doesNotMatch(error.message,/ignored-private|video_upload_error/)
      return true
    })
    assert.equal(calls,1)
  }
})

clipTest('an unreadable response body cannot mask an observed HTTP status',async({file,signal})=>{
  const response=Response.json({error:{message:'ignored-private'}},{status:503})
  const reader=response.body.getReader()
  try {
    const resolve=geminiUploads(account,async()=>response,async()=>'server')
    await assert.rejects(resolve([file],signal,gem),{status:503,reason:'service'})
  } finally { await reader.cancel(); reader.releaseLock() }
})

clipTest('an unending Files error body cannot block cancellation or turn into an automatic retry', async({file})=>{
  for (const cancel of [false,true]) {
    const controller=new AbortController()
    let calls=0,stopped=0
    const resolve=geminiUploads(account,async()=>{
      calls++
      return new Response(new ReadableStream({
        pull(){if(cancel) setImmediate(()=>controller.abort())},
        cancel(){stopped++},
      }),{status:503,headers:{'content-type':'application/json'}})
    },async()=>'server')
    const guard=setTimeout(()=>controller.abort(),5000)
    try {
      await assert.rejects(resolve([file],controller.signal,gem),cancel?{name:'AbortError'}:/HTTP 503.*未自动重传/)
      assert.equal(stopped,1)
      assert.equal(calls,1)
    } finally { clearTimeout(guard) }
  }
})

clipTest('Files failures retain the gateway status through the broker and end the turn without inference or a second upload',async({home,ref,signal})=>{
  const cases=[
    [503,'new_api_error','model_not_found','No available channel for model gpt-6.3-astra under group gpt (distributor) (request id: private-marker)','MEDIA_VIDEO_NO_CHANNEL'],
    [503,'new_api_error','model_not_found','分组 gpt 下模型 gpt-6.3-astra 无可用渠道（distributor）','MEDIA_VIDEO_NO_CHANNEL'],
    [503,'new_api_error','model_not_found','Failed to get available channel for model private-marker','MEDIA_VIDEO_SERVICE'],
    [409,'new_api_error','video_input_unsupported','private-marker','MEDIA_VIDEO_UNSUPPORTED'],
    [503,'new_api_error','video_input_unavailable','private-marker','MEDIA_VIDEO_NO_CHANNEL'],
    [409,'video_upload_error',undefined,'this channel does not support Astra Files','MEDIA_VIDEO_UNSUPPORTED'],
    [409,'video_upload_error',undefined,'this channel does not support Gemini Files','MEDIA_VIDEO_UNSUPPORTED'],
    [409,'video_upload_error',undefined,'upload requires a compatible single-key channel','MEDIA_VIDEO_UNSUPPORTED'],
    [409,'other',undefined,'private-marker','MEDIA_VIDEO_UPLOAD'],
    [400,'video_upload_error',undefined,'unsupported video upload model','MEDIA_VIDEO_UNSUPPORTED'],
    [400,'video_upload_error',undefined,'invalid video fields','MEDIA_VIDEO_INVALID'],
    [400,'video_upload_error',undefined,'unsupported video format','MEDIA_VIDEO_FILE'],
    [400,'video_upload_error',undefined,'unreadable video','MEDIA_VIDEO_FILE'],
    [400,'other',undefined,'unsupported video upload model','MEDIA_VIDEO_UPLOAD'],
    [503,'video_upload_error','video_input_unavailable','video transport unavailable','MEDIA_VIDEO_TRANSPORT'],
    [503,'video_upload_error','video_input_unavailable','video authorization store unavailable','MEDIA_VIDEO_AUTH_SERVICE'],
    [503,'video_upload_error',undefined,'invalid Gemini video channel','MEDIA_VIDEO_CHANNEL'],
    [503,'video_upload_error','video_input_unavailable','video upload authorization could not be saved; do not automatically retry','MEDIA_VIDEO_SAVE_FAILED'],
    [502,'video_upload_error','video_input_unavailable','video upload outcome unknown','MEDIA_VIDEO_RECEIPT'],
    [502,'video_upload_error',undefined,'Gemini video upload outcome unknown; do not automatically retry','MEDIA_VIDEO_RECEIPT'],
    [502,'video_upload_error',undefined,'this channel does not support Gemini Files','MEDIA_VIDEO_SERVICE'],
    [503,'other','video_input_unsupported','private-marker','MEDIA_VIDEO_SERVICE'],
    [401,'other',undefined,'private-marker','MEDIA_VIDEO_AUTH'],
    [403,'other',undefined,'private-marker','MEDIA_VIDEO_FORBIDDEN'],
    [408,'other',undefined,'private-marker','MEDIA_VIDEO_TIMEOUT'],
    [413,'video_upload_error',undefined,'video exceeds upload limit','MEDIA_VIDEO_TOO_LARGE'],
    [415,'other',undefined,'private-marker','MEDIA_VIDEO_FILE'],
    [429,'video_upload_error',undefined,'too many video uploads','MEDIA_VIDEO_LIMITED'],
    [500,'video_upload_error',undefined,'video encoding failed','MEDIA_VIDEO_ENCODING'],
    [504,'other',undefined,'private-marker','MEDIA_VIDEO_TIMEOUT'],
  ]
  let gateway, uploads=0, inference=0, closed=0
  const hosted=geminiUploads(account,async()=>{uploads++;return gateway},async()=>'server')
  const media=createMediaRelay(home,dir,()=>{},signal,assert.fail,hosted)
  const request=async(name,value)=>{
    if(name==='media-open')return media.open(value)
    closed++
    media.close(value.token)
  }
  const broker=await createBroker(account.origin,account,async()=>{inference++;assert.fail('unexpected model call')},{media})
  const model={publicId:gem,protocol:'gemini'}
  const messages=[{role:'user',content:[{type:'file',attachment:ref}]}]
  try {
    for(const [status,type,code,message,expected] of cases){
      gateway=Response.json({error:{type,code,message,detail:'private-marker'}},{status})
      const stream=async function*({messages}){
        const result=await fetch(broker.origin+'/v1beta/models/'+gem+':generateContent',{
          method:'POST',headers:{'x-myarthub-epoch':broker.epoch,authorization:'Bearer '+broker.access,'content-type':'application/json'},
          body:JSON.stringify({contents:[{role:'user',parts:messages[0].content.map(({text})=>({text}))}]}),
        })
        const body=await result.text()
        assert.equal(result.status,status)
        assert.equal(JSON.parse(body).error.code,'MEDIA_INPUT_ERROR')
        assert.doesNotMatch(body,/private-marker|private\.mp4|model_not_found|请检查站点支持/)
        const failure={status,code:status>=500?'SERVER':'PI_AI_ERROR',message:'myarthub-responses API error ('+status+'): '+body}
        yield {type:'finish',reason:{kind:'error',failure}}
      }
      const [item]=await Array.fromAsync(withAttachments({messages},model,stream,request))
      assert.equal(item.reason.failure.code,expected)
      assert.equal(item.reason.failure.status,status)
      assert.deepEqual(item.reason.failure.message.match(/HTTP \d+/g),['HTTP '+status])
      assert.doesNotMatch(JSON.stringify(item),/private-marker|private\.mp4|model_not_found/)
    }
    assert.deepEqual([uploads,closed,inference],[cases.length,cases.length,0])
  } finally {await broker.close()}
})

clipTest('loopback broker pins file and model requests; a stale grant prompts without replay',async({home,ref,signal})=>{
  let uploads=0, choices=0
  const seen=[]
  const hosted=geminiUploads(account,async()=>{
    uploads++
    return geminiGrant('files/routefixture')
  },async()=>++choices===1?'server':'cancel')
  const media=createMediaRelay(home,dir,()=>{},signal,assert.fail,hosted)
  const broker=await createBroker(account.origin,account,async(url,opts)=>{
    seen.push([String(url),opts.headers['x-prism-video-file'],JSON.parse(opts.body).contents[0].parts[0].fileData.fileUri])
    const body=new ReadableStream({cancel(){throw Error('failed to discard the error body')}})
    return new Response(body,{status:410,headers:{'x-prism-video-invalid':'1'}})
  },{media})
  try {
    for (const [status,reason] of [[410,/HTTP 410.*失效/],[400,/取消/]]) {
      const ticket=await media.open({refs:[ref],model:gem,video:true,protocol:'gemini'})
      const response=await fetch(broker.origin+'/v1beta/models/'+gem+':generateContent',{
        method:'POST',headers:{'x-myarthub-epoch':broker.epoch,authorization:'Bearer '+broker.access,'content-type':'application/json'},
        body:JSON.stringify({contents:[{role:'user',parts:[{text:ticket.markers[0]}]}]}),
      })
      assert.equal(response.status,status)
      assert.match((await response.json()).error.message,reason)
      media.close(ticket.token)
    }
    assert.deepEqual(seen,[[account.origin+'/v1beta/models/'+gem+':generateContent','files/routefixture','https://provider.invalid/v1beta/files/routefixture']])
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
  const ctrl=new AbortController()
  let count=0
  const upload=geminiUploads(account,async()=>{
    count++
    ctrl.abort()
    throw new Error('disconnected')
  },async()=>'server')
  await assert.rejects(upload([file],ctrl.signal,gem),{name:'AbortError',message:'已取消发送视频'})
  assert.equal(count,1)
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
  const hosted = geminiUploads(owner, async () => {
    uploads++
    return geminiGrant()
  }, async () => ++choices === 1 ? 'server' : 'cancel')
  await hosted([file], signal, gem)
  owner.credential = 'fixture-new'
  await assert.rejects(hosted([file], signal, gem), /取消/)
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

test('Astra offers only explicit on-demand reading and cancellation in both languages',()=>{
  for(const locale of ['zh','en']){
    const {modes,options}=astraVideoDialog(2,{model:'gpt-6.3-astra@sale'},locale)
    assert.deepEqual(modes,['client','cancel'])
    assert.deepEqual(options.buttons,locale==='zh'?['本地按需读取','取消']:['Read locally on demand','Cancel'])
    assert.match(options.detail,/@sale.*2/)
    assert.match(options.detail,locale==='zh'?/信息.*画面.*音频/:/metadata.*frames.*audio/)
    assert.doesNotMatch(options.detail,/64 MiB|MP4|Files|上传|upload/i)
    assert.equal(modes[options.defaultId],'cancel')
    assert.equal(modes[options.cancelId],'cancel')
  }
})

clipTest('Astra @sale keeps the route and reads a large MP4 locally without retaining history',async({home,raw,ref,signal})=>{
  const model='gpt-6.3-astra@sale'
  const pad=Buffer.alloc(65*1024**2-raw.length)
  pad.writeUInt32BE(pad.length)
  pad.write('free',4)
  const bytes=Buffer.concat([raw,pad])
  const hash=createHash('sha256').update(bytes).digest('hex')
  const root=join(home,'attachments','v1','file-objects',hash.slice(0,2))
  await mkdir(root,{recursive:true})
  await writeFile(join(root,hash),bytes)
  const large={...ref,bytes:bytes.length,attachmentId:'sha256:'+hash}
  let prompts=0,calls=0
  const relay=createMediaRelay(home,dir,()=>{},signal,async()=>{prompts++;return 'client'},assert.fail,assert.fail)
  const ticket=await relay.open({refs:[large],protocol:'responses',model,video:true})
  const body=Buffer.from(JSON.stringify({model,input:[{role:'user',content:ticket.markers[0]}]}))
  await relay.send(body,'/v1/responses',(payload,id)=>{
    calls++
    assert.equal(id,undefined)
    assert.ok(payload.length<1024)
    const wire=JSON.parse(payload)
    assert.equal(wire.model,model)
    assert.deepEqual(wire.tools,[{type:'video_read',execution:'client'}])
    const part=wire.input[0].content[0]
    assert.deepEqual(part,{type:'input_video_reference',execution:'client',video_id:part.video_id})
    if(calls===1)return Response.json({status:'completed',output:[{type:'video_metadata_call',video_id:part.video_id,call_id:'m',execution:'client'}]})
    assert.equal(wire.input.at(-1).output.width,120)
    return Response.json({status:'completed',output:[]})
  },signal)
  relay.close(ticket.token)
  const history=await relay.open({refs:[large],protocol:'responses',model,video:true,history:[true]})
  assert.deepEqual(history.markers,[null])
  assert.deepEqual([prompts,calls],[1,2])
})
