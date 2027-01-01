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
    ipcRenderer.once('pd-studio:summary',(_event,{kind,model,prompt,parameters,scheme,reviewUltra,locale,reference})=>{
      document.documentElement.style.colorScheme = scheme
      for (const [name,colors] of Object.entries(brandTokens)) document.documentElement.style.setProperty(name,colors[scheme])
      if (reviewUltra) {
        const en=locale==='en'
        document.documentElement.lang=en?'en':'zh-CN'
        document.body.classList.add('ultra')
        byId('close').setAttribute('aria-label',en?'Close':'关闭')
        byId('heading').textContent=en?'Use Ultra with full access?':'要在完全权限下使用 Ultra 吗？'
        document.querySelector('section').hidden=true
        document.querySelector('p').textContent=en
          ? 'With full access, Ultra and its agents may run commands, access the internet and edit files outside your workspace without further approval. Cancel to choose stricter permissions.'
          : '完全权限下，Ultra 与子智能体可以运行命令、访问网络、修改工作区以外的文件，可能无需再次征求同意。如需限制访问，请取消并切换权限。'
        byId('cancel').textContent=en?'Cancel':'取消'
        byId('approve').textContent=en?'Continue with full access':'继续使用完全权限'
      } else {
        byId('heading').textContent = kind==='video'?'确认生成视频':'确认生成图像'
        if (reference) {
          byId('reference').src = reference
          byId('reference').hidden = false
          byId('heading').textContent = '确认上传参考图并生成'
        }
        byId('model').textContent = model
        byId('parameters').textContent = parameters
        byId('prompt').textContent = prompt
      }
      byId('approve').disabled = false
      byId('approve').onclick = event=>{ if(event.isTrusted)send('approve') }
      byId('cancel').focus()
    })
    send('ready')
  },{once:true})
}
