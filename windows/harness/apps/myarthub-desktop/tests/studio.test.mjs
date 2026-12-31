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
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLzAAAAAElFTkSuQmCC','base64')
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
  const outputs=[png,Buffer.from('ffd8ff0000','hex'),Buffer.concat([png,Buffer.from('3')]),Buffer.concat([png,Buffer.from('4')])]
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
  assert.deepEqual(record.options,options);assert.equal(record.assets.length,4)
  for(let index=0;index<4;index++) {
    const target={id:record.id,index}
    assert.deepEqual((await after({operation:'preview',...target})).data,outputs[index])
    await after({operation:'save',...target});assert.deepEqual(await readFile(join(dir,'export.png')),outputs[index])
  }
  for(const index of [-1,4,0.1,'../1'])await assert.rejects(after({operation:'preview',id:record.id,index}),/序号/)
  assert.equal(calls.length,1)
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
