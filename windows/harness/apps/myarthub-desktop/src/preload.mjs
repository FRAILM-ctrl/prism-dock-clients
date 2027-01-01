/** Keep every official native bridge and add product operations only to the trusted workspace. */
import '../../desktop/src/preload-app.ts'
import { contextBridge } from 'electron'
import { createWorkspaceApi } from './preload-api.mjs'
import { mediaKind } from './media-files.mjs'

if (location.protocol === 'dsh-app:' && location.hostname === 'app' && process.isMainFrame) {
  // Keep the original in the local draft even if the model changes before Send.
  // A local path mention cannot be promoted back to an attachment.
  globalThis.distributionUploadFile = file => file.size > 0 && !!mediaKind(file.name,file.type)
  contextBridge.exposeInMainWorld('myarthub', Object.freeze({ ...createWorkspaceApi() }))
}
