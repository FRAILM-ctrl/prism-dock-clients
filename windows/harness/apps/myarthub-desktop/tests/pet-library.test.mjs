import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { actionEntry, menuActions } from '../src/pet-actions.mjs'
import { mediaSource, actionKeys, petPage } from '../src/pet-preview.mjs'
import { petStore } from '../src/pet-store.mjs'
import { dockBounds, panelBounds } from '../src/pet-placement.mjs'
import { pathToFileURL } from 'node:url'

const image=Buffer.alloc(33)
Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(image)
image.writeUInt32BE(32,16)
image.writeUInt32BE(48,20)
const clip=Buffer.from('1a45dfa39f4282847765626d','hex')
const frames='dsh-dafeiyu-main/assets/pet/'
const root='dsh-pet-main/dsh-pet/assets/webm/'
const atlas='dsh-blue-fat-fish-pet-main/assets/pets/blue-fat-fish/'
const manifest=Buffer.from(JSON.stringify({format:'dsh-grid-v1',image:'atlas.png',
  id:'blue-fat-fish',columns:1,cellWidth:32,cellHeight:24,
  actions:{idle:{frames:1,durationMs:45},waving:{frames:1,durationMs:45}}}))

async function fixtures(t){
  const dir=await mkdtemp(join(tmpdir(),'pd-pack-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const make=async(name,map)=>{
    const path=join(dir,name+'.zip')
    await writeFile(path,zipSync({...map,'plugin/index.js':Buffer.from('never-rebundle')}))
    return path
  }
  const list=[
    await make('frames',{[frames+'idle_0/1.png']:image,[frames+'sit_0/1.png']:image,
      [frames+'sit_wave_0/1.png']:image,[frames+'wave_0/1.png']:image,
      [frames+'music_0/2.png']:image,[frames+'music_0/1.png']:image}),
    await make('clips',{[root+'待机呼吸休闲.webm']:clip,[root+'点击回应-元气挥手.webm']:clip,
      [root+'轻快摇摆舞.webm']:clip,[root+'吹气球.webm']:clip}),
    await make('grid',{[atlas+'atlas.png']:image,[atlas+'pet.json']:manifest}),
  ]
  return {dir,make,list,store:petStore(dir),file:join(dir,'desktop-pet-v1.grid')}
}

test('one vocabulary: dedicated sit variants, Chinese WebM names and standard grid rows',()=>{
  assert.deepEqual(actionEntry(frames+'sit_happy_0/12.png'),{key:'sit:jumping',index:11,kind:'frames',ms:125})
  assert.equal(actionEntry(frames+'happy_0/1.png').ms,83)
  assert.equal(actionEntry(root+'工作状态-忙碌点按.webm').key,'running')
  for (const name of ['assets/pet/idle_0/0.png','assets/pet/other_0/1.png','assets/preview/dance.gif',
    'assets/pet/idle_0/code.js','assets/webm/../other.webm','assets/webm/invoke().webm']) {
    assert.equal(actionEntry(name),undefined)
  }
})

test('three ZIPs merge in either order, with one picker entry per action and no code or duplicate media',async t=>{
  const {list,store,file,dir}=await fixtures(t)
  const merged=await store.prepare([...list,list[0]])
  assert.equal(merged.appearance,'blue-fat-fish')
  assert.equal(merged.rows.waving.ms,45)
  assert.ok(!merged.actions.has('waving'))
  assert.ok(!merged.actions.has('idle'))
  assert.equal(merged.actions.get('dance').kind,'video')
  assert.equal(merged.actions.get('music').kind,'frames')
  assert.equal(merged.actions.get('sit:waving').kind,'frames')
  const titles=menuActions(actionKeys(merged),false).map(item=>item.label)
  assert.deepEqual(titles.sort(),['跳舞','唱歌','待机','挥手','吹气球'].sort())
  await store.install(merged)
  await merged.dispose()
  const bytes=await readFile(file)
  assert.ok(!bytes.includes('never-rebundle'))
  assert.equal(bytes.lastIndexOf(clip),bytes.indexOf(clip),'identical WebM blocks occupy one slot')
  const restored=await store.read()
  assert.deepEqual(actionKeys(restored),actionKeys(merged))
  assert.deepEqual(await restored.actions.get('music').read(),[image,image])
  const reversed=await store.prepare([...list].reverse())
  assert.deepEqual(actionKeys(reversed).sort(),actionKeys(restored).sort())
  await reversed.dispose()
  const repeated=await store.prepare(list,true)
  await store.install(repeated)
  assert.equal((await readFile(file)).length,bytes.length)
  assert.ok(!(await readdir(dir)).some(name=>name.endsWith('.tmp')))
})

test('append fills missing actions; cancel and invalid assets keep the previous library',async t=>{
  const {list,store,make,file,dir}=await fixtures(t)
  await store.install(await store.prepare(list[0]))
  const base=await readFile(file)
  const more=await store.prepare(list[1],true)
  assert.equal(more.actions.get('waving').kind,'video')
  assert.ok(more.actions.has('music'))
  await more.dispose()
  const invalid=[
    {[frames+'idle_0/2.png']:image},
    {[frames+'idle_0/1.png']:Buffer.alloc(33)},
    {[frames+'idle_0/129.png']:image},
    {[root+'待机呼吸休闲.webm']:Buffer.from('not-video')},
    {[root+'禁止.webm']:clip},
    {'assets/preview/dance.gif':image},
  ]
  for (const [i,data] of invalid.entries()) await assert.rejects(store.prepare(await make('broken'+i,data)))
  assert.ok(!(await readdir(dir)).some(name=>name.endsWith('.tmp')))
  assert.deepEqual(await readFile(file),base)
  assert.deepEqual(await (await store.read()).actions.get('idle').read(),[image])
})

test('media requests are scoped to one live companion frame and version; corrupted blocks never reach the player',async t=>{
  const {list,store,file}=await fixtures(t)
  await store.install(await store.prepare(list[1]))
  const data=await store.read()
  let handle
  const mainFrame={}
  const bind=mediaSource({mainFrame,isDestroyed:()=>false,getURL:()=>pathToFileURL(petPage()).href,
    ipc:{handle(name,fn){assert.equal(name,'pet:media');handle=fn}}})
  const message=bind(data)
  assert.doesNotMatch(JSON.stringify(message),/\.webm|\.zip|\.grid/)
  const event={senderFrame:mainFrame}
  const call=(frame=event,key='dance')=>handle(frame,message.version,key)
  assert.deepEqual(await call(),[clip])
  assert.equal(await call({senderFrame:{}}),null)
  assert.equal(await call(event,'../../../.env'),null)
  const bytes=await readFile(file)
  bytes[bytes.indexOf(clip)+4]^=1
  await writeFile(file,bytes)
  assert.equal(await call(),null)
  bind(data)
  assert.equal(await call(),null)
})

test('attached panel and seated companion stay on screen at all four edges and on scaled displays',()=>{
  for (const area of [{x:-1600,y:-300,width:1600,height:1024},{x:0,y:0,width:430,height:640}]) {
    for (const offsetX of [0,area.width-168]) for (const offsetY of [0,area.height-168]) {
      const pet={x:area.x+offsetX,y:area.y+offsetY,width:168,height:168}
      const {bounds,panel,canvas}=panelBounds(area,pet)
      assert.equal(bounds.x+canvas.x,pet.x)
      assert.equal(bounds.y+canvas.y,pet.y)
      assert.ok(bounds.x>=area.x && bounds.y>=area.y)
      assert.ok(bounds.x+bounds.width<=area.x+area.width && bounds.y+bounds.height<=area.y+area.height)
      assert.ok(panel.x>=0 && panel.y>=0 && panel.x+panel.width<=bounds.width && panel.y+panel.height<=bounds.height)
    }
  }
  const host={x:-2400,y:55,width:1440,height:960}
  const anchor={x:128,y:520,width:740,height:100,viewWidth:960,viewHeight:640}
  const dock=dockBounds(host,anchor,'small')
  assert.equal(dock.y+dock.height,835)
  assert.equal(dock.x+dock.width,host.x+(128+740)*1.5-32)
  for (const change of [{width:Infinity},{x:-1},{y:0},{viewHeight:8},{height:NaN}]) {
    assert.equal(dockBounds(host,{...anchor,...change},'small'),undefined)
  }
})
