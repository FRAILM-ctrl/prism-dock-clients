import { contextBridge, ipcRenderer } from 'electron'
const expected=process.argv.find(value=>value.startsWith('--myarthub-network-document='))?.slice('--myarthub-network-document='.length)
if(process.isMainFrame&&expected&&location.href===expected) contextBridge.exposeInMainWorld('myarthubNetwork',Object.freeze({
  read:()=>ipcRenderer.invoke('myarthub:network',{action:'read'}),
  save:value=>ipcRenderer.invoke('myarthub:network',{action:'save',value}),
  detect:()=>ipcRenderer.invoke('myarthub:network',{action:'detect'}),
}))
