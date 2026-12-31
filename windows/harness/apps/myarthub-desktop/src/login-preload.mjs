/** The dedicated login window has no workspace or image-operation bridge. */
import { contextBridge } from 'electron'
import { createLoginApi } from './preload-api.mjs'

const declared = process.argv.find(argument => argument.startsWith('--myarthub-login-document='))?.slice('--myarthub-login-document='.length)
const documentUrl = new URL(location.href)
documentUrl.hash = ''
if (process.isMainFrame && documentUrl.protocol === 'file:' && documentUrl.href === declared) {
  contextBridge.exposeInMainWorld('myarthub', createLoginApi())
}
