import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const page=new URL('../src/network.html',import.meta.url)
const html=await readFile(page,'utf8')
const main=await readFile(new URL('../src/main.mjs',import.meta.url),'utf8')
const bridge=await build({
  entryPoints:[fileURLToPath(new URL('../src/network-preload.mjs',import.meta.url))],
  write:false,platform:'node',format:'cjs',bundle:true,external:['electron'],
})
const state={mode:'auto',activeSource:'system',hasPassword:false,pendingRestart:false}
const site='https://shenqivip.com/client-gateway/windows/health'
const result={url:site,source:'direct',proxy:'DIRECT',elapsedMs:8,ok:false,status:200,message:'收到了网页，Windows 专属网关应直接返回 HTTP 204'}

// Execute the real IPC registration without starting the desktop or its other services.
async function settingsWindow(t,network){
  const webContents={mainFrame:{url:page.href}}
  const event={sender:webContents,senderFrame:webContents.mainFrame}
  const channels=new Map()
  const ipcMain={handle:(channel,handler)=>channels.set(channel,handler)}
  const networkWindow={webContents,isDestroyed:()=>false}
  const ownsFrame=main.slice(main.indexOf('function ownsFrame('),main.indexOf('async function openNetworkSettings('))
  const ipc=main.slice(main.indexOf("ipcMain.handle('myarthub:network'"),main.indexOf('async function prepareIdentity('))
  runInNewContext(ownsFrame+ipc,{ipcMain,network,networkWindow,networkDocument:page.href,URL})
  const invoke=(channel,input)=>channels.get(channel)(event,structuredClone(input))
  const dom=new JSDOM(html,{
    url:page.href,runScripts:'dangerously',
    beforeParse(window){
      const contextBridge={exposeInMainWorld:(key,value)=>{window[key]=value}}
      runInNewContext(bridge.outputFiles[0].text,{
        require:()=>({contextBridge,ipcRenderer:{invoke}}),
        location:window.location,process:{isMainFrame:true,argv:['--myarthub-network-document='+page.href]},
      })
    },
  })
  t.after(()=>dom.window.close())
  const field=id=>dom.window.document.getElementById(id)
  function edit(id,value){
    field(id).value=value
    field(id).dispatchEvent(new dom.window.Event('input',{bubbles:true}))
    field(id).dispatchEvent(new dom.window.Event('change',{bubbles:true}))
  }
  await setImmediate()
  return {field,edit,handle:channels.get('myarthub:network'),event,api:dom.window.myarthubNetwork}
}

test('the settings page passes only its selected draft through the sandboxed preload and owning main frame',async t=>{
  const calls=[],pending=Promise.withResolvers()
  const {field,edit,handle,event,api}=await settingsWindow(t,{
    state:()=>pending.promise,
    detect:value=>{calls.push(value);return [result]},
  })
  assert.equal(field('detect').disabled,true)
  assert.equal(field('mode').disabled,true)
  pending.resolve(state)
  await setImmediate()
  assert.deepEqual(calls,[])
  await assert.rejects(handle({...event,senderFrame:{url:page.href}},{action:'detect',value:{mode:'direct'}}),/来源/u)
  edit('mode','manual')
  edit('password','never-send')
  edit('mode','direct')
  assert.equal(field('manual').disabled,true)
  assert.match(field('source').textContent,/当前生效：自动.*系统代理/u)
  assert.match(field('mode-note').textContent,/本次检测：直连/u)
  field('detect').click()
  assert.match(field('result').textContent,/正在检测：直连/u)
  await setImmediate()
  assert.deepEqual(calls,[{mode:'direct'}])
  assert.match(field('result').textContent,/本次检测：直连.*网页.*204.*✕ .*HTTP 200/su)
  assert.doesNotMatch(field('result').textContent,/系统代理|never-send|✓/u)
  edit('mode','auto')
  assert.equal(field('result').textContent,'')
  field('detect').click()
  assert.deepEqual(calls.at(-1),{mode:'auto'})
  await setImmediate()
  await api.detect({mode:'direct',url:'https://outside.invalid',password:'ignore',headers:{Authorization:'ignore'}})
  assert.deepEqual(calls.at(-1),{mode:'direct'})
  await api.detect({mode:'manual',host:'proxy.invalid',port:8080,targets:['https://outside.invalid']})
  assert.deepEqual(calls.at(-1),{mode:'manual',host:'proxy.invalid',port:8080})
})

test('changed drafts and saves retire pending results, errors and button state, even when calls finish out of order',async t=>{
  const attempts=[],save=Promise.withResolvers()
  let saved
  const {field,edit}=await settingsWindow(t,{
    state:()=>state,
    detect:()=>{const attempt=Promise.withResolvers();attempts.push(attempt);return attempt.promise},
    save:value=>{saved=value;return save.promise},
  })
  field('detect').click()
  field('detect').click()
  assert.equal(attempts.length,1)
  edit('mode','direct')
  field('detect').click()
  attempts[0].reject(new Error('old-result'))
  await setImmediate()
  assert.equal(field('detect').disabled,true)
  assert.match(field('result').textContent,/正在检测：直连/u)
  attempts[1].resolve([result])
  await setImmediate()
  assert.match(field('result').textContent,/网页/u)
  field('detect').click()
  field('save').click()
  assert.deepEqual(saved,{mode:'direct',optimization:'off'})
  assert.equal(field('mode').disabled,true)
  assert.equal(field('result').textContent,'')
  save.resolve({...state,mode:'direct',pendingRestart:true})
  await setImmediate()
  attempts[2].resolve([result])
  await setImmediate()
  assert.equal(field('result').textContent,'')
  assert.match(field('source').textContent,/当前生效：自动.*系统代理.*已保存：直连.*重启/su)
  assert.match(field('notice').textContent,/完全退出并重启/u)
  assert.equal(field('detect').disabled,false)
})

test('the page reuses only the matching proxy account and clears typed credentials on an endpoint change',async t=>{
  const proxy={mode:'manual',protocol:'https',host:'proxy.invalid',port:8443,username:'operator',bypass:''}
  const calls=[]
  const {field,edit}=await settingsWindow(t,{
    state:()=>({...state,...proxy,hasPassword:true,activeSource:'manual'}),
    detect:value=>{calls.push(value);return [{...result,source:'manual'}]},
  })
  assert.equal(field('password').value,'')
  field('detect').click()
  await setImmediate()
  assert.deepEqual(calls[0],{...proxy,keepPassword:true})
  edit('bypass','example.invalid')
  assert.equal(field('result').textContent,'')
  edit('password','draft-only')
  field('detect').click()
  await setImmediate()
  assert.deepEqual(calls[1],{...proxy,bypass:'example.invalid',password:'draft-only'})
  edit('host','other.invalid')
  assert.equal(field('password').value,'')
  assert.equal(field('username').value,'')
  assert.match(field('password-note').textContent,/不会使用原密码/u)
  field('detect').click()
  await setImmediate()
  assert.deepEqual(calls[2],{...proxy,host:'other.invalid',username:'',bypass:'example.invalid',keepPassword:false})
})

test('IPC failures keep the editable draft and never print exception details or credentials',async t=>{
  const fail=async()=>{throw new Error('https://operator:private@proxy.invalid')}
  const {field,edit}=await settingsWindow(t,{state:()=>state,detect:fail,save:fail})
  edit('mode','manual')
  edit('host','proxy.invalid')
  edit('username','operator')
  edit('password','private')
  field('detect').click()
  await setImmediate()
  assert.match(field('result').textContent,/手动代理检测未完成/u)
  assert.doesNotMatch(field('result').textContent,/operator|private|proxy\.invalid/u)
  field('save').click()
  await setImmediate()
  assert.match(field('notice').textContent,/保存失败/u)
  assert.doesNotMatch(field('notice').textContent,/operator|private|proxy\.invalid/u)
  assert.equal(field('result').textContent,'')
  assert.equal(field('password').value,'private')
  assert.equal(field('manual').disabled,false)
  assert.equal(field('detect').disabled,false)
})
