/** Sandboxed, local-only approval UI. Never expose IPC or a confirmation method on window. */
import { ipcRenderer } from 'electron'
import { brandTokens } from './theme.mjs'
const expected = process.argv.find(v=>v.startsWith('--pd-confirm='))?.slice('--pd-confirm='.length)
if (process.isMainFrame && location.href === expected) {
  window.addEventListener('DOMContentLoaded',()=>{
    const byId = id => document.getElementById(id)
    const send = action => ipcRenderer.send('pd-studio:review',action)
    document.addEventListener('keydown',event=>{ if (event.key==='Escape') send('cancel') })
    byId('cancel').onclick = byId('close').onclick = ()=>send('cancel')
    ipcRenderer.once('pd-studio:summary',(_event,{kind,model,prompt,parameters,scheme})=>{
      document.documentElement.style.colorScheme = scheme
      for (const [name,colors] of Object.entries(brandTokens)) document.documentElement.style.setProperty(name,colors[scheme])
      byId('heading').textContent = kind==='video'?'确认生成视频':'确认生成图像'
      byId('model').textContent = model
      byId('parameters').textContent = parameters
      byId('prompt').textContent = prompt
      byId('approve').disabled = false
      byId('approve').onclick = event=>{ if(event.isTrusted)send('approve') }
      byId('cancel').focus()
    })
    send('ready')
  },{once:true})
}
