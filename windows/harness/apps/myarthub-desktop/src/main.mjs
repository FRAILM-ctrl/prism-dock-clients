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
import { AccountVault, pendingNotice } from './vault.mjs'
import { createLoginReturn } from './login-return.mjs'
import { signIn } from './sign-in.mjs'
import { createMyArtHubServices } from './services.mjs'
import { resolveAccountContext } from './account-paths.mjs'
import { ensureProductProfile, recoverProductProfile } from './profile.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const files = fileURLToPath(new URL('.', import.meta.url))
const loginDocument = pathToFileURL(join(files, 'index.html')).href
const networkDocument = pathToFileURL(join(files, 'network.html')).href
let loginWindow, workspaceWindow, networkWindow, network, services, signingIn, loginNotice = ''
let startingAccountId

// DSH can request profile recovery before the account services finish starting.
function accountContext() {
  if (services) return services.context
  if (!startingAccountId) throw new Error('请先登录 Prism Dock，再恢复工作区')
  return resolveAccountContext(app.getPath('userData'), startingAccountId)
}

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
  await owner.loadFile(join(files,'network.html'))
  if (!owner.isDestroyed()) owner.show()
}

// The Settings window can close before the model retry (or the Host) has
// opened another window. Keep ownership until the actual workspace takes over.
const keepStartupOpen = () => {}
function releaseStartupWindow() { app.off('window-all-closed', keepStartupOpen) }
async function catalogRecovery() {
  releaseStartupWindow()
  app.on('window-all-closed', keepStartupOpen)
  let detail = '没有可用的本地模型列表。请检查网络或账号的模型权限。原登录和个人配置已保留。'
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', title: 'Prism Dock', message: '暂时无法读取站点模型', detail,
      buttons: ['重新读取', '网络设置', '重新登录', '退出应用'], defaultId: 0, cancelId: 3, noLink: true,
    })
    if (response === 0) return 'retry'
    if (response === 2) return 'login'
    if (response !== 1) return 'quit'
    try {
      await openNetworkSettings()
      if (networkWindow) await new Promise(resolve => networkWindow.once('closed', resolve))
      detail = network.pendingRestart
        ? '代理设置将在下次启动生效。请退出应用并重新打开，原登录和个人配置已保留。'
        : '可以重新读取模型列表，或选择重新登录。原登录和个人配置已保留。'
    } catch {
      networkWindow?.destroy()
      detail = '网络设置未能打开。可重新尝试，或退出应用后重新打开。原登录和个人配置已保留。'
    }
  }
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
  try {
    account = await vault.load()
    if (!account && !await vault.finishSignOut(fetch)) loginNotice = pendingNotice
  } catch { loginNotice = '无法读取本机授权，请检查系统保护存储' }
  if (account?.userId && !account.devicePrivate) {
    account = null
    loginNotice = '客户端授权已升级，请用浏览器重新登录。可在网站撤销旧版桌面密钥。'
  }
  const previous = account
  let recovery
  async function startAccount(onCatalogUnavailable) {
    startingAccountId = account.account?.id
    services = await createMyArtHubServices({ account, resources, vault, origin: account.origin, network, catalog, studioPayload, onCatalogUnavailable })
  }
  if (account) {
    await startAccount(async () => {
      recovery = await catalogRecovery()
      return recovery === 'retry'
    })
  }
  if (!services) {
    if (recovery === 'login') loginNotice = '原登录已保留，成功登录后将使用新账号。'
    account = await new Promise((resolve, reject) => {
      // Like closing the login window, quitting must not resolve beforeStart into the workspace.
      if (recovery === 'quit') { releaseStartupWindow(); app.quit(); return }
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
        let next
        try {
          // Never acknowledge a legacy logout in the background. The native
          // choice is scoped to this login attempt and this exact origin.
          let acknowledged
          const confirmLegacy = async origin => {
            assertLoginOwner()
            signal.throwIfAborted()
            if (acknowledged === origin) return true
            const result = await dialog.showMessageBox(owner, {
              type: 'warning', title: 'Prism Dock', message: '站点暂不支持同设备续期与退出停用',
              detail: new URL(origin).hostname + ' 暂时无法确认旧授权已停用。请先到网页停用原 Windows 客户端授权。继续网页登录可能会新建授权，不会自动续期。',
              buttons: ['取消', '打开网页', '已在网页停用，继续'], defaultId: 0, cancelId: 0, signal,
            })
            assertLoginOwner()
            signal.throwIfAborted()
            if (result.response === 1) await shell.openExternal(origin + '/keys')
            if (result.response !== 2) return false
            acknowledged = origin
            return true
          }
          if (!await vault.finishSignOut(fetch, signal, confirmLegacy)) throw new Error(pendingNotice)
          const dormant = input.value?.key === undefined ? await vault.dormant(input.value?.origin) : []
          if (previous?.devicePrivate && previous.origin === input.value?.origin) dormant.push(previous)
          signal.throwIfAborted()
          next = await signIn(input.value?.origin, input.value?.key, { fetch, openExternal: url => shell.openExternal(url), signal, browser, dormant, confirmLegacy })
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
          if (signal.aborted) {
            if (previous) await vault.save(previous)
            else if (!next.devicePrivate) await vault.clear()
            throw new Error('已取消登录')
          }
          assertLoginOwner()
          signingIn = undefined
          browser.finish('success')
          resolve(next)
          return { account: next.account }
        } catch (error) {
          browser.finish(signal.aborted ? 'cancelled' : 'failed')
          // A verified exchange may have completed before the user cancels
          // the model-list step. Do not leave that grant running unattended.
          if (next?.devicePrivate && next.devicePrivate !== previous?.devicePrivate) await vault.cancelLogin(next, fetch)
          throw error
        } finally { loginPending = undefined }
      }
      void owner.loadFile(join(files, 'index.html')).then(() => owner.show()).catch(reject)
    })
    await startAccount()
  }
  // DSH reads the profile in applyRelease, before the prepareProfile hook.
  // Do not let a declined or failed recovery fall through to that initializer.
  let ready = false
  try {
    ready = await recoverProductProfile(services.context.profile, async () => {
      const { response } = await dialog.showMessageBox({
        type: 'warning', title: 'Prism Dock', message: '工作区插件清单损坏',
        detail: '是否备份并重建当前账号的插件清单（package.json）？自装插件可能需要重新启用。工作区文件、对话记录和插件目录不会被删除。',
        buttons: ['备份并恢复', '退出应用'], defaultId: 1, cancelId: 1, noLink: true,
      })
      return response === 0
    })
  } catch {
    await dialog.showMessageBox({
      type: 'error', title: 'Prism Dock', message: '无法安全读取或恢复工作区插件清单',
      detail: '已停止启动。请检查当前账号的 package.json 和备份、文件权限及可用磁盘空间后再试。无需退出登录。',
      buttons: ['退出应用'], defaultId: 0, cancelId: 0, noLink: true,
    })
  }
  if (!ready) {
    await services.onHostStopping()
    releaseStartupWindow()
    return new Promise(() => { app.quit() })
  }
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
  focusStartup: () => {
    const owner = networkWindow ?? loginWindow
    if (owner && !owner.isDestroyed()) { owner.show(); owner.focus() }
  },
  get home() { return accountContext().home },
  get partition() { return accountContext().partition },
  get settingsDirectory() { return accountContext().directory },
  preload: join(files, 'preload.cjs'),
  externalIdentity: true,
  componentUpdateEntry: 'hidden',
  mandatoryUpdatePolicy: false,
  protocol: { name: productIdentity.name, scheme: productIdentity.scheme },
  updateFeedChannel: 'prism-dock',
  prepareProfile: async paths => {
    const pluginDirectory = app.isPackaged ? join(process.resourcesPath, 'myarthub-plugin') : join(root, 'packages', 'myarthub', 'client')
    const runtime = app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked', 'dsh') : process.env.DSH_DESKTOP_DSH_DIR
    if (!runtime) throw new Error('Prism Dock 预装 Remote 需要明确的桌面运行时目录')
    await ensureProductProfile(paths.profile, pluginDirectory, join(runtime, 'node_modules', 'ds-harness-remote'))
  },
  prepareHost: () => services.prepareHost(),
  hasActiveStudioTask: () => services?.hasActiveStudioTask() ?? false,
  onHostMessage: (message, send) => services.onHostMessage(message, send),
  onHostStopping: async () => { await Promise.all([services.onHostStopping(), softwareUpdate?.stop()]) },
  onWindow: (window, controls) => {
    releaseStartupWindow()
    workspaceWindow = window
    services.onWindow(window, controls)
    softwareUpdate = attachSoftwareUpdate({
      window, dialog, shell, powerMonitor, root: app.getPath('userData'), current: app.getVersion(),
      enabled: updateEnabled({ app, runtime: process, explicitProfile, fixture: globalThis.__MYARTHUB_FIXTURE_ORIGIN__ }),
      openSession: () => network.createUpdateSession(manifestUrl),
    })
    window.setTitle('Prism Dock')
    window.on('page-title-updated', event => { event.preventDefault(); window.setTitle('Prism Dock') })
    const owner = loginWindow
    loginWindow = undefined
    if (owner && !owner.isDestroyed()) owner.destroy()
  },
})
