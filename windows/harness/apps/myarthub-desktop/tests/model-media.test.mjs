import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createMediaRelay,encodeBody} from '../src/media-relay.mjs'
import {withAttachments} from '../src/media-attachments.mjs'
import {ModelOverrides,parsedConfig} from '../src/model-overrides.mjs'
import {readVideo} from '../src/media-codec.mjs'
import {siteIdentity,sites} from '../src/prism-site.mjs'
import {createSiteTransport} from '../src/site-transport.mjs'
import {createDevice,deviceId} from '../src/client-gateway.mjs'
import {inspectProof} from './fixtures/device-proof.mjs'
import {createBroker} from '../src/broker.mjs'
const data=JSON.parse(await readFile(new URL('../resources/official-models.json',import.meta.url))).content
test('local model edits merge by identity and nested field, deletions, order, additions and hidden flags survive',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'models-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'overrides.json'),store=new ModelOverrides(path,()=>{})
  const local=structuredClone(data),m=local.models.find(x=>x.kind==='text'&&x.publicId!==data.defaults.text)
  const id=m.publicId
  m.capabilities={...m.capabilities,audio:true,video:true,future:{a:'ok'}}
  m.hidden=true
  const added={...m,publicId:'extra',hidden:false}
  local.models.unshift(added)
  const drop=local.models.find(x=>x.kind==='text'&&![data.defaults.text,id,'extra'].includes(x.publicId)).publicId
  local.models=local.models.filter(x=>x.publicId!==drop)
  await store.save(data,local)
  const fresh=new ModelOverrides(path,()=>{});await fresh.load()
  const next=structuredClone(data)
  next.models.find(x=>x.publicId===id).name='Upstream'
  const {content,active}=fresh.resolve(next)
  assert.equal(content.models[0].publicId,'extra')
  assert.equal(content.models.find(x=>x.publicId===id).name,'Upstream')
  assert.deepEqual(content.models.find(x=>x.publicId===id).capabilities,m.capabilities)
  assert.ok(!active.models.some(x=>[id,drop].includes(x.publicId)))
  assert.throws(()=>parsedConfig({...local,baseURL:'https://example.invalid'}))
  assert.throws(()=>parsedConfig({...local,models:[...local.models,added]}))
  assert.deepEqual((await fresh.save(next,null)).active,next)
})
test('regular requests preserve the original file reference when native mode is off',async()=>{
  const o={messages:[{role:'user',content:[{type:'file',attachment:{name:'test.wav'}}]}]}
  for await(const v of withAttachments(o,{},x=>[x],()=>assert.fail()))assert.equal(v,o)
  assert.throws(()=>encodeBody({s:'a'.repeat(20_000_000)},'gemini'),/上限/)
})
const dir=process.env.PRISM_TEST_FFMPEG_DIR || fileURLToPath(new URL('../.desktop-build/media/bin/',import.meta.url))
const sse=(output)=>new Response('event: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:{output}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}})
test('actual decoder and loopback broker support native audio and Responses stateless video with history', {skip:process.platform!=='win32'},async t=>{
  const home=await mkdtemp(join(tmpdir(),'mah-media-'))
  const abort=new AbortController()
  t.after(async()=>{abort.abort();await rm(home,{recursive:true,force:true})})
  async function attach(name,opts){
    const target=join(home,name)
    execFileSync(join(dir,'ffmpeg.exe'),['-loglevel','error','-f','lavfi','-i','anullsrc=r=16000:cl=mono',...opts,'-t','1',target],{windowsHide:true})
    const raw=await readFile(target),hash=createHash('sha256').update(raw).digest('hex')
    const root=join(home,'attachments','v1','file-objects',hash.slice(0,2));await mkdir(root,{recursive:true});await writeFile(join(root,hash),raw)
    return {name,bytes:raw.length,attachmentId:'sha256:'+hash}
  }
  const clip=await attach('test.mp4',['-f','lavfi','-i','testsrc2=s=160x120:r=10','-c:v','mpeg4','-c:a','aac'])
  const wav=await attach('test.wav',[])
  const events=[],log=[]
  let approvals=0
  const relay=createMediaRelay(home,dir,x=>events.push(x),abort.signal,async(count,{model})=>{
    assert.equal(count,1)
    assert.equal(model,'gpt-6.3-astra@sale')
    approvals++
    return 'client'
  },assert.fail,assert.fail)
  const broker=await createBroker('https://example.invalid',{credential:'fixture'},async (url,options)=>{
    const body=JSON.parse(options.body)
    log.push(body)
    assert.ok(!JSON.stringify(body).includes('[[mah-media-'))
    if(!body.tools)return Response.json({ok:true})
    const video_id=body.input[0].content.find(p=>p.type==='input_video_reference').video_id
    assert.equal(body.store,false)
    assert.ok(body.include.includes('reasoning.encrypted_content'))
    if(!body.input.some(x=>x.type==='video_metadata_call_output'))return sse([{type:'video_metadata_call',video_id,execution:'client',call_id:'meta'}])
    if(!body.input.some(x=>x.type==='video_read_call_output'))return sse([{type:'reasoning',encrypted_content:'fixture'},{type:'video_read_call',video_id,execution:'client',call_id:'clip',modalities:['frames','audio'],start_seconds:0,end_seconds:1,frames:{fps:2,size:{width:80,height:60}},compression:0.05}])
    return sse([{type:'message',content:[]}])
  },{media:relay})
  t.after(()=>broker.close())
  for(const protocol of ['chat','gemini','responses']){
    const gem=protocol==='gemini',res=protocol==='responses'
    const path=gem?'/v1beta/models/fixture:generateContent':res?'/v1/responses':'/v1/chat/completions'
    const refs=res?[wav,clip]:[wav]
    const model=res?'gpt-6.3-astra@sale':'fixture'
    const ticket=await relay.open({model,refs,protocol,audio:true,video:true})
    const user={role:'user',[gem?'parts':'content']:[{text:'Read this '+ticket.markers.join(' ')}]}
    const reply=await fetch(broker.origin+path,{method:'POST',headers:{'x-myarthub-epoch':broker.epoch,authorization:'Bearer '+broker.access,'x-goog-api-key':broker.access,'content-type':'application/json'},body:JSON.stringify({model,[gem?'contents':res?'input':'messages']:[user]})})
    const raw=await reply.text()
    assert.equal(reply.status,200,raw.slice(0,150))
    relay.close(ticket.token)
  }
  assert.equal(log.length,5)
  assert.equal(log[0].messages[0].content[1].input_audio.format,'wav')
  assert.equal(log[1].contents[0].parts[1].inlineData.mimeType,'audio/wav')
  assert.match(log[2].input[0].content[1].audio_url,/^data:audio\/wav/)
  const input=log.at(-1).input
  assert.equal(input[2].output.has_audio,true)
  assert.equal(input[3].encrypted_content,'fixture')
  assert.deepEqual(input.at(-1).output.frames.map(x=>x.timestamp_seconds),[0,0.5])
  assert.match(input.at(-1).output.audio.audio_url,/^data:audio\/wav/)
  assert.equal(approvals,1)
  assert.ok(events.every(e=>!e.preview))
  assert.ok(events.some(e=>e.message.includes('读取视频信息')))
  assert.ok(events.some(e=>e.message.includes('画面、音频')))
  assert.doesNotMatch(JSON.stringify(log),/file_id|video_url|data:video|private\.mp4|execution":"server/)
  assert.doesNotMatch(JSON.stringify(log[2]),/image\/jpeg|video_read_call_output|video_metadata_call_output/)
  // Cover each accepted extension using a real, silent fixture.
  for(const ext of ['mp3','m4a','ogg','flac','webm','aac','aiff','opus','oga']){
    const sound=await attach('audio.'+ext,ext==='webm'?['-c:a','libopus']:[])
    for(const protocol of ['chat','gemini','responses']){
      const model=protocol==='responses'?'gpt-6.3-astra@sale':'fixture'
      const {markers,token}=await relay.open({refs:[sound],audio:true,model,protocol})
      const gem=protocol==='gemini',res=protocol==='responses'
      const body={model,[gem?'contents':res?'input':'messages']:[{role:'user',[gem?'parts':'content']:[{text:markers[0]}]}]}
      await relay.send(Buffer.from(JSON.stringify(body)),gem?'/v1beta/models/fixture:generateContent':res?'/v1/responses':'/v1/chat/completions',async raw=>{
        const data=JSON.parse(raw)
        if(gem)assert.ok(data.contents[0].parts[0].inlineData.data.length)
        else if(res)assert.match(data.input[0].content[0].audio_url,/^data:audio\//)
        else assert.equal(data.messages[0].content[0].input_audio.format,ext==='mp3'?'mp3':'wav')
        return Response.json({})
      },abort.signal)
      relay.close(token)
    }
  }
  await assert.rejects(relay.open({refs:[{...clip,attachmentId:'../'}]}),/标识/)
})

test('native and cropped frame requests use the effective size for pixel, dimension and count limits',async()=>{
  const video_id='video_sample'
  const file={video_id,meta:{width:4096,height:2160,duration_seconds:10,has_audio:true}}
  const request={type:'video_read_call',execution:'client',video_id,call_id:'r',start_seconds:0,end_seconds:1,modalities:['frames']}
  const signal=new AbortController().signal
  const filters=[]
  const decode=async(probe,path,args)=>{
    filters.push(args[args.indexOf('-vf')+1])
    return Buffer.from('sample')
  }
  const crop={x:10,y:16,width:512,height:256}
  for(const frames of [{fps:1},{fps:1,crop},{fps:1,crop,size:{width:128,height:64}}]){
    await readVideo(file,{...request,frames},decode,signal)
  }
  assert.deepEqual(filters,['scale=4096:2160','crop=512:256:10:16:exact=1,scale=512:256','crop=512:256:10:16:exact=1,scale=128:64'])
  for(const frames of [{fps:19},{fps:20,crop:{x:0,y:0,width:4001,height:2000}},{fps:1,size:null},
    {fps:1,size:{}},{fps:1,crop:{...crop,x:4050}},{fps:1,size:{width:8193,height:1}}]){
    await assert.rejects(readVideo(file,{...request,frames},assert.fail,signal),/参数无效/)
  }
  for(const width of [0,8193,undefined]){
    await assert.rejects(readVideo({...file,meta:{...file.meta,width}},{...request,frames:{fps:1}},assert.fail,signal),/参数无效/)
  }
  await assert.rejects(readVideo(file,{...request,frames:{fps:120,crop},end_seconds:2.01},assert.fail,signal),/参数无效/)
  const smaller=await readVideo(file,{...request,frames:{fps:19,crop}},decode,signal)
  assert.equal(smaller.output.frames.length,19)
})

for(const mode of ['manual','device']){
  test(mode+' gateway reads metadata, native frames, a crop and a separate audio interval with no Files traffic',
    {skip:process.platform!=='win32'},async t=>{
    const home=await mkdtemp(join(tmpdir(),'prism-on-demand-'))
    const ctrl=new AbortController()
    t.after(async()=>{ctrl.abort();await rm(home,{recursive:true,force:true})})
    const device=mode==='device'?createDevice():undefined
    const account=device?siteIdentity(sites[0],deviceId(device),7,Date.now()+60000,device):siteIdentity(sites[0],'sk-local-test-only')
    const src=join(home,'synth.mp4')
    execFileSync(join(dir,'ffmpeg.exe'),['-v','error','-f','lavfi','-i','testsrc2=s=160x120:r=8',
      '-f','lavfi','-i','sine=frequency=330:sample_rate=16000','-t','2','-c:v','mpeg4','-c:a','aac',src],{windowsHide:true})
    const bytes=await readFile(src),hash=createHash('sha256').update(bytes).digest('hex')
    const folder=join(home,'attachments','v1','file-objects',hash.slice(0,2))
    await mkdir(folder,{recursive:true})
    await writeFile(join(folder,hash),bytes)
    const ref={name:'private.mp4',bytes:bytes.length,attachmentId:'sha256:'+hash}
    const model=mode==='device'?'gpt-6.3-astra@sale':'gpt-6.3-astra'
    let prompts=0
    const events=[],requests=[]
    const media=createMediaRelay(home,dir,status=>events.push(status),ctrl.signal,async(n,opts)=>{
      assert.equal(n,1)
      assert.equal(opts.model,model)
      prompts++
      return 'client'
    },assert.fail,assert.fail)
    const transport=async(url,options)=>{
      assert.equal(url,account.origin+'/client-gateway/windows/v1/responses')
      const h=new Headers(options.headers)
      assert.equal(h.has('x-prism-video-file'),false)
      assert.equal(h.has('x-prism-video-model'),false)
      if(device)assert.equal(inspectProof(h.get('dpop')).id,account.credential)
      else assert.equal(h.has('dpop'),false)
      assert.equal(h.get('authorization'),(device?'DPoP ':'Bearer ')+account.credential)
      const body=JSON.parse(options.body)
      assert.equal(body.model,model)
      assert.equal(body.store,false)
      assert.deepEqual(body.tools,[{type:'video_read',execution:'client'}])
      assert.doesNotMatch(JSON.stringify(body),/data:video|video_url|file_id|execution":"server|mah-media|private\.mp4/)
      assert.ok(!options.body.includes(bytes.toString('base64')))
      requests.push(body)
      const {video_id}=body.input[0].content[0]
      const call={video_id,execution:'client',type:'video_read_call',call_id:'read'+requests.length}
      if(requests.length===1)return sse([{...call,type:'video_metadata_call'}])
      if(requests.length===2)return sse([{...call,modalities:['frames'],start_seconds:0,end_seconds:0.5,frames:{fps:2}}])
      if(requests.length===3)return sse([{...call,modalities:['frames'],start_seconds:0.5,end_seconds:1,frames:{fps:2,
        crop:{left:8,top:12,width:70,height:54}}}])
      if(requests.length===4)return sse([{...call,modalities:['audio'],start_seconds:1,end_seconds:1.5}])
      return sse([{type:'message',role:'assistant',content:[]}])
    }
    const send=createSiteTransport({account,transport,lifetime:()=>ctrl.signal,authorize:assert.fail})
    const broker=await createBroker(account.origin,account,send,{media})
    t.after(()=>broker.close())
    const ticket=await media.open({model,refs:[ref],protocol:'responses',video:true})
    const response=await fetch(broker.origin+'/v1/responses',{method:'POST',
      headers:{'x-myarthub-epoch':broker.epoch,authorization:'Bearer '+broker.access,'content-type':'application/json'},
      body:JSON.stringify({model,input:[{role:'user',content:ticket.markers[0]}]})})
    assert.equal(response.status,200,await response.text())
    media.close(ticket.token)
    assert.deepEqual([prompts,requests.length],[1,5])
    assert.equal(events.some(e=>e.videoResult),false)
    assert.doesNotMatch(JSON.stringify(requests.slice(0,2)),/data:audio|data:image/)
    const metadata=requests[1].input.at(-1).output
    assert.deepEqual([metadata.width,metadata.height,metadata.has_audio],[160,120,true])
    for(const [index,ts,width,height] of [[2,0,160,120],[3,0.5,70,54]]){
      const out=requests[index].input.at(-1).output
      assert.deepEqual(Object.keys(out),['frames'])
      assert.equal(out.frames.length,1)
      assert.equal(out.frames[0].timestamp_seconds,ts)
      const jpg=Buffer.from(out.frames[0].image_url.split(',')[1],'base64')
      const size=execFileSync(join(dir,'ffprobe.exe'),['-v','error','-i','pipe:0','-show_entries','stream=width,height','-of','json'],
        {input:jpg,windowsHide:true})
      assert.deepEqual(JSON.parse(size).streams[0],{width,height})
    }
    const sound=requests[4].input.at(-1).output
    assert.deepEqual(Object.keys(sound),['audio'])
    assert.equal(sound.audio.start_seconds,1)
    const wave=Buffer.from(sound.audio.audio_url.split(',')[1],'base64')
    const pcm=execFileSync(join(dir,'ffmpeg.exe'),['-v','error','-ss','1','-i',src,'-t','0.5','-vn','-ac','1','-ar','16000','-f','s16le','pipe:1'],{windowsHide:true})
    assert.equal(pcm.length,16000)
    assert.deepEqual(wave.subarray(wave.indexOf('data',12)+8),pcm)
  })
}
