import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { zipSync } from 'fflate'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { petBounds, readGrid, petStore } from '../src/pet-store.mjs'
import { createDesktopPet } from '../src/desktop-pet.mjs'

const grid={format:'dsh-grid-v1', image:'atlas.png', columns:2, cellWidth:20, cellHeight:22,
  actions:{idle:{frames:2,durationMs:45},running:{frames:1,durationMs:17,cellWidth:24,cellHeight:28}}}
function header(w,h) {
  const data=Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(data)
  data.writeUInt32BE(w,16);data.writeUInt32BE(h,20)
  return data
}

test('grid parser honors DSH row sizes, bounds decoder costs and allows no executable paths',()=>{
  const png=header(40,50)
  const {rows}=readGrid(JSON.stringify(grid),png)
  assert.deepEqual(rows.running,{w:24,h:28,frames:1,ms:20,y:22})
  for (const data of [{image:'../atlas.png'},{image:'https://example.invalid/pet'},
    {image:'pet.js'},{columns:-2},{columns:1},{actions:{}},{format:'unknown'},{cellWidth:21},{cellHeight:0}]) {
    assert.throws(()=>readGrid(JSON.stringify({...grid,...data}),png))
  }
  for (const bad of [Buffer.alloc(48),header(39,50),header(40,51),header(24000,4000)]) {
    assert.throws(()=>readGrid(JSON.stringify(grid),bad))
  }
})

test('pet location handles negative coordinates, tiny displays, taskbars and lost displays',()=>{
  const area={x:-1024,y:-50,width:1024,height:738}
  assert.deepEqual(petBounds(area,'medium',{x:-1800,y:2048}),{x:-1024,y:564,width:124,height:124})
  assert.deepEqual(petBounds(area,'large'),{x:-192,y:496,width:168,height:168})
  assert.deepEqual(petBounds({x:0,y:0,width:60,height:70},'small'),{x:0,y:0,width:60,height:60})
})

test('account storage is off by default and imports no plugin code, paths, metadata or preferences from a pack',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'pd-grid-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const store=petStore(folder)
  assert.equal((await store.load()).enabled,false)
  await store.save({enabled:true,installed:true,paused:true,size:'small',position:{x:25,y:19},other:'wrong'})
  assert.deepEqual(await store.load(),{enabled:true,paused:true,size:'small',position:{x:25,y:19},installed:true,appearance:'grid'})
  const manifest=join(folder,'pet.json')
  await writeFile(manifest,JSON.stringify({...grid,script:'not-a-plugin',enabled:false}))
  await writeFile(join(folder,'atlas.png'),header(40,50))
  await assert.rejects(store.prepare(join(folder,'package.json')))
  const pack=await store.prepare(manifest)
  await assert.rejects(store.read())
  await store.install(pack)
  assert.ok(!(await readFile(join(folder,'desktop-pet-v1.grid'))).includes('not-a-plugin'))
  assert.equal((await store.read()).rows.running.y,22)
  await writeFile(manifest,JSON.stringify({...grid,image:'../t.png'}))
  await assert.rejects(store.prepare(manifest))
  assert.equal((await store.read()).rows.idle.y,0)
})

function harness(initial) {
  const screen=new EventEmitter(), windows=[], sent=[], updates=[]
  const owner={isDestroyed:()=>false,getBounds:()=>({x:10,y:15})}
  screen.getDisplayMatching=screen.getDisplayNearestPoint=()=>({workArea:{x:0,y:0,width:1200,height:800}})
  class Window extends EventEmitter {
    constructor(options) {
      super()
      windows.push(this)
      this.options=options
      this.webContents=Object.assign(new EventEmitter(),{
        ipc:new EventEmitter(), mainFrame:{}, isDestroyed:()=>!!this.destroyed,
        send:(event,value)=>sent.push({event,value}),setWindowOpenHandler:handler=>{this.popup=handler},
      })
    }
    showInactive(){ this.inactive=true }
    isVisible(){ return !!this.inactive }
    getBounds(){return this.bounds}
    setFocusable(value){this.focusable=value}
    focus(){}
    isDestroyed(){ return this.destroyed }
    destroy(){ this.destroyed=true; this.emit('closed') }
    setBounds(bounds){ this.bounds=bounds }
    async loadFile(file){ this.file=file }
  }
  const store={load:async()=>({enabled:false,installed:true,appearance:'grid',size:'medium',...initial}),
    read:async()=>readGrid(JSON.stringify(grid),header(40,50)),save:async next=>updates.push(next)}
  const pet=createDesktopPet({electron:{BrowserWindow:Window,screen},store,notify:()=>{},locale:()=> 'zh'})
  const ready=async()=>{ pet.start(owner); await new Promise(resolve=>setImmediate(resolve)) }
  return {screen,windows,sent,owner,pet,ready,store,updates}
}

test('a menu opened after a display disappears never spans the gap to a stale off-screen pet',async()=>{
  const {pet,ready,windows,screen}=harness()
  await ready()
  await pet.action({command:'enabled',value:true})
  await ready()
  const win=windows[0]
  const event={senderFrame:win.webContents.mainFrame}
  for(const workArea of [{x:0,y:0,width:1200,height:800},{x:-1680,y:-400,width:1680,height:1080}]) {
    screen.getDisplayMatching=()=>({workArea})
    for(const [x,y] of [[-12500,-12500],[30000,30000],[workArea.x,workArea.y]]) {
      const stale={x,y,width:124,height:124}
      win.setBounds(stale)
      win.webContents.ipc.emit('pet:gesture',event,'menu')
      const box=win.getBounds()
      assert.ok(box.width<=124+8+312 && box.height<=124+8+348)
      assert.ok(box.x>=workArea.x && box.x+box.width<=workArea.x+workArea.width)
      assert.ok(box.y>=workArea.y && box.y+box.height<=workArea.y+workArea.height)
      win.webContents.ipc.emit('pet:select',event,'close')
      assert.deepEqual(win.getBounds(),petBounds(workArea,'medium',stale))
    }
  }
  await pet.stop()
})

test('one opt-in sandbox follows concurrent turns without leaking ids and stops with the workspace',async()=>{
  const {pet,ready,windows,sent,screen,updates}=harness()
  await ready()
  assert.equal(windows.length,0)
  await assert.rejects(pet.action({command:'enabled',value:'true'}))
  await assert.rejects(pet.action({command:'size',value:'toString'}))
  await pet.action({command:'enabled',value:true})
  await ready()
  assert.equal(windows.length,1)
  const win=windows[0]
  const prefs=win.options.webPreferences
  assert.ok(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration)
  assert.ok(win.inactive && win.options.skipTaskbar && !win.options.focusable)
  assert.deepEqual(win.popup(),{action:'deny'})
  assert.match(win.file,/pet\.html$/)
  pet.turn('private-1',true)
  pet.turn('private-2',true)
  pet.turn('private-2',false,'completed')
  assert.equal(sent.at(-1).value.running,true)
  pet.turn('private-1',false,'completed')
  assert.equal(sent.at(-1).value.reaction,'jumping')
  pet.turn('private-3',true);pet.turn('private-3',false,'error')
  assert.equal(sent.at(-1).value.reaction,'failed')
  assert.doesNotMatch(JSON.stringify(sent),/private-/)
  const event={senderFrame:win.webContents.mainFrame}
  const select=async (key,value)=>{
    win.webContents.ipc.emit('pet:gesture',event,'menu')
    assert.equal(win.focusable,true)
    win.webContents.ipc.emit('pet:select',event,key,value)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(win.focusable,false)
  }
  for (const command of ['size','mode','paused','import','append','reset']) {
    await assert.rejects(pet.action({command,value:command==='size'?'large':command==='mode'?'roam':true}))
  }
  win.webContents.ipc.emit('pet:select',event,'size','large')
  assert.equal(win.bounds.width,124,'no command without an open panel')
  await select('size','large')
  assert.equal(win.bounds.width,168)
  await select('paused',true)
  assert.equal(sent.at(-1).value.paused,true)
  assert.equal(screen.listenerCount('display-removed'),1)
  await pet.stop()
  assert.ok(win.destroyed)
  assert.equal(screen.listenerCount('display-removed'),0)
  assert.ok(updates.at(-1).enabled,'closing the workspace is not a settings change')
})

test('a slow preferences read cannot open an overlay after logout',async()=>{
  const {pet,ready,store,windows}=harness()
  const deferred=Promise.withResolvers()
  store.load=()=>deferred.promise
  await ready()
  const done=pet.stop()
  deferred.resolve({enabled:true,size:'medium'})
  await done
  assert.equal(windows.length,0)
})

test('turning the companion off immediately detaches the overlay and persists the preference',async()=>{
  const {pet,ready,windows,updates}=harness({enabled:true})
  await ready()
  const [win]=windows
  await pet.action({command:'enabled',value:false})
  assert.ok(win.destroyed)
  assert.equal(pet.snapshot().enabled,false)
  assert.equal(updates.at(-1).enabled,false)
  await pet.stop()
})

test('a full plugin ZIP selects its original blue-fat-fish grid by directory, never a script or a different character',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'pd-grid-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const store=petStore(folder), file=join(folder,'role.zip')
  const root='harness-companion-main/assets/pets/blue-fat-fish/'
  const manifest=Buffer.from(JSON.stringify({...grid,id:'blue-fat-fish',script:'not-a-plugin'}))
  const png=header(40,50)
  const pair=(dir,image=png)=>({[dir+'pet.json']:manifest,[dir+'atlas.png']:image})
  await writeFile(file,zipSync({...pair(root),...pair('other/',header(10,10)),'index.js':Buffer.from('unrelated')}))
  const found=await store.prepare(file)
  assert.equal(found.appearance,'blue-fat-fish')
  assert.deepEqual(found.png,png)
  await store.install(found)
  assert.equal((await store.read()).appearance,'blue-fat-fish')
  const stored=await readFile(join(folder,'desktop-pet-v1.grid'))
  for (const value of ['unrelated','not-a-plugin','index.js',root]) assert.equal(stored.includes(value),false)
  for(const invalid of [pair('../'),{...pair('a/'),...pair('b/')},{'pet.json':manifest,'other/atlas.png':png},
    {...pair(root),[root+'pet.json']:Buffer.alloc(16500)},pair(root,header(1,1))]){
    await writeFile(file,zipSync(invalid))
    await assert.rejects(store.prepare(file))
    assert.deepEqual((await store.read()).png,png)
  }
})
test('a chosen PNG is a static portrait, never an invented action pack',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'pd-grid-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const store=petStore(folder), file=join(folder,'avatar.png')
  await writeFile(file,header(1200,850))
  const pick=await store.prepare(file)
  assert.equal(pick.appearance,'png')
  assert.deepEqual(pick.rows.idle,{w:1200,h:850,frames:1,y:0,ms:1000})
  await store.install(pick)
  assert.deepEqual(await store.read(),pick)
  await writeFile(file,header(26000,1800))
  await assert.rejects(store.prepare(file))
})
test('a missing portrait is never replaced with a different default character', async()=>{
  const {pet,ready,windows}=harness({installed:false,enabled:false})
  await ready()
  await assert.rejects(pet.action({command:'enabled',value:true}))
  assert.equal(windows.length,0)
  assert.equal(pet.snapshot().enabled,false)
})
test('an unreadable saved grid without a bundled fallback stays hidden and reports repair, not import', async()=>{
  const {pet,ready,windows,store}=harness({enabled:true})
  store.read=async()=>{throw new Error('private name')}
  await ready()
  assert.equal(windows.length,0)
  assert.equal(pet.snapshot().enabled,false)
  assert.match(pet.snapshot().warning,/内置桌宠资源缺失或损坏.*修复应用后重试/)
  assert.doesNotMatch(pet.snapshot().warning,/private|导入|下载/)
})
test('a disappearing renderer cannot interrupt a chat turn',async()=>{
  const {pet,ready,windows}=harness({enabled:true})
  await ready()
  windows[0].webContents.send=()=>{throw new Error('closed')}
  assert.doesNotThrow(()=>pet.turn('private',true))
  assert.equal(pet.snapshot().enabled,false)
  await pet.stop()
})

test('wait state is anonymous and only used when every live turn needs input',async()=>{
  const {pet,ready,sent}=harness({enabled:true})
  await ready()
  pet.turn('first-private',true)
  pet.waiting('first-private',true)
  assert.equal(sent.at(-1).value.waiting,true)
  pet.turn('second-private',true)
  assert.equal(sent.at(-1).value.waiting,false)
  pet.turn('second-private',false,'completed')
  assert.equal(sent.at(-1).value.waiting,true)
  pet.waiting('first-private',false)
  assert.equal(sent.at(-1).value.waiting,false)
  pet.turn('first-private',false,'completed')
  const count=sent.length
  pet.waiting('first-private',true)
  assert.equal(sent.length,count)
  assert.doesNotMatch(JSON.stringify(sent),/-private/)
  await pet.stop()
})
