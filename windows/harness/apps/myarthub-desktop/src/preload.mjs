/** Keep every official native bridge and add product operations only to the trusted workspace. */
import '../../desktop/src/preload-app.ts'
import { contextBridge } from 'electron'
import { createWorkspaceApi } from './preload-api.mjs'

if (location.protocol === 'dsh-app:' && location.hostname === 'app' && process.isMainFrame) {
  const enabled = new Set()
  globalThis.distributionUploadFile = file => {
    if (!file.name || !file.size) return false
    const type = /\.(mp4|mov|mkv)$/i.test(file.name) || (/\.webm$/i.test(file.name) && !file.type?.startsWith('audio/')) ? 'video'
      : /\.(mp3|m4a|wav|flac|ogg|webm)$/i.test(file.name) ? 'audio' : undefined
    if (!type) return false
    if (!enabled.has(type)) window.dispatchEvent(new CustomEvent('mah-file-reference'))
    return enabled.has(type)
  }
  contextBridge.exposeInMainWorld('myarthub', Object.freeze({ ...createWorkspaceApi(),
    setMediaInput(audio,video){enabled.clear();if(audio===true)enabled.add('audio');if(video===true)enabled.add('video')}
  }))
}
