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
  const relay=createMediaRelay(home,dir,x=>events.push(x),abort.signal)
  const broker=await createBroker('https://example.invalid',{credential:'fixture'},async (url,options)=>{
    const body=JSON.parse(options.body)
    log.push(body)
    assert.ok(!JSON.stringify(body).includes('[[mah-media-'))
    if(!body.tools)return Response.json({ok:true})
    const video_id=body.input[0].content.find(p=>p.type==='input_video_reference').video_id
    assert.equal(body.store,false)
    assert.ok(body.include.includes('reasoning.encrypted_content'))
    if(!body.input.some(x=>x.type==='video_metadata_call_output'))return sse([{type:'video_metadata_call',video_id,call_id:'meta'}])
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
  assert.ok(events.some(e=>e.preview))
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
