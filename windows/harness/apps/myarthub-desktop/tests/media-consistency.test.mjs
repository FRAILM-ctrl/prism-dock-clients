import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withAttachments } from '../src/media-attachments.mjs'
import { createMediaRelay } from '../src/media-relay.mjs'
import { astraUploads, astraVideoDialog, geminiUploads } from '../src/video-input.mjs'

const account = { origin:'https://shenqivip.com', credential:'fixture' }
const model = 'gpt-6.3-astra@sale'
const route = '/v1/responses'
const responseBody = (content, id=model) => Buffer.from(JSON.stringify({model:id,input:[{role:'user',content}]}))
const grant = () => Response.json({id:'file-clip',expires_at:Math.floor(Date.now()/1000)+3600})
const mp4 = 'mov,mp4,m4a,3gp,3g2,mj2'

// Exercise the content-addressed store and relay without FFmpeg, Electron or HTTP.
// Only the external probe/decoder and the remote endpoints are simulated.
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(),'prism-media-'))
  const ctrl = new AbortController()
  t.after(async () => { ctrl.abort(); await rm(home,{recursive:true,force:true}) })
  const probes = new Map()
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
    if (args.includes('mjpeg')) return Buffer.from('preview')
    assert.ok(args.includes('wav'))
    return Buffer.from('RIFF0000WAVEdata0000sound')
  }
  const {signal} = ctrl
  const relay = (astra,gemini,inline) => createMediaRelay(home,'',()=>{},signal,astra,gemini,inline,exec)
  const open = (media,refs,history=[],id=model) =>
    media.open({refs,history,protocol:'responses',model:id,audio:true,video:true})
  return {put,signal,relay,open}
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
  for (const action of ['cancel','close']) {
    const hosted = astraUploads(account,assert.fail,async (files,selection)=>{
      const {modes,options} = astraVideoDialog(files.length,selection)
      assert.equal(modes[options.defaultId],'server')
      if (action==='cancel') return modes[options.cancelId]
      media.close(ticket.token)
      assert.equal(selection.signal.aborted,true)
      return 'server'
    })
    const media = relay(hosted)
    const ticket = await open(media,[ref])
    await assert.rejects(media.send(responseBody(ticket.markers[0]),route,assert.fail,signal),{name:'AbortError'})
    media.close(ticket.token)
  }
  const media = relay(async files=>{
    media.close(ticket.token)
    return new Map([[files[0].attachmentId,'file-clip']])
  })
  const ticket = await open(media,[ref])
  await assert.rejects(media.send(responseBody(ticket.markers[0]),route,assert.fail,signal),{name:'AbortError'})
})

test('a supported MP4 can still use local video_read without uploading the original',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  let choices=0, calls=0
  const media = relay(astraUploads(account,assert.fail,async (files,selection)=>{
    choices++
    const {modes} = astraVideoDialog(files.length,selection)
    assert.deepEqual(modes,['server','client','cancel'])
    return 'client'
  }))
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

test('Astra checks every alias and actual container before deduplication and before grant reuse',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  const ref = await put('clip.mp4'), alias = {...ref,name:'alias.mov'}
  let uploads=0, choices=0
  const hosted = astraUploads(account,async()=>{uploads++;return grant()},async(files,selection)=>{
    choices++
    const {modes} = astraVideoDialog(files.length,selection)
    if (selection.localOnly) assert.deepEqual(modes,['client','cancel'])
    return selection.localOnly?'client':'server'
  })
  const media = relay(hosted)
  async function turn(refs,execution,id=model) {
    const ticket = await open(media,refs,[],id)
    let calls=0
    await media.send(responseBody(ticket.markers.join(' '),id),route,b=>{
      calls++
      const value = JSON.parse(b)
      assert.deepEqual(value.tools,[{type:'video_read',execution}])
      const videos = value.input[0].content.filter(x=>x.type==='input_video_reference')
      assert.equal(videos.length,refs.length)
      assert.ok(videos.every(x=>x.execution===execution))
      return Response.json({status:'completed',output:[]})
    },signal)
    assert.equal(calls,1)
    media.close(ticket.token)
  }
  await turn([ref,alias],'client')
  await turn([alias,ref],'client')
  await turn([await put('renamed.mp4','video',mp4,'qt  ')],'client')
  await turn([await put('renamed.mp4','video','matroska,webm','')],'client')
  await turn([ref],'client','gpt-6.3-astra-sale')
  assert.equal(uploads,0)
  await turn([ref,{...ref,name:'copy.MP4'}],'server')
  await turn([alias],'client')
  assert.equal(hosted.hasGrant(model,alias),false)
  await turn([ref],'server')
  assert.deepEqual([choices,uploads],[7,1])
})

test('Astra text and audio-only MP4/WebM follow-ups reuse the original once; an actual new clip replaces it',async t=>{
  const {put,signal,relay,open} = await fixture(t)
  let uploads=0, prompts=0
  const hosted = astraUploads(account,async()=>{uploads++;return grant()},async()=>{prompts++;return 'server'})
  const media = relay(hosted)
  const request = async (action,value)=>action==='media-open'?media.open(value):media.close(value.token)
  const input = (...refs)=>({role:'user',content:refs.map(attachment=>({type:'file',attachment}))})
  const first = await put('clip.mp4','video',mp4,'mp42')
  const history = input(first)
  async function* stream({messages}) {
    const body = Buffer.from(JSON.stringify({model,input:messages}))
    yield await media.send(body,route,b=>JSON.parse(b),signal)
  }
  for (const next of [null,'text','voice.mp4','voice.webm']) {
    const messages = [history]
    if (next==='text') messages.push({role:'user',content:[{type:'text',text:'more'}]})
    else if (next) messages.push(input(await put(next,'audio')))
    const [wire] = await Array.fromAsync(withAttachments({messages},{publicId:model,protocol:'responses'},stream,request))
    assert.equal(wire.input[0].content[0].file_id,'file-clip')
    if (next && next!=='text') assert.match(wire.input[1].content[0].audio_url,/^data:audio\//)
  }
  const other = await open(media,[first,await put('other.webm','video','matroska,webm','')],[true,false])
  assert.equal(other.markers[0],null)
  media.close(other.token)
  assert.deepEqual([uploads,prompts],[1,1])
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
