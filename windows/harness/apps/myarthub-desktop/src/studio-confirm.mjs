/** Independent, main-owned fee confirmation. Workspace IPC cannot approve its own request. */
import { app, BrowserWindow, nativeTheme } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describeOptions } from './studio-options.mjs'
import { brandTokens } from './theme.mjs'

/** @param {BrowserWindow} parent Current account's workspace.
 * @param {object} draft Validated model, prompt and request options.
 * @param {AbortSignal} signal Current account lifetime.
 * @param {string} workspaceScheme Resolved workspace palette, independent of the OS preference.
 * @returns {Promise<boolean>} True only on explicit approval in this particular dialog.
 */
export async function confirmStudio(parent, draft, signal, workspaceScheme) {
  if (!parent || parent.isDestroyed() || signal.aborted) return false
  const files = join(app.getAppPath(),'lib')
  const path = join(files,'studio-confirm.html')
  const expected = pathToFileURL(path).href
  const scheme = ['dark','light'].includes(workspaceScheme) ? workspaceScheme : nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  const popup = new BrowserWindow({ parent, modal:true, show:false, frame:false, resizable:false, skipTaskbar:true,
    width:456, height:362, title:'Prism Dock', backgroundColor:brandTokens['--dsw-alias-bg-base'][scheme],
    webPreferences:{ preload:join(files,'studio-confirm-preload.cjs'), sandbox:true, contextIsolation:true,
      nodeIntegration:false, devTools:false, additionalArguments:['--pd-confirm='+expected] } })
  const contents = popup.webContents, owner = parent.webContents
  contents.setWindowOpenHandler(()=>({action:'deny'}))
  contents.on('will-navigate', event=>event.preventDefault())
  const {kind,model,prompt,options} = draft
  const pending = Promise.withResolvers()
  let settled = false, ready = false
  const finish = approved => {
    if (settled) return
    settled = true
    clearTimeout(timeout)
    signal.removeEventListener('abort',cancel)
    parent.off('closed',cancel)
    owner.off('render-process-gone',cancel)
    owner.off('did-start-navigation',cancel)
    if (!popup.isDestroyed()) popup.destroy()
    pending.resolve(approved)
  }
  const cancel = () => finish(false)
  const timeout = setTimeout(cancel,15000)
  signal.addEventListener('abort',cancel,{once:true})
  parent.once('closed',cancel)
  owner.once('render-process-gone',cancel)
  owner.once('did-start-navigation',cancel)
  popup.once('closed',cancel)
  contents.once('render-process-gone',cancel)
  contents.once('preload-error',cancel)
  contents.ipc.on('pd-studio:review',(event,action)=>{
    if (settled || event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame
      || event.senderFrame.url !== expected || signal.aborted || parent.isDestroyed()) return cancel()
    if (action === 'ready' && !ready) {
      clearTimeout(timeout)
      ready = true
      contents.send('pd-studio:summary', { kind, model, prompt, parameters:describeOptions(options) || '按模型设置', scheme })
      popup.show()
    } else finish(ready && action === 'approve' && popup.isVisible())
  })
  void popup.loadFile(path).catch(cancel)
  return pending.promise
}
