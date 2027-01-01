/** Main-owned reviews. Workspace IPC cannot approve a fee or a permission combination. */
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
  const {kind,model,prompt,options} = draft
  const parameters = describeOptions(options) || '按模型设置'
  const details = {kind,model,prompt,parameters}
  if (draft.reference) {
    const {thumb, width, height} = draft.reference
    details.reference = thumb
    details.parameters = '参考图 ' + width + ' × ' + height + ' · ' + parameters
  }
  return showReview(parent,details,signal,workspaceScheme)
}

/** Approval only permits using Ultra with existing full access. It never changes the permission preset. */
export function confirmUltra(parent,signal,scheme,locale) {
  return showReview(parent,{reviewUltra:true,locale},signal,scheme)
}

async function showReview(parent,summary,signal,workspaceScheme) {
  if (!parent || parent.isDestroyed() || signal.aborted) return false
  const files = join(app.getAppPath(),'lib')
  const path = join(files,'studio-confirm.html')
  const expected = pathToFileURL(path).href
  const scheme = ['dark','light'].includes(workspaceScheme) ? workspaceScheme : nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  const popup = new BrowserWindow({ parent, modal:true, show:false, frame:false, resizable:false, skipTaskbar:true,
    width:summary.reviewUltra ? 508 : 456, height:summary.reviewUltra ? 226 : 362 + (summary.reference ? 88 : 0), title:'Prism Dock', backgroundColor:brandTokens['--dsw-alias-bg-base'][scheme],
    webPreferences:{ preload:join(files,'studio-confirm-preload.cjs'), sandbox:true, contextIsolation:true,
      nodeIntegration:false, devTools:false, additionalArguments:['--pd-confirm='+expected] } })
  const contents = popup.webContents, owner = parent.webContents
  contents.setWindowOpenHandler(()=>({action:'deny'}))
  contents.on('will-navigate', event=>event.preventDefault())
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
      contents.send('pd-studio:summary', { ...summary, scheme })
      popup.show()
    } else finish(ready && action === 'approve' && popup.isVisible())
  })
  void popup.loadFile(path).catch(cancel)
  return pending.promise
}
