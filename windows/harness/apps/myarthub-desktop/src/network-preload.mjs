import { contextBridge, ipcRenderer } from 'electron'

// The renderer chooses the proxy. The main process alone chooses the destinations.
function probeDraft(input) {
  const mode=input?.mode
  if(mode!=='manual') return {mode}
  const value={mode}
  for(const field of ['host','port','protocol','username','password','keepPassword','bypass']) {
    if(input[field]!==undefined) value[field]=input[field]
  }
  return value
}

const expected=process.argv.find(value=>value.startsWith('--myarthub-network-document='))?.slice('--myarthub-network-document='.length)
if(process.isMainFrame&&expected&&location.href===expected) contextBridge.exposeInMainWorld('myarthubNetwork',Object.freeze({
  read:()=>ipcRenderer.invoke('myarthub:network',{action:'read'}),
  save:value=>ipcRenderer.invoke('myarthub:network',{action:'save',value}),
  detect:input=>ipcRenderer.invoke('myarthub:network',{action:'detect',value:probeDraft(input)}),
}))
