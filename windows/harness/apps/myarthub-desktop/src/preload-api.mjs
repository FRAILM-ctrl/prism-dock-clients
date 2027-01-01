/** Named product operations share state delivery without exposing raw Electron IPC. */
import { ipcRenderer } from 'electron'

const call = (action, value) => ipcRenderer.invoke('myarthub:action', { action, value })
const updateChannel = 'prism:software-update'
const updateAction = action => () => ipcRenderer.invoke(updateChannel, action)

/** @returns {{state: Function, onState: Function}} Credential-free account projections and an owned subscription. */
export function createStateApi() {
  return {
    state: () => call('state'),
    onState: listener => {
      const handle = (_event, value) => listener(value)
      ipcRenderer.on('myarthub:state', handle)
      return () => ipcRenderer.off('myarthub:state', handle)
    },
  }
}

/** @returns {Readonly<object>} Operations available only to the trusted workspace's top frame. */
export function createWorkspaceApi() {
  return Object.freeze({
    ...createStateApi(),
    desktopPet: (command,value) => call('desktop-pet',{command,value}),
    setDialogScheme: scheme => call('dialog-scheme',scheme),
    refreshPoints: () => call('points-refresh'),
    setInstallationStatistics: enabled => call('installation-statistics', enabled),
    readUsage: filter => call('usage-read', filter),
    softwareUpdate: Object.freeze({
      read: updateAction('read'),
      check: updateAction('check'),
      review: updateAction('review'),
      later: updateAction('later'),
      cancel: updateAction('cancel'),
      reveal: updateAction('reveal'),
      subscribe(listener) {
        const handle = (_event, value) => listener(value)
        ipcRenderer.on(updateChannel, handle)
        return () => { ipcRenderer.off(updateChannel, handle) }
      },
    }),
    studio: input => call('studio', input?.operation === 'generate'
      ? { ...input, scheme: document.documentElement.style.colorScheme } : input),
    logout: () => call('logout'),
    modelConfig: (operation, value, version) => call('model-config', { operation, value, version }),
    updateModels: () => call('update-models'),
    openNetworkSettings: () => ipcRenderer.invoke('myarthub:network',{action:'open'}),
    restoreOfficial: () => call('restore-official'),
    openBrowserPage: (path, assetId, sessionId) => call('open-browser-page', { path, assetId, sessionId }),
    conversationDetails: sessionId => call('billing-details', sessionId),
    conversationTotal: sessionId => call('billing-total', sessionId),
    imageTask: (sessionId, taskId, options) => call('image-task', { sessionId, taskId, ...(options?.localOnly === true ? { localOnly: true } : {}) }),
    imageOperation: (sessionId, operationId, options) => call('image-operation', { sessionId, operationId, ...(options?.localOnly === true ? { localOnly: true } : {}) }),
    saveImage: (sessionId, assetId) => call('save-image', { sessionId, assetId }),
    setLocale: locale => call('set-locale', locale),
  })
}

/** @returns {Readonly<object>} The login document receives no workspace or image capabilities. */
export function createLoginApi() {
  return Object.freeze({
    ...createStateApi(),
    login: (origin, key) => call('login', { origin, key }),
    cancel: () => call('cancel-login'),
    openNetworkSettings: () => ipcRenderer.invoke('myarthub:network',{action:'open'}),
  })
}
