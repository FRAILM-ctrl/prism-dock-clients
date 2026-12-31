/** Prism Dock identity and product services run inside the upstream desktop carrier. */
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, shell, session } from 'electron'
import { attachSoftwareUpdate, updateEnabled } from './software-update.mjs'
import { manifestUrl } from './update-release.mjs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ProductNetwork } from './network.mjs'
import { productIdentity, productLocale } from './product-identity.mjs'
import { sites } from './prism-site.mjs'
import { gatewayFetch } from './client-gateway.mjs'
import { fetchLoginCatalog } from './prism-catalog.mjs'
import { runDesktop } from '../../desktop/src/main.ts'
import { welcomeWindowOptions } from '../../desktop/src/welcome-window.ts'
import { resolveDesktopLocale } from '../../desktop/src/locale.ts'
import { AccountVault } from './vault.mjs'
import { createLoginReturn } from './login-return.mjs'
import { signIn } from './sign-in.mjs'
import { createMyArtHubServices } from './services.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const files = fileURLToPath(new URL('.', import.meta.url))
const loginDocument = pathToFileURL(join(files, 'index.html')).href
const networkDocument = pathToFileURL(join(files, 'network.html')).href
let loginWindow, workspaceWindow, networkWindow, network, services, signingIn, loginNotice = ''

app.setName(productIdentity.name)
const resources = app.isPackaged ? process.resourcesPath : join(files, '..', 'resources')
const trayIconPath = join(resources, app.isPackaged ? 'tray.ico' : 'icon.ico')
if (process.platform === 'win32') {
  app.setAppUserModelId(app.isPackaged ? productIdentity.appId : productIdentity.appId + '.preview')
  // Set every window's icon, including the login window that precedes the main shell.
  app.on('browser-window-created', (_event, owner) => {
    owner.setIcon(trayIconPath)
    if (app.isPackaged) owner.setAppDetails({ appId: productIdentity.appId, appIconPath: trayIconPath,
      relaunchCommand: `"${process.execPath}"`, relaunchDisplayName: productIdentity.name })
  })
}
// Respect Electron's explicit profile switch for an isolated launch. An implicit
// launch must always use the product profile, never the upstream or legacy one.
const explicitProfile = app.commandLine.hasSwitch('user-data-dir')
if (!explicitProfile) {
  const roaming = process.platform === 'win32' && process.env.APPDATA
  app.setPath('userData', join(roaming || app.getPath('appData'), productIdentity.directory))
}
app.setAppLogsPath()

function ownsFrame(event, window, document) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents
    || !event.senderFrame || event.senderFrame !== window.webContents.mainFrame) return false
  const url = new URL(event.senderFrame.url)
  return document === 'workspace'
    ? url.protocol === 'dsh-app:' && url.hostname === 'app'
    : url.href === (document==='network'?networkDocument:loginDocument)
}

async function openNetworkSettings() {
  if(networkWindow&&!networkWindow.isDestroyed()) {networkWindow.show();networkWindow.focus();return}
  const owner=new BrowserWindow({width:620,height:836,minWidth:420,minHeight:580,title:'Prism Dock · 网络设置',show:false,
    autoHideMenuBar:true,webPreferences:{preload:join(files,'network-preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,additionalArguments:[`--myarthub-network-document=${networkDocument}`]}})
  networkWindow=owner
  owner.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  owner.webContents.on('will-navigate',event=>event.preventDefault())
  owner.once('closed',()=>{if(networkWindow===owner)networkWindow=undefined})
  await owner.loadFile(join(files,'network.html'));owner.show()
}

ipcMain.handle('myarthub:network',async(event,input)=>{
  if(!input||typeof input!=='object'||!network) throw new Error('网络设置尚未就绪')
  if(input.action==='open'&&(ownsFrame(event,loginWindow,'login')||ownsFrame(event,workspaceWindow,'workspace'))) return openNetworkSettings()
  if(!ownsFrame(event,networkWindow,'network')) throw new Error('网络设置来源不受支持')
  if(input.action==='read') return network.state()
  if(input.action==='save') return network.save(input.value)
  if(input.action==='detect') return network.detect(input.value)
  throw new Error('网络操作不受支持')
})

async function prepareIdentity() {
  network=await new ProductNetwork({directory:app.getPath('userData'),protection:safeStorage,sessions:session,environment:process.env,application:app}).initialize()
  if(network.configurationError) loginNotice=network.configurationError
  const fetch=network.fetch
  const vault = new AccountVault(join(app.getPath('userData'), 'account.enc'), safeStorage)
  let account, catalog, studioPayload
  try { account = await vault.load() } catch { loginNotice = '无法读取本机授权，请重新登录' }
  if (account?.userId && !account.devicePrivate) {
    account = null
    loginNotice = '客户端授权已升级，请用浏览器重新登录。可在网站撤销旧版桌面密钥。'
  }
  if (!account) {
    account = await new Promise((resolve, reject) => {
      const options = welcomeWindowOptions(process.platform, resolveDesktopLocale(app.getLocale()))
      loginWindow = new BrowserWindow({ ...options, title: 'Prism Dock', backgroundColor: '#f7f3e8',
        webPreferences: { ...options.webPreferences, preload: join(files, 'login-preload.cjs'),
          additionalArguments: [`--myarthub-login-document=${loginDocument}`] } })
      const owner = loginWindow
      let loginPending
      const assertLoginOwner = () => {
        if (loginWindow !== owner || owner.isDestroyed()) throw new Error('登录窗口已关闭，本次登录已取消')
      }
      owner.webContents.setWindowOpenHandler(({ url }) => {
        if (sites.some(site => url === site + '/' || url === site + '/keys' || url === site + '/register')) {
          void shell.openExternal(url).catch(() => {
            loginNotice = '无法打开默认浏览器，请检查系统设置。'
            if (!owner.isDestroyed()) owner.webContents.send('myarthub:state', { account: null, notice: loginNotice })
          })
        }
        return { action: 'deny' }
      })
      owner.webContents.on('will-navigate', event => event.preventDefault())
      owner.once('closed', () => { loginPending?.abort(new Error('登录窗口已关闭，本次登录已取消')); if (loginWindow === owner) { loginWindow = undefined; signingIn = undefined; app.quit() } })
      signingIn = async input => {
        assertLoginOwner()
        if (input.action === 'state') return { account: null, notice: loginNotice, sites }
        if (input.action === 'cancel-login') { loginPending?.abort(new Error('已取消登录')); return }
        if (input.action !== 'login') throw new Error('登录页操作不受支持')
        if (loginPending) throw new Error('正在登录，请稍候')
        loginPending = new AbortController()
        const { signal } = loginPending
        const browser = createLoginReturn(() => loginWindow === owner ? owner : undefined)
        try {
          const next = await signIn(input.value?.origin, input.value?.key, { fetch, openExternal: url => shell.openExternal(url), signal, browser })
          catalog = await fetchLoginCatalog(next, gatewayFetch(next, fetch), signal, async () => {
            assertLoginOwner()
            const prompt = async (message, detail, buttons) => {
              const result = await dialog.showMessageBox(owner, { title: 'Prism Dock', type: 'info', message, detail,
                buttons, defaultId: 0, cancelId: buttons.length - 1, signal })
              signal.throwIfAborted()
              assertLoginOwner()
              if (result.response === buttons.length - 1) browser.finish('cancelled')
              return result.response
            }
            if (next.devicePrivate) {
              return await prompt('已授权，但站点返回的模型目录为空', '请确认账号有可用的模型权限。客户端专用授权不需要复制或修改密钥。', ['重新读取', '取消登录']) === 0
            }
            const choice = await prompt('已授权，但站点返回的模型目录为空',
              '请检查网站 API 密钥的模型权限和分组。',
              ['打开密钥管理', '重新读取', '取消登录'])
            if (choice !== 0) return choice === 1
            await shell.openExternal(next.origin + '/keys')
            signal.throwIfAborted()
            return await prompt('保存分组后，重新读取模型', '继续使用本次授权，不会再创建密钥。', ['重新读取', '取消登录']) === 0
          }, payload => { studioPayload = payload })
          signal.throwIfAborted()
          assertLoginOwner()
          await vault.save(next)
          if (signal.aborted) { await vault.clear(); throw new Error('已取消登录') }
          assertLoginOwner()
          signingIn = undefined
          browser.finish('success')
          resolve(next)
          return { account: next.account }
        } catch (error) {
          browser.finish(signal.aborted ? 'cancelled' : 'failed')
          throw error
        } finally { loginPending = undefined }
      }
      void owner.loadFile(join(files, 'index.html')).then(() => owner.show()).catch(reject)
    })
  }
  services = await createMyArtHubServices({ account, vault, origin: account.origin, root, network, catalog, studioPayload })
  process.env.DSH_HOME = services.context.home
}

ipcMain.handle('myarthub:action', async (event, input) => {
  if (!input || typeof input !== 'object') throw new Error('操作参数无效')
  if (ownsFrame(event, loginWindow, 'login') && signingIn) return signingIn(input)
  if (!ownsFrame(event, workspaceWindow, 'workspace') || !services) throw new Error('操作来源不受支持')
  return services.action(input)
})

let softwareUpdate
runDesktop({
  branding: { iconPath: join(resources, 'icon.png'), trayIconPath, localize: productLocale },
  beforeStart: prepareIdentity,
  focusStartup: () => { if (loginWindow && !loginWindow.isDestroyed()) { loginWindow.show(); loginWindow.focus() } },
  get home() { return services.context.home },
  get partition() { return services.context.partition },
  get settingsDirectory() { return services.context.directory },
  preload: join(files, 'preload.cjs'),
  externalIdentity: true,
  componentUpdateEntry: 'hidden',
  mandatoryUpdatePolicy: false,
  protocol: { name: productIdentity.name, scheme: productIdentity.scheme },
  updateFeedChannel: 'prism-dock',
  prepareProfile: (paths, resources) => services.prepareProfile(paths, resources),
  prepareHost: () => services.prepareHost(),
  onHostMessage: (message, send) => services.onHostMessage(message, send),
  onHostStopping: async () => { await Promise.all([services.onHostStopping(), softwareUpdate?.stop()]) },
  onWindow: (window, controls) => {
    workspaceWindow = window
    services.onWindow(window, controls)
    softwareUpdate = attachSoftwareUpdate({
      window, dialog, shell, powerMonitor, root: app.getPath('userData'), current: app.getVersion(),
      enabled: updateEnabled({ app, runtime: process, explicitProfile, fixture: globalThis.__MYARTHUB_FIXTURE_ORIGIN__ }),
      openSession: () => network.newSession(network.route(manifestUrl)),
    })
    window.setTitle('Prism Dock')
    window.on('page-title-updated', event => { event.preventDefault(); window.setTitle('Prism Dock') })
    const owner = loginWindow
    loginWindow = undefined
    if (owner && !owner.isDestroyed()) owner.destroy()
  },
})
