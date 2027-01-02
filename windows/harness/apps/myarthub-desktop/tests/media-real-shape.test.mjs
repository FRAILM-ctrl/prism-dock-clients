import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { createBroker } from '../src/broker.mjs'
import { canReadAudio, canReadVideo } from '../src/media-catalog.mjs'
import { createMediaRelay } from '../src/media-relay.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { createSiteTransport } from '../src/site-transport.mjs'
import { geminiUploads } from '../src/video-input.mjs'
import { uploadSession } from './fixtures/upload-session.mjs'

const account = {origin:'https://shenqivip.com', credential:'fixture'}
const gateway = account.origin + '/client-gateway/windows'
const astra = 'gpt-6.3-astra@sale'
const gemini = 'gemini-2.5-pro@ultra'
const fileData = {mimeType:'video/mp4', fileUri:'https://fixture.invalid/v1beta/files/clip'}
const recording = Buffer.from('synthetic M4A with cover')
const clip = Buffer.from('synthetic MP4 with sound')
const wav = Buffer.from('RIFF\x11\0\0\0WAVEdata\x05\0\0\0sound').toString('base64')

function model(id, endpoints, extra = {}) {
  return siteCatalog({data:[{id, supported_endpoint_types:endpoints, ...extra}]}).models[0]
}

// As in media-consistency, simulate the probe and decoder. Only the broker uses HTTP.
async function fixture(t, mode, {duration='1',soundName='private.m4a',videoName='private.mp4',
  audioFormat='mov,mp4,m4a,3gp,3g2,mj2',audioCodec='aac',videoFormat='mov,mp4,m4a,3gp,3g2,mj2',
  videoBrand='isom',videoCodec='h264',videoBytes=clip} = {}) {
  const home = await mkdtemp(join(tmpdir(),'prism-av-'))
  const ctrl = new AbortController()
  t.after(async () => { ctrl.abort(); await rm(home,{recursive:true,force:true}) })
  async function put(name, bytes) {
    const hash = createHash('sha256').update(bytes).digest('hex')
    const dir = join(home,'attachments','v1','file-objects',hash.slice(0,2))
    await mkdir(dir,{recursive:true})
    await writeFile(join(dir,hash),bytes)
    return {name,bytes:bytes.length,attachmentId:'sha256:'+hash}
  }
  const sound = await put(soundName, recording)
  const video = await put(videoName, videoBytes)
  async function exec(probe, path, args) {
    const cover = 'sha256:' + basename(path) === sound.attachmentId
    if (probe) {
      assert.match(args[1],/stream=[^:]*codec_name/)
      return JSON.stringify({
        format:{duration:cover ? duration : '1',format_name:cover ? audioFormat : videoFormat,tags:{major_brand:cover ? 'M4A ' : videoBrand}},
        streams:[{codec_type:'audio',codec_name:cover ? audioCodec : 'opus'},
          {codec_type:'video',codec_name:cover ? 'mjpeg' : videoCodec,disposition:{attached_pic:Number(cover)}}],
      })
    }
    if (args.includes('mjpeg')) return Buffer.from('local preview')
    assert.ok(cover)
    assert.deepEqual(args,['-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav'])
    return Buffer.from('RIFF0000WAVEdata0000sound')
  }

  const requests = []
  const session = uploadSession({async fetch(url, options) {
    requests.push(new Request(url,options))
    if (url !== gateway + '/v1/files') return Response.json({})
    assert.equal(options.headers['x-prism-video-model'],gemini)
    const grant = {id:'files/clip',fileData}
    return Response.json({...grant,bytes:videoBytes.length,expires_at:Math.floor(Date.now()/1000)+3600})
  }})
  const send = createSiteTransport({account,transport:session.fetch})
  const choose = async () => mode
  const media = createMediaRelay(home,'',()=>{},ctrl.signal,
    choose,geminiUploads(account,send,choose),choose,exec)
  const broker = await createBroker(account.origin,account,send,{media})
  t.after(() => broker.close())
  async function post(route) {
    const {protocol, publicId:id} = route
    const ticket = await media.open({model:id,protocol,refs:[sound,video],audio:canReadAudio(route),video:canReadVideo(route)})
    try {
      const text = ticket.markers.join(' then ')
      const path = {responses:'/v1/responses',chat:'/v1/chat/completions',gemini:'/v1beta/models/'+id+':streamGenerateContent?alt=sse'}[protocol]
      const user = {role:'user',content:text}
      const body = {chat:{model:id,messages:[user]},responses:{model:id,input:[user]},
        gemini:{contents:[{role:'user',parts:[{text}]}]}}[protocol]
      const response = await fetch(broker.origin+path,{method:'POST',redirect:'error',body:JSON.stringify(body),
        headers:{authorization:'Bearer '+broker.access,'x-myarthub-epoch':broker.epoch,'content-type':'application/json'}})
      const result = await response.json()
      if (!response.ok) throw new Error(result.error.message)
      for (const request of requests) {
        assert.equal(request.method,'POST')
        assert.equal(request.redirect,'error')
      }
    } finally { media.close(ticket.token) }
  }
  return {post,requests}
}

for (const [id,mode] of [[astra,'client'],[gemini,'server'],[gemini,'inline']]) {
  test(id+' mixes audio and MP4 via '+mode+' without emitting cover art or preview frames',async t=>{
    const {post,requests} = await fixture(t,mode)
    await post(model(id,['gemini','openai-response']))
    const native = id === gemini
    const hosted = mode === 'server'
    const grant = 'files/clip'
    assert.equal(requests.length,hosted ? 2 : 1)
    if (hosted) {
      const upload = requests[0]
      assert.equal(upload.url,gateway+'/v1/files')
      assert.equal(upload.headers.get('x-prism-video-model'),id)
      const form = await upload.formData()
      assert.equal(form.getAll('file').length,1)
      const file = form.get('file')
      assert.equal(file.name,'video.mp4')
      assert.equal(file.type,'video/mp4')
      assert.deepEqual(Buffer.from(await file.arrayBuffer()),clip)
      form.delete('file')
      assert.deepEqual(Object.fromEntries(form),{})
    }
    const inference = requests.at(-1)
    assert.equal(inference.headers.get('x-prism-video-file'),hosted ? grant : null)
    if (native) {
      assert.equal(inference.url,gateway+'/v1beta/models/'+id+':streamGenerateContent?alt=sse')
      assert.deepEqual(await inference.json(),{contents:[{role:'user',parts:[
        {inlineData:{mimeType:'audio/wav',data:wav}},{text:' then '},
        hosted ? {fileData} : {inlineData:{mimeType:'video/mp4',data:clip.toString('base64')}},
      ]}]})
    } else {
      assert.equal(inference.url,gateway+'/v1/responses')
      const body=await inference.json()
      const video_id=body.input[0].content.at(-1).video_id
      assert.match(video_id,/^video_[0-9a-f]{36}$/)
      assert.deepEqual(body,{model:id,input:[{role:'user',content:[
        {type:'input_audio',audio_url:'data:audio/mp4;base64,'+recording.toString('base64')},
        {type:'input_text',text:' then '},{type:'input_video_reference',execution:'client',video_id},
      ]}],tools:[{type:'video_read',execution:'client'}],parallel_tool_calls:false,store:false,include:['reasoning.encrypted_content']})
    }
  })
}

for (const [id,chat] of [['mimo-v2.6-pro',true],['[官逆]gemini-3.1-pro-video@gemini-count',false]]) {
  test(id+' sends normalized audio and a string video URL in one JSON request',async t=>{
    const {post,requests} = await fixture(t,'inline')
    await post(model(id,chat ? ['openai'] : ['gemini','openai-response']))
    assert.equal(requests.length,1)
    assert.equal(requests[0].url,gateway+(chat ? '/v1/chat/completions' : '/v1/responses'))
    assert.equal(requests[0].headers.has('x-prism-video-file'),false)
    assert.deepEqual(await requests[0].json(),{model:id,[chat ? 'messages' : 'input']:[{role:'user',content:[
      {type:'input_audio',input_audio:{format:'wav',data:wav}},{type:chat ? 'text' : 'input_text',text:' then '},
      {type:chat ? 'video_url' : 'input_video',video_url:'data:video/mp4;base64,'+clip.toString('base64')},
    ]}]})
  })
}

test('one denied track or overlong Astra recording blocks the whole turn before upload',async t=>{
  const {post,requests} = await fixture(t,'server',{duration:'1200.01'})
  await assert.rejects(post(model('gpt-audio-mini',['openai'])),/视频输入/)
  await assert.rejects(post(model('qwen3-vl-plus@ali',['openai'])),/音频输入/)
  await assert.rejects(post(model(astra,['openai-response'],{input_modalities:['text','audio']})),/视频输入/)
  await assert.rejects(post(model(astra,['openai-response'])),/20 分钟/)
  assert.equal(requests.length,0)
})

test('renamed MP3 and MP4 retain their probed types and original bytes',async t=>{
  const {post,requests} = await fixture(t,'inline',{soundName:'voice.ogg',audioFormat:'mp3',audioCodec:'mp3',videoName:'clip.mov'})
  await post(model('mimo-v2.6-pro',['openai']))
  assert.deepEqual((await requests[0].json()).messages[0].content,[
    {type:'input_audio',input_audio:{format:'mp3',data:recording.toString('base64')}},
    {type:'text',text:' then '},{type:'video_url',video_url:'data:video/mp4;base64,'+clip.toString('base64')},
  ])
  const other = await fixture(t,'client',{soundName:'voice.ogg',audioFormat:'mp3',audioCodec:'mp3'})
  await other.post(model(astra,['openai-response']))
  const first = (await other.requests.at(-1).json()).input[0].content[0]
  assert.equal(first.audio_url,'data:audio/mpeg;base64,'+recording.toString('base64'))
})

test('Gemini corrects MP4 named WebM in uploads, file references and inline data',async t=>{
  const {post,requests} = await fixture(t,'server',{videoName:'clip.webm'})
  await post(model(gemini,['gemini']))
  const file = (await requests[0].formData()).get('file')
  assert.equal(file.type,'video/mp4')
  assert.equal(file.name,'video.mp4')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),clip)
  assert.deepEqual((await requests[1].json()).contents[0].parts.at(-1),{fileData})
  const inline = await fixture(t,'inline',{videoName:'clip.webm'})
  await inline.post(model(gemini,['gemini']))
  assert.deepEqual((await inline.requests[0].json()).contents[0].parts.at(-1),
    {inlineData:{mimeType:'video/mp4',data:clip.toString('base64')}})
})

test('MP2 in the MP3 demuxer is normalized and QuickTime keeps its own MIME',async t=>{
  const {post,requests} = await fixture(t,'inline',{soundName:'sound.mp3',audioFormat:'mp3',audioCodec:'mp2',videoBrand:'qt  '})
  await post(model('mimo-v2.6-pro',['openai']))
  const parts = (await requests[0].json()).messages[0].content
  assert.deepEqual(parts[0].input_audio,{format:'wav',data:wav})
  assert.equal(parts[2].video_url,'data:video/mov;base64,'+clip.toString('base64'))
})

test('WebM requires a WebM document type and compatible tracks even with a matching suffix',async t=>{
  const webm = {videoName:'test.webm',videoFormat:'matroska,webm',videoCodec:'vp9',
    videoBytes:Buffer.from('1a45dfa3874282847765626d','hex')}
  const ok = await fixture(t,'inline',webm)
  await ok.post(model(gemini,['gemini']))
  assert.equal((await ok.requests[0].json()).contents[0].parts.at(-1).inlineData.mimeType,'video/webm')
  for (const options of [
    {...webm,videoBytes:Buffer.from('1a45dfa38b4282886d6174726f736b61','hex')},
    {...webm,videoBytes:Buffer.from('1a45dfa389ec874282847765626d','hex')},
    {...webm,videoBytes:webm.videoBytes.subarray(0,10)},
    {...webm,videoCodec:'h264'}, {videoBrand:'3gp4'}, {videoBrand:'unkn'}, {videoFormat:'ogg'},
  ]) {
    const {post,requests} = await fixture(t,'server',options)
    await assert.rejects(post(model(gemini,['gemini'])),/格式|容器/)
    await assert.rejects(post(model('mimo-v2.6-pro',['openai'])),/格式|容器/)
    assert.equal(requests.length,0)
  }
})
