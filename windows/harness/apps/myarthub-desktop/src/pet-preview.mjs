import { join } from 'node:path'
import { menuActions } from './pet-actions.mjs'
import { pathToFileURL } from 'node:url'

// Resolve desktop assets only when a pet is in use. Headless services can
// load in a CJS test runner without importing Electron's application directory.
export const petPage=()=>join(import.meta.dirname,'pet.html')
const expected=()=>pathToFileURL(petPage()).href

export function petSandbox() {
  return {preload:join(import.meta.dirname,'pet-preload.cjs'), sandbox:true, contextIsolation:true,
    nodeIntegration:false, devTools:false, partition:'prism-dock-pet'}
}

export function restrictPet(contents) {
  contents.setWindowOpenHandler(()=>({action:'deny'}))
  contents.on('will-navigate',event=>event.preventDefault())
  contents.on('will-attach-webview',event=>event.preventDefault())
}

export function actionKeys(pack) {
  return [...Object.keys(pack.rows ?? {}),...(pack.actions?.keys() ?? [])]
}

// Keep the ZIP/index/file paths in main. A sandbox may ask only for an
// exported pose from its own current library; it cannot supply media paths.
export function mediaSource(view) {
  let actions, frame, revision=0
  const pending=new Map()
  if (view.ipc.handle) view.ipc.handle('pet:media',async(event,version,key)=>{
    const current=()=>version===revision && !view.isDestroyed() && frame && frame===view.mainFrame &&
      event.senderFrame===frame && view.getURL()===expected()
    if (typeof key!=='string' || !current()) return null
    const source=actions?.get(key)
    if (!source) return null
    try {
      // Never cache completed bytes: the next play must validate the source again.
      let read=pending.get(key)
      if (!read) {
        read=Promise.resolve(source.read()).finally(()=>{ if (pending.get(key)===read) pending.delete(key) })
        pending.set(key,read)
      }
      const data=await read
      return current() ? data : null
    } catch { return null }
  })
  return pack=>{
    const {png,rows,appearance}=pack
    pending.clear()
    frame=view.mainFrame
    actions=pack.actions
    const clips=Object.fromEntries(Array.from(actions ?? [],([key,{kind,ms}])=>[key,{kind,ms}]))
    return {png,rows,appearance,clips,version:++revision}
  }
}

export function petName(appearance,en) {
  return appearance==='blue-fat-fish' ? (en?'Blue Fat Fish':'蓝色大肥鱼') :
    appearance==='png' ? (en?'Portrait':'静态形象') : (en?'DSH companion':'DSH 桌宠')
}

function labels(pack,en,dark) {
  const {appearance}=pack
  const name=petName(appearance,en)
  const choices=menuActions(actionKeys(pack),en)
  const count=appearance==='png'?'':en ? choices.length+' actions · ' : choices.length+' 个动作 · '
  return {name,en,dark,choices,hint:count+(en?'Local only. No scripts.':'仅本机使用，不运行脚本。'),
    cancel:en?'Cancel':'取消',accept:en?'Use and show':'使用并显示'}
}

/** Decode in a sandbox and show the chosen file before replacing a character. */
export async function previewPet({electron,owner,pack,signal,locale,scheme}) {
  if (signal.aborted || owner.isDestroyed()) return false
  const dark=scheme==='dark' || (scheme!=='light' && electron.nativeTheme.shouldUseDarkColors)
  const words=labels(pack,locale==='en',dark)
  const win=new electron.BrowserWindow({title:words.name,parent:owner,modal:true,show:false,
    width:384,height:404,useContentSize:true,resizable:false,minimizable:false,maximizable:false,
    alwaysOnTop:false,skipTaskbar:true,autoHideMenuBar:true,backgroundColor:dark?'#22211f':'#fcf9f0',
    webPreferences:petSandbox()})
  const view=win.webContents
  restrictPet(view)
  const media=mediaSource(view)
  const result=Promise.withResolvers()
  let ready=false
  const cancel=()=>result.resolve(false)
  const fail=()=>result.reject(new Error('Companion preview unavailable'))
  const timeout=setTimeout(fail,30000)
  const owns=()=>!win.isDestroyed() && !view.isDestroyed() && !signal.aborted && !owner.isDestroyed()
  win.once('closed',cancel)
  view.once('render-process-gone',fail)
  owner.once('closed',cancel)
  signal.addEventListener('abort',cancel,{once:true})
  view.ipc.on('pet:gesture',(event,kind)=>{
    if (!owns() || event.senderFrame!==view.mainFrame || view.getURL()!==expected()) return
    if (kind==='error') fail()
    else if (kind==='cancel') cancel()
    else if (kind==='ready' && !ready) {
      ready=true
      clearTimeout(timeout)
      win.show()
    } else if (ready && kind==='accept') result.resolve(true)
  })
  try {
    void win.loadFile(petPage()).then(()=>{
      if (!owns() || view.getURL()!==expected()) return cancel()
      view.send('pet:grid',media(pack),words)
    }).catch(fail)
    return await result.promise
  } finally {
    clearTimeout(timeout)
    owner.off('closed',cancel)
    signal.removeEventListener('abort',cancel)
    if (!win.isDestroyed()) win.destroy()
  }
}
