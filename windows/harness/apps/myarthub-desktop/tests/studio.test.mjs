import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { downloadAsset } from '../src/client-gateway.mjs'
import { createStudio, studioCatalog } from '../src/studio.mjs'
import { studioOptions, validCustomSize } from '../src/studio-options.mjs'

const directory = () => mkdtemp(join(tmpdir(),'pd-studio-test-'))
const models = {data:[{id:'still@sale',supported_endpoint_types:['image-generation']},{id:'clip',supported_endpoint_types:['openai-video']},{id:'chat',supported_endpoint_types:['openai']}]}
const generate={operation:'generate',kind:'image',model:'still@sale',prompt:'Local fixture'}
// Complete 1×1 rasters, including both lossy and lossless WebP.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWN43KQJAAPaAY+sr/SAAAAAAElFTkSuQmCC', 'base64')
const jpeg = Buffer.from('/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALgA5ID/2Q==', 'base64')
const webp = Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAAAQAgCdASoBAAEAAUAmJaACdLoB+AH4AAPIAP7n5L/69EHiDfoXf/UFgrMv3YAA', 'base64')
const lossless = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAEAfQ3aqWuWaBiOh/AAA=', 'base64')
async function setup(deps={}) {
  const dir=await directory()
  const args={directory:dir,signal:new AbortController().signal,origin:'https://fixture.invalid',confirm:async()=>true,saveAs:async()=>join(dir,'export.png'),...deps}
  const service=createStudio(args)
  service.seed(models)
  return {...service,dir,args}
}
test('catalog, selection, cancel, submission lock and local save',async()=>{
  const calls=[]
  let yes=false
  const {action,dir}=await setup({confirm:async()=>yes,request:async(path,options)=>{
    calls.push([path,JSON.parse(options.body)])
    return Response.json({data:[{b64_json:png.toString('base64')}]})
  }})
  const catalog=await action({operation:'models'})
  assert.deepEqual(catalog.image.map(row=>row.id),['still@sale'])
  assert.deepEqual(catalog.video.map(row=>row.id),['clip'])
  assert.deepEqual(catalog.video[0].fields.seconds.options,['4','8','12'])
  assert.equal((await action(generate)).status,'cancelled')
  await assert.rejects(action({...generate,model:'chat'}))
  yes=true
  const first=action(generate)
  await assert.rejects(action(generate),/提交/)
  const {id}=await first
  assert.deepEqual(calls,[['/v1/images/generations',{model:'still@sale',prompt:'Local fixture',n:1,size:'1024x1024'}]])
  assert.deepEqual((await action({operation:'preview',id})).data,png)
  await action({operation:'save',id})
  assert.deepEqual(await readFile(join(dir,'export.png')),png)
  const second=await setup();assert.deepEqual(await second.action({operation:'library'}),[])
})
test('a pending video survives restart and only GETs the previous task',async()=>{
  const calls=[]
  const {action,args}=await setup({request:async(path,opt)=>{
    calls.push([opt?.method??'GET',path]);return opt?.method==='POST'?Response.json({id:'fixture-123',status:'queued'}):Response.json({status:'completed',video_url:'https://media.invalid/output.mp4'})
  },download:async(url,opt)=>{assert.equal(opt.headers,undefined);return new Response(Buffer.from('000000186674797069736f6d','hex'))}})
  await action({...generate,kind:'video',model:'clip'})
  const after=createStudio(args).action
  const [row]=await after({operation:'library'})
  assert.equal(row.status,'pending')
  assert.equal((await after({operation:'check',id:row.id})).status,'done')
  await assert.rejects(after({operation:'check',id:row.id}))
  assert.deepEqual(calls,[['POST','/v1/videos'],['GET','/v1/videos/fixture-123']])
})
test('untrusted provider URL only requests an owned video through the gateway',async()=>{
  const calls=[]
  const {action}=await setup({request:async(path,opt)=>{
    calls.push([opt?.method ?? 'GET',path])
    return opt?.method==='POST'
      ? Response.json({id:'provider:123',status:'completed',video_url:'https://untrusted.invalid/output.mp4'})
      : new Response(Buffer.from('000000186674797069736f6d','hex'))
  },download:(url,opt)=>downloadAsset('https://shenqivip.com',()=>assert.fail('external download'),url,opt)})
  assert.equal((await action({...generate,kind:'video',model:'clip'})).status,'done')
  assert.deepEqual(calls,[['POST','/v1/videos'],['GET','/v1/videos/provider%3A123/content']])
})
test('uncertain result never causes a duplicate POST when revisiting the library',async()=>{
  let calls=0
  const {action,args}=await setup({request:async()=>{calls++;throw new Error('timeout')}})
  await assert.rejects(action(generate),/未确认/)
  assert.equal((await createStudio(args).action({operation:'library'}))[0].status,'unknown')
  assert.equal(calls,1)
})

const gpt='gpt-image-2.5-sunburst@image'
const fast='Seedance2.0-fast-孤勇者@video'
const snow='Seedance-2.5-满参720-雪花@video'
const full='Seedance2.5-满血满参-三挡按条@video'
const row=(id,type='openai')=>({id,supported_endpoint_types:[type]})
const media={data:[row(gpt,'image-generation'),row(fast),row(snow),row(full)]}

test('media catalog keeps permitted Chinese IDs, not arbitrary chat routes or spoofed suffixes',()=>{
  const catalog=studioCatalog({data:[...media.data,row(fast),row(fast.split('@')[0]),row('chat@video'),
    row('Seedance2.0-fast-孤勇者@unrelated'),row('陌生-模型@video','openai-video'),row('x@中文','openai-video'),
    row('x@video@other','openai-video'),row('x\ny','openai-video'),row('x?url=bad','openai-video')]})
  assert.deepEqual(catalog.video.map(x=>x.id),[fast,snow,full,fast.split('@')[0],'陌生-模型@video'])
  const [a,b,c]=catalog.video.map(x=>x.fields)
  assert.deepEqual(studioOptions(a),{duration:15,resolution:'720p',ratio:'16:9'})
  assert.deepEqual(studioOptions(b),{duration:30,resolution:'720p',ratio:'16:9'})
  assert.deepEqual(c.resolution.options,['480p','720p','1080p'])
  assert.deepEqual(c.duration.options,Array.from({length:27},(_,i)=>i+4))
  assert.throws(()=>studioOptions(b,{duration:4}))
  assert.throws(()=>studioOptions(a,{resolution:'1080p'}))
  assert.throws(()=>studioOptions(c,{ratio:'auto'}))
})

test('explicit profiles narrow options, including duration steps, fixed fields and disabled image quality',()=>{
  const catalog=studioCatalog({data:[{...row(gpt,'image-generation'),image_profile:'standard'},
    {...row(full),video_profile:{duration:{min:4,max:10,step:2,default:6},resolution:{options:['720p','4k']},ratio:{options:['3:4']}}}]})
  const video=catalog.video[0].fields
  assert.deepEqual(video.duration.options,[4,6,8,10]);assert.deepEqual(video.resolution.options,['720p'])
  assert.deepEqual(studioOptions(video),{duration:6,resolution:'720p',ratio:'3:4'})
  assert.throws(()=>studioOptions(video,{duration:5}))
  assert.throws(()=>studioOptions(catalog.image[0].fields,{quality:'high'}))
  assert.throws(()=>studioOptions(catalog.image[0].fields,{size:'2048x2048'}))
})

test('invalid sizes, payload injection and unsupported options are rejected before approval',async()=>{
  let approvals=0
  const {action,seed}=await setup({confirm:async()=>{approvals++;return false},request:assert.fail})
  seed(media)
  for(const size of ['1280x720','1920x1088','3840x2160','2160x3840','1024x640'])assert.equal(validCustomSize(size),true,size)
  for(const size of ['1920x1080','3840x3840','3840x1024','4096x1280','512x512','1280x720x1',{},null])assert.equal(validCustomSize(size),false)
  for(const options of [{size:'3840x3840'},{quality:'ultra'},{n:0},{n:1.5},{n:5},{n:'2'},{duration:12},{model:'other'},{prompt:'replacement'},{headers:{}},null,[]]) {
    await assert.rejects(action({...generate,model:gpt,options}),/参数/)
  }
  assert.equal(approvals,0)
  assert.deepEqual(await action({...generate,model:gpt,confirmed:true}),{status:'cancelled'})
  assert.equal(approvals,1)
})

test('one confirmed POST stores all image bytes and the exact approved parameters after restart',async()=>{
  const calls=[],approved=[]
  let revisions = 0
  const outputs = [png, jpeg, webp, lossless]
  const {args,action,seed,dir}=await setup({onChange:()=>revisions++,confirm:async draft=>{approved.push(draft);return true},request:async(path,opt)=>{
    calls.push([path,JSON.parse(opt.body)])
    return Response.json({data:outputs.map(data=>({b64_json:data.toString('base64')}))})
  }})
  seed(media)
  const options={size:'2560x1440',n:4,quality:'high'}
  const result=await action({...generate,model:gpt,options,scheme:'dark'})
  assert.deepEqual(approved,[{kind:'image',model:gpt,prompt:generate.prompt,options}])
  assert.deepEqual(calls,[['/v1/images/generations',{model:gpt,prompt:generate.prompt,...options}]])
  assert.equal(result.status,'done')
  assert.equal(revisions,2) // Only the initial and final receipts reload the library.
  const after=createStudio(args).action
  const [record]=await after({operation:'library'})
  assert.deepEqual(record.options,options)
  assert.deepEqual(record.assets, ['image/png', 'image/jpeg', 'image/webp', 'image/webp'])
  for(let index=0;index<4;index++) {
    const target={id:record.id,index}
    assert.deepEqual((await after({operation:'preview',...target})).data,outputs[index])
    await after({operation:'save',...target});assert.deepEqual(await readFile(join(dir,'export.png')),outputs[index])
  }
  for(const index of [-1,4,0.1,'../1'])await assert.rejects(after({operation:'preview',id:record.id,index}),/序号/)
  assert.equal(calls.length,1)
})

test('bad image parts do not count as saved or discard valid originals on either side', async () => {
  const usage = []
  const damaged = Buffer.from(png)
  damaged[damaged.indexOf('IDAT') + 4] ^= 0xff
  const parts = [webp, Buffer.from('ffd8ff0000', 'hex'), damaged, jpeg]
  let posts = 0
  const { action, args } = await setup({
    request: async () => {
      posts++
      return Response.json({ data: parts.map(data => ({ b64_json: data.toString('base64') })), usage: { total_tokens: 15 } })
    },
    recordUsage: row => usage.push(row),
  })
  const { id, status } = await action({ ...generate, options: { n: 4 } })
  assert.equal(status, 'partial')
  const restored = createStudio(args).action
  const [row] = await restored({ operation: 'library' })
  assert.equal(row.status, 'partial')
  assert.deepEqual(row.assets, ['image/webp', 'image/jpeg'])
  for (const [index, data] of [webp, jpeg].entries()) {
    assert.deepEqual((await restored({ operation: 'preview', id, index })).data, data)
  }
  assert.equal(posts, 1)
  assert.deepEqual(usage.map(row => [row.id, row.status, row.total]), [[id, 'incomplete', 15]])
})

test('a truncated native image never becomes a successful receipt or a retry', async () => {
  for (const [mime, bytes] of [['image/png', png], ['image/jpeg', jpeg], ['image/webp', webp]]) {
    const usage = []
    let posts = 0
    const { action, args } = await setup({
      request: async () => {
        posts++
        return new Response(bytes.subarray(0, -1), { headers: { 'content-type': mime } })
      },
      recordUsage: row => usage.push(row.status),
    })
    await assert.rejects(action(generate), /未确认/, mime)
    const restored = createStudio(args).action
    const [row] = await restored({ operation: 'library' })
    assert.equal(row.status, 'unknown', mime)
    await assert.rejects(restored({ operation: 'preview', id: row.id }), /尚不可用/)
    assert.deepEqual(usage, ['incomplete'])
    assert.equal(posts, 1)
  }
})

test('previous single-image receipts remain readable without a parameter summary or assets list',async()=>{
  const {args,action,dir}=await setup({request:async()=>new Response(png,{headers:{'content-type':'image/png'}})})
  const {id,model,prompt,time,kind,mime,status}=await action(generate)
  const path=join(dir,'studio-v1',id+'.json')
  const archived=createStudio({...args,request:assert.fail}).action
  for(const extras of [{},{assets:[],options:{ratio:{}}}]) {
    await writeFile(path,JSON.stringify({id,model,prompt,time,kind,mime,status,...extras}))
    const [row]=await archived({operation:'library'})
    assert.equal(row.options,undefined);assert.deepEqual(row.assets,['image/png'])
    assert.deepEqual((await archived({operation:'preview',id})).data,png)
  }
})

test('damaged or missing outputs do not hide the good ones or trigger another charge',async()=>{
  let posts=0
  const {action,seed,args}=await setup({request:async(_path,opt)=>{
    posts++;assert.equal('quality' in JSON.parse(opt.body),false)
    return Response.json({data:[{b64_json:'bad'},{b64_json:png.toString('base64')}]})
  }})
  seed(media)
  const item=await action({...generate,model:gpt,options:{n:3,quality:''}})
  assert.equal(item.status,'partial')
  const restored=createStudio(args).action
  assert.deepEqual((await restored({operation:'preview',id:item.id})).data,png)
  assert.equal((await restored({operation:'library'}))[0].status,'partial')
  assert.equal(posts,1)
})

test('video confirmation, receipt and request preserve allowed duration, tier, aspect and full route',async()=>{
  let approved
  const options={duration:9,resolution:'1080p',ratio:'9:16'}
  const {action,seed}=await setup({confirm:async draft=>{approved=draft;return true},request:async(path,opt)=>{
    assert.equal(path,'/v1/videos');assert.equal(opt.method,'POST')
    assert.deepEqual(JSON.parse(opt.body),{model:full,prompt:generate.prompt,...options})
    return Response.json({task_id:'video123',status:'queued'})
  }})
  seed(media)
  const item=await action({...generate,kind:'video',model:full,options})
  assert.equal(item.status,'pending');assert.deepEqual(item.options,options)
  assert.deepEqual(approved,{kind:'video',model:full,prompt:generate.prompt,options})
})

test('a catalog update during approval invalidates the draft without a request',async()=>{
  const {action,seed}=await setup({confirm:async()=>{seed(models);return true},request:assert.fail})
  seed(media)
  await assert.rejects(action({...generate,model:gpt}),/模型/)
  assert.deepEqual(await action({operation:'library'}),[])
})

const clip = { ...generate, kind: 'video', model: 'clip' }
const mp4 = Buffer.from('000000186674797069736f6d', 'hex')

for (const [label, reply] of [
  ['a failed status lookup', { success: false, error: { message: 'temporarily unavailable' } }],
  ['a failure for a different task', { data: { task_id: 'different', status: 'failed' } }],
  ['a nested status for a different task', { data: { id: 'different', status: 'cancelled' } }],
  ['an output for a different task', { task_id: 'different', status: 'completed', b64_json: mp4.toString('base64'), usage: { total_tokens: 500 } }],
]) {
  test(label + ' leaves the original video available for a later check', async () => {
    const calls = [], usage = []
    const { action, args } = await setup({
      recordUsage: row => usage.push(row),
      request: async (path, options) => {
        calls.push([options?.method ?? 'GET', path])
        if (options?.method === 'POST') return Response.json({ task_id: 'original', status: 'queued' })
        if (calls.length === 2) return Response.json(reply)
        return Response.json({ task_id: 'original', status: 'completed', b64_json: mp4.toString('base64') })
      },
    })
    const { id } = await action(clip)
    const check = { operation: 'check', id }
    await assert.rejects(action(check), /保留任务/)
    const restored = createStudio(args).action
    const [receipt] = await restored({ operation: 'library' })
    assert.partialDeepStrictEqual(receipt, { id, task: 'original', status: 'pending' })
    assert.equal(usage[1].total ?? null, null)
    assert.equal((await restored(check)).status, 'done')
    assert.deepEqual((await restored({ operation: 'preview', id })).data, mp4)
    assert.deepEqual(calls, [['POST', '/v1/videos'], ['GET', '/v1/videos/original'], ['GET', '/v1/videos/original']])
    assert.deepEqual(usage.map(row => [row.id, row.update, row.status]), [
      [id, false, 'pending'], [id, true, 'pending'], [id, true, 'ok'],
    ])
  })
}

test('a processing video with a content link waits for completion before downloading', async () => {
  const calls = []
  const { action, args } = await setup({ request: async (path, options) => {
    calls.push([options?.method ?? 'GET', path])
    if (path === '/v1/videos') return Response.json({ id: 'clip-1', status: 'processing', url: '/v1/videos/clip-1/content' })
    if (path === '/v1/videos/clip-1') return Response.json({ id: 'clip-1', status: 'completed' })
    return new Response(mp4)
  } })
  const item = await action(clip)
  assert.equal(item.status, 'pending')
  assert.deepEqual(calls, [['POST', '/v1/videos']])
  const restored = createStudio(args).action
  assert.equal((await restored({ operation: 'check', id: item.id })).status, 'done')
  assert.deepEqual(calls.slice(1), [['GET', '/v1/videos/clip-1'], ['GET', '/v1/videos/clip-1/content']])
})

test('a second check is blocked during a poll and a confirmed failure stays terminal after restart', async () => {
  const started = Promise.withResolvers(), poll = Promise.withResolvers()
  const calls = []
  const { action, args } = await setup({ request: async (path, options) => {
    calls.push([options?.method ?? 'GET', path])
    if (options?.method === 'POST') return Response.json({ id: 'job:1', status: 'queued' })
    started.resolve()
    return poll.promise
  } })
  const { id } = await action(clip)
  const check = { operation: 'check', id }
  const first = action(check)
  await started.promise
  try {
    await assert.rejects(action(check), /正在处理/)
  } finally {
    poll.resolve(Response.json({ id: 'job:1', status: 'failed', error: { message: 'cancelled' } }))
  }
  assert.equal((await first).status, 'failed')
  const restored = createStudio(args).action
  assert.equal((await restored({ operation: 'library' }))[0].status, 'failed')
  await assert.rejects(restored(check), /尚不可用/)
  assert.deepEqual(calls, [['POST', '/v1/videos'], ['GET', '/v1/videos/job%3A1']])
})

test('switching routes rejects stale parameters before approval and saves only the new defaults', async () => {
  const approved = [], calls = []
  const { action, args, seed } = await setup({
    confirm: draft => { approved.push(draft); return true },
    request: async (path, options) => {
      calls.push([options.method, path, JSON.parse(options.body)])
      return Response.json({ task_id: 'selected', status: 'queued' })
    },
  })
  seed(media)
  const fastVideo = { ...clip, model: fast }
  await assert.rejects(action({ ...fastVideo, options: { duration: 30, resolution: '1080p' } }), /参数/)
  await assert.rejects(action({ ...fastVideo, options: { size: '1024x1024', n: 2 } }), /参数/)
  await assert.rejects(action({ ...generate, model: gpt, options: { duration: 9 } }), /参数/)
  assert.deepEqual(approved, [])
  const options = { duration: 15, resolution: '720p', ratio: '16:9' }
  await action(fastVideo)
  assert.deepEqual(approved, [{ kind: 'video', model: fast, prompt: clip.prompt, options }])
  const [receipt] = await createStudio(args).action({ operation: 'library' })
  assert.deepEqual(receipt.options, options)
  assert.deepEqual(calls, [['POST', '/v1/videos', { model: fast, prompt: clip.prompt, ...options }]])
})

test('interrupted receipts recover locally and only a known video task can be checked', async () => {
  const calls = []
  const { args, dir, action } = await setup({ request: async (path, options) => {
    calls.push([options?.method ?? 'GET', path])
    if (options?.method === 'POST') return Response.json({ id: 'recover', status: 'queued' })
    return Response.json({ status: 'processing' })
  } })
  const item = await action(clip)
  const receipt = join(dir, 'studio-v1', item.id + '.json')
  const check = { operation: 'check', id: item.id }
  for (const [fields, status] of [
    [{ task: undefined }, 'unknown'],
    [{ kind: 'image', model: generate.model, task: undefined, assets: ['image/png'] }, 'partial'],
    [{ task: 'recover' }, 'pending'],
  ]) {
    await writeFile(receipt, JSON.stringify({ ...item, status: 'sending', ...fields }))
    const restored = createStudio(args).action
    assert.equal((await restored({ operation: 'library' }))[0].status, status)
    assert.equal(calls.length, 1)
    if (status === 'pending') assert.equal((await restored(check)).status, status)
    else await assert.rejects(restored(check))
  }
  assert.deepEqual(calls, [['POST', '/v1/videos'], ['GET', '/v1/videos/recover']])
})

test('a video result can have its own asset ID under the original task', async () => {
  const { action } = await setup({ request: async (_path, options) => {
    if (options?.method === 'POST') return Response.json({ id: 'original', status: 'queued' })
    return Response.json({
      id: 'original', status: 'completed', data: [{ id: 'asset-1', b64_json: mp4.toString('base64') }],
    })
  } })
  const { id } = await action(clip)
  assert.equal((await action({ operation: 'check', id })).status, 'done')
  assert.deepEqual((await action({ operation: 'preview', id })).data, mp4)
})
