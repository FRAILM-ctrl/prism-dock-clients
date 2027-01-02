import { createStudio } from './studio.mjs'
import { confirmStudio, confirmUltra } from './studio-confirm.mjs'
import * as electron from 'electron'
import { createDesktopPet } from './desktop-pet.mjs'
import { petStore } from './pet-store.mjs'
import { downloadAsset } from './client-gateway.mjs'
import { createSiteTransport } from './site-transport.mjs'
import { signIn } from './sign-in.mjs'
import { TaskClocks } from './task-clocks.mjs'
import { createMediaRelay } from './media-relay.mjs'
import { astraVideoDialog, geminiUploads, videoReadNotice } from './video-input.mjs'
import { canReadAudio, canReadVideo } from './media-catalog.mjs'
/** Product-owned account, relay and image services attached to the official desktop lifecycle. */
import { app, dialog, shell } from 'electron'
import { mkdir } from 'node:fs/promises'
import { AccountPreferences } from './account-preferences.mjs'
import { join } from 'node:path'
import { responseFailure } from './network-errors.mjs'
import { ModelOverrides } from './model-overrides.mjs'
import { TokenPreferences } from './token-preferences.mjs'
import { OfficialConfigStore } from './config.mjs'
import { createBroker } from './broker.mjs'
import { providerProfiles } from './plugin.mjs'
import { resolveAccountContext } from './account-paths.mjs'
import { ImageReceipts } from './image-receipts.mjs'
import { ImageLedger } from './image-ledger.mjs'
import { ImageBatches, localImageView } from './image-batches.mjs'
import { observeImageTask } from './image-observation.mjs'
import { imageReadQueue, previewReads } from './image-history.mjs'
import { runImageOperation, recoverImageRecord, recoverImageBatch, recoverImageRecords } from './image-workflow.mjs'
import { uploadImage } from './image-upload.mjs'
import { saveOwnedImage } from './image-save.mjs'
import { imageConfirmationOptions } from './image-dialogs.mjs'
import { openBrowserEntry } from './browser-entry.mjs'
import { StartupMonitor, StartupLog } from './startup.mjs'
import { ProductHostChannel } from './native-channel.mjs'
import { OwnedJobs } from './owned-jobs.mjs'
import { ConversationBilling } from './billing.mjs'
import { createUsageHistory } from './usage-history.mjs'
import { isBillingSession } from './billing-session.mjs'
import { productIdentity } from './product-identity.mjs'
import { catalogRelease, fetchCatalog, needsCatalogUpgrade } from './prism-catalog.mjs'
import { createClientActivity } from './client-activity.mjs'
import { watchClientCatalog } from './client-catalog-sync.mjs'

/** Admit only the session identifier and the aggregate wait flag from the Host. */
export function deliverPetWait(pet, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 2 || !Object.hasOwn(value, 'sessionId') || !Object.hasOwn(value, 'waiting') ||
      !isBillingSession(value.sessionId) || value.sessionId.trim() !== value.sessionId ||
      /[\x00-\x1f\x7f]/.test(value.sessionId) || typeof value.waiting !== 'boolean') {
    throw new Error('桌宠等待状态无效')
  }
  try { void Promise.resolve(pet.waiting(value.sessionId, value.waiting)).catch(() => {}) }
  catch { /* The optional companion can be closing independently of the turn. */ }
  return {}
}

/** Prepare product services before the official Host can initialize its plugins.
 * @param {object} options onCatalogUnavailable may request another read when there is no usable cache.
 * @returns The account services, or null after the caller declined a retry and startup work has stopped.
 */
export async function createMyArtHubServices({ account: initialAccount, vault, origin, network, catalog, studioPayload, onCatalogUnavailable, resources }) {
const context = resolveAccountContext(app.getPath('userData'), initialAccount.account.id)
const accountDirectory = context.directory
const preferences = new AccountPreferences(join(accountDirectory, 'preferences.json'))
const limits = new TokenPreferences(join(accountDirectory, 'token-limits-v1.json'))
const clocks = new TaskClocks(join(accountDirectory,'persistent-deadlines.json'),publish)
const overrides = new ModelOverrides(join(accountDirectory,'model-overrides.json'), content =>
  providerProfiles({ origin: 'http://127.0.0.1:1', epoch:'validation-only' },content))
let effective,media,mediaStatus,videoResult
function applyModels(result) {
  effective = result
  channel.send({ type:'myarthub-config', value:limits.project(result.active, configs.current.content) })
  if(result.conflict) notice='官方配置与本地修改冲突，继续使用已保存的本地配置'
}
async function manageModels({operation,value,version}) {
  const base=configs.current.content
  if (operation === 'limits-read') return limits.read(effective.active, base, value)
  if (operation === 'limits-save' || operation === 'context-default') {
    await limits.save(effective.active, base, value, version, operation)
    applyModels(effective)
    publish()
    return limits.read(effective.active, base, value)
  }
  const snapshot=()=>({content:effective.content,version:configs.current.version,custom:!!overrides.saved,conflict:!!effective.conflict})
  if(operation==='read')return snapshot()
  if(version!==configs.current.version)throw new Error('官方配置已更新，请重新打开编辑器')
  if(!['save','validate','restore'].includes(operation))throw new Error('不支持的配置操作')
  if (operation !== 'validate') await preferences.check()
  const previousDefault=effective.active.defaults.text
  if(operation!=='restore'){
    if(typeof value!=='string'||Buffer.byteLength(value)>2*1024*1024)throw new Error('配置文件不能超过 2 MiB')
    const data=JSON.parse(value)
    if(!data || typeof data!=='object'||Array.isArray(data))throw new Error('请输入模型配置对象')
    const result=overrides.check({...data,schemaVersion:base.schemaVersion,minimumClientVersion:productIdentity.apiCompatibilityVersion})
    if(operation==='validate')return {content:result.content}
    applyModels(await overrides.save(base,result.content))
  }else applyModels(await overrides.save(base,null))
  if(operation==='restore'||previousDefault!==effective.active.defaults.text){
    await preferences.setManual(false)
    channel.send({type:'myarthub-default-policy',value:{manualDefault:false}})
  }
  notice=operation==='restore'?'已恢复官方模型配置':'个人模型配置已生效'
  publish()
  return snapshot()
}
let window, controls, broker, configs, account = initialAccount, accepting = false
let history
let nativeLifetime = new AbortController()
let notice = '', info = '', receipts, batches, ledger, ledgerWarning
function accountInfo(message) { info = message; notice = '' }
let nativeLocale = 'zh', dialogScheme, reviewingUltra = false
const pet = createDesktopPet({electron,resourcesPath:resources,store:petStore(accountDirectory),locale:()=>nativeLocale,scheme:()=>dialogScheme,notify:publish})
function startPet() {
  if (accepting && pageLoaded && window) pet.start(window)
}
let saveDialogs = 0
const imageTasks = new Map(), imageReads = new Map()
const humanMessages = new Map(), operations = new Map()
const startupLog = new StartupLog(join(app.getPath('userData'), 'diagnostics', 'startup.jsonl'))
const startup = new StartupMonitor(publish, value => startupLog?.record(value))
const channel = new ProductHostChannel(nativeOperation)
const jobs = new OwnedJobs()
const fetch = createSiteTransport({
  account: initialAccount, transport: network.fetch, vault,
  lifetime: () => nativeLifetime.signal,
  track: operation => jobs.run(operation),
  notify(message, quiet) { if (quiet) accountInfo(message); else notice = message; publish() },
  getWindow: () => window,
  async authorize(signal, browser) {
    const options = { type: 'question', title: 'Prism Dock', message: '站点授权需要更新',
      detail: '请在浏览器使用原账号确认，以续期此设备的授权。旧站点不支持续期时会保留原登录。不会新建密钥或重发已提交的请求。',
      buttons: ['去浏览器授权', '稍后'], defaultId: 0, cancelId: 1, signal }
    const result = await (window && !window.isDestroyed()
      ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
    signal.throwIfAborted()
    if (result.response !== 0) return null
    return signIn(origin, undefined, { renewAccount: initialAccount, fetch: network.fetch, openExternal: url => shell.openExternal(url), signal, browser })
  },
})
const billing = new ConversationBilling(join(accountDirectory, 'conversation-billing-v1.json'), initialAccount.account.id, async () => {
  throw new Error('请在 Prism Dock 网站查看账单')
}, publish)

let studioRevision = 0, studioCatalogRevision = 0, usageRevision = 0, usage
function newHistory() {
  return createUsageHistory(accountDirectory, () => {
    usageRevision++
    if (accepting) publish()
  })
}
function newStudio() { return createStudio({
  directory:accountDirectory, origin, request, signal:nativeLifetime.signal,
  recordUsage: usage.record,
  download:(url,options)=>downloadAsset(origin,network.fetch,url,options),
  onChange:()=>{studioRevision++;publish()},
  onModels:()=>{studioCatalogRevision++;if (accepting) publish()},
  confirm: (draft,scheme) => confirmStudio(window,draft,nativeLifetime.signal,scheme),
  async saveAs(defaultPath) {
    const result = await dialog.showSaveDialog(window,{title:'另存素材',defaultPath})
    return result.canceled ? undefined : result.filePath
  },
}) }
let studio, activity
function newActivity() {
  return createClientActivity({
    account, directory: app.getPath('userData'), version: app.getVersion?.(),
    signal: nativeLifetime.signal, transport: network.fetch, jobs, publish,
    async confirm(owner, signal) {
      const en = nativeLocale === 'en'
      const result = await dialog.showMessageBox(owner, {
        type: 'question', title: 'Prism Dock', signal,
        message: en ? 'Allow anonymous installation statistics?' : '允许匿名安装统计？',
        detail: en
          ? 'While the workspace is visible, share a random installation digest, app version and platform at most every 4 hours. No account, keys, chats or files. Applies to this installation. You can turn it off in Settings.'
          : '工作区可见时，最多每 4 小时发送一次随机安装标识的摘要、版本和平台。不发送账号、密钥、聊天或文件。此设置对本机安装生效，可随时关闭。',
        buttons: en ? ['Allow', 'Cancel'] : ['允许', '取消'], defaultId: 1, cancelId: 1,
      })
      return result.response === 0
    },
  })
}
function state() {
  const warning = [preferences.warning, ledgerWarning, videoReadNotice(videoResult,nativeLocale)].filter(Boolean).join(' ')
  return { ...(account && activity?.snapshot()), studioRevision, studioCatalogRevision, usageRevision, pet:pet.snapshot(), persistentTasks: account ? clocks.snapshot() : [], account: account?.account ?? null, configVersion: configs?.current?.version, notice: [notice, warning].filter(Boolean).join(' ') || info, quietNotice: !warning && !notice && !!info, mediaStatus, mediaModels: effective?.active.models.filter(m=>m.kind==='text').map(m=>({
    provider:'myarthub-'+m.protocol,id:m.publicId,audio:canReadAudio(m),vision:m.capabilities?.vision===true,
    video:canReadVideo(m), ...(limits.has(m) ? { customLimits: true } : {})
  })), tasks: [...imageTasks.values()],
  startup: startup.snapshot(), balanceCny: account ? billing.balanceCny : null, billingRevision: billing.revision } }
function publish() {
  const target = window?.webContents
  if (target && !target.isDestroyed()) target.send('myarthub:state', state())
}
async function request(path, options = {}, boundAccount = account) {
  if (!boundAccount || boundAccount !== account) throw new Error('请先登录')
  if (!path.startsWith('/v1/') || new URL(path, origin).origin !== origin) throw new Error('该操作需要在 Prism Dock 网站中完成')
  const response = await fetch(new URL(path, origin), { ...options, redirect: 'error',
    signal: AbortSignal.any([nativeLifetime.signal, options.signal ?? AbortSignal.timeout(options.method === 'POST' && path === '/api/desktop/tasks' ? 1_620_000 : 30_000)]),
    headers: { ...(options.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      authorization: `Bearer ${boundAccount.credential}`, ...options.headers } })
  if (!response.ok) {
    const failure = await responseFailure(response)
    if (failure.status === 429 && account === boundAccount) history?.pause(failure)
    throw failure
  }
  return response
}
let lastCatalogRead = { readAt: 0 }, stopCatalogWatch, manualCatalog, pageLoaded = false
async function readCatalog(owner, signal) {
  let payload
  // Allow time to finish browser authorization. Each individual catalog request still times out in 30 s.
  const content = await fetchCatalog(owner, fetch, signal, owner.userId ? 240_000 : 30_000, value => { payload = value })
  signal.throwIfAborted()
  return { content, payload }
}
async function applyCatalog({ content, payload, valid, background = false }) {
  const candidate = catalogRelease(content, configs.current)
  if (background && candidate === configs.current && lastCatalogRead.applied === candidate) {
    studio.seed(payload)
    lastCatalogRead = { readAt: Date.now(), applied: candidate }
    return
  }
  // Semantic validation uses the installed adapter before committing the official file.
  providerProfiles({ origin: 'http://127.0.0.1:1', epoch: 'validation-only' }, candidate.content)
  const release = await configs.apply(candidate)
  if (valid && !valid()) return
  if (payload) studio.seed(payload)
  if (!background) accountInfo(`已读取 ${content.models.length} 个站点模型`)
  applyModels(overrides.resolve(release.content))
  lastCatalogRead = { readAt: Date.now(), applied: release }
  publish()
}
function updateModels() {
  if (manualCatalog) return manualCatalog
  const owner = account, lifetime = nativeLifetime
  const valid = () => accepting && account === owner && nativeLifetime === lifetime && !lifetime.signal.aborted
  // Only the commit joins the queue that owns logout. Teardown drains writes, never its own queue.
  const pending = readCatalog(owner, lifetime.signal).then(snapshot => {
    actions = actions.catch(() => {}).then(() => {
      if (!valid()) throw new Error('工作区已停止，模型列表未更新')
      return jobs.run(async () => {
        // Invalidate earlier background reads without interrupting a write already in progress.
        lastCatalogRead = { ...lastCatalogRead }
        await applyCatalog({ ...snapshot, valid })
        lifetime.signal.throwIfAborted()
        return state()
      })
    })
    return actions
  }).finally(() => { if (manualCatalog === pending) manualCatalog = undefined })
  manualCatalog = pending
  return pending
}
function followWorkspace() {
  if (!accepting || !pageLoaded || !window) return
  startPet()
  activity.attach(window)
  followCatalog()
}
function followCatalog() {
  // Host readiness and the first renderer load may arrive in either order.
  if (!accepting || !pageLoaded || !window || stopCatalogWatch) return
  stopCatalogWatch = watchClientCatalog({
    account, target: window, signal: nativeLifetime.signal, transport: network.fetch,
    current: () => lastCatalogRead,
    commit(content, payload, valid) {
      // Only serialize the commit. A slow directory response must never hold up logout.
      actions = actions.catch(() => {}).then(() => {
        if (accepting && !manualCatalog && valid()) return jobs.run(() => applyCatalog({ content, payload, valid, background: true }))
      })
      return actions
    },
  })
}
async function stopServices() {
  accepting = false
  channel.close()
  startup.reset()
  nativeLifetime.abort()
  mediaStatus=videoResult=undefined
  activity = undefined
  manualCatalog = undefined
  stopCatalogWatch = undefined
  await Promise.all([clocks.close(),pet.stop()])
  if (saveDialogs) { notice = '工作区正在停止，请先结束图片保存对话框'; publish() }
  await Promise.all([channel.idle(), jobs.idle()])
  await startupLog.pending
  if (broker) { await broker.close(); broker = undefined }
  await usage.close()
  await billing.suspend()
  humanMessages.clear(); operations.clear(); imageTasks.clear(); imageReads.clear()
}
async function initializeAccount() {
  startup.begin('config')
  nativeLifetime = new AbortController()
  usage = newHistory()
  studio = newStudio()
  activity = await newActivity()
  if (studioPayload) { studio.seed(studioPayload); studioPayload = undefined }
  await mkdir(accountDirectory, { recursive: true })
  receipts = new ImageReceipts(join(accountDirectory, 'operations'), account.account.id)
  await receipts.load()
  await clocks.load()
  await billing.load()
  for (const { record } of receipts.records.values()) {
    if (record.trackBilling === true && record.taskId) billing.record('image', record.taskId, record.sessionId, { completed: true })
  }
  batches = new ImageBatches(join(accountDirectory, 'image-batches-v1'), account.account.id)
  await batches.load()
  ledger = new ImageLedger(join(accountDirectory, 'image-quota-v1.json'), account.account.id, { records: () => [...receipts.records.values()].map(({ record }) => record) })
  try { await ledger.load() }
  catch {
    ledger = undefined
    ledgerWarning = '无法核对对话生图额度账本，原文件已保留。已暂停新的对话生图，请检查 image-quota-v1.json 后重启。'
  }
  configs = new OfficialConfigStore(join(accountDirectory, 'official-models.json'), productIdentity.apiCompatibilityVersion)
  try { await configs.load() } catch { notice = '本地模型缓存损坏，正在重新读取' }
  await preferences.load()
  try { await overrides.load() } catch { notice='无法加载本地模型配置，原文件已保留' }
  try { await limits.load() } catch { notice='无法加载模型限制，原文件已保留' }
  if (catalog) await applyCatalog({ content: catalog })
  else if (!configs.current) {
    let snapshot
    while (!snapshot) {
      try { snapshot = await readCatalog(account, nativeLifetime.signal) }
      catch (error) {
        if (!onCatalogUnavailable) throw error
        if (!await onCatalogUnavailable()) return false
      }
    }
    await applyCatalog(snapshot)
  } else if (!account.userId && needsCatalogUpgrade(configs.current)) {
    try { await applyCatalog(await readCatalog(account, nativeLifetime.signal)) }
    catch {
      effective = overrides.resolve(configs.current.content)
      notice = '已保留本地模型列表，联网后请在设置中更新模型列表以刷新图片、音频和视频能力'
    }
  } else {
    effective = overrides.resolve(configs.current.content)
    lastCatalogRead = { readAt: 0, applied: configs.current }
  }
  catalog = undefined
  if (receipts.warnings.length) notice += ' · 部分生图记录未恢复；原文件保留，未重新生成'
  startup.advance('profile')
  return true
}
async function prepareHost() {
  // Keep the account's already fetched catalog on first launch. Recreate only after teardown.
  if (nativeLifetime.signal.aborted) {
    nativeLifetime = new AbortController()
    usage = newHistory()
    studio = newStudio()
    activity = await newActivity()
  }
  const confirmLocal=async (count,selection)=>{
    if(!window || window.isDestroyed()) throw new Error('请返回工作台确认视频发送方式')
    const owner=account, credential=owner?.credential
    const {options,modes}=astraVideoDialog(count,selection,nativeLocale)
    const {response}=await dialog.showMessageBox(window,options)
    if (!owner || account!==owner || owner.credential!==credential || !window || window.isDestroyed()) return 'cancel'
    return modes[response] ?? 'cancel'
  }
  const confirmInline=async (files,{model,signal})=>{
    if(!window || window.isDestroyed()) throw new Error('请返回工作台确认视频发送方式')
    const {response}=await dialog.showMessageBox(window,{
      type:'question',title:'Prism Dock',message:'允许向 '+model+' 发送完整视频吗？',
      detail:'将通过本站随本次消息发送 '+files.length+' 个完整视频。该线路不提供可复用的视频引用。',
      buttons:['仅随本次消息发送','取消'],defaultId:1,cancelId:1,noLink:true,signal,
    })
    return response===0?'inline':'cancel'
  }
  const geminiFiles=geminiUploads(account,fetch,async (files,{model,inline,inlineOnly,signal})=>{
    if (inlineOnly) return confirmInline(files,{model,signal})
    if(!window || window.isDestroyed()) throw new Error('请返回工作台确认视频发送方式')
    const buttons=inline ? ['上传并复用','仅随本次消息发送','取消'] : ['上传并复用','取消']
    const {response}=await dialog.showMessageBox(window,{
      type:'question',title:'Prism Dock',message:'允许向 '+model+' 发送完整视频吗？',
      detail:'本次需通过本站发送 '+files.length+' 个视频（含历史附件）。上传后可在约 1 小时内复用，追问无需重传。'+
        (inline ? '仅随本次消息发送不会保存引用，后续如需原片会再次询问。' : ''),
      buttons,defaultId:0,cancelId:buttons.length-1,noLink:true,signal,
    })
    if (response===0) return 'server'
    if (inline && response===1) return 'inline'
    return 'cancel'
  })
  media=createMediaRelay(context.home,join(process.resourcesPath,'media','bin'),status=>{
    if(status.videoResult){
      mediaStatus=undefined
      videoResult=status
    } else {
      mediaStatus=status
      videoResult=undefined
    }
    publish()
  },nativeLifetime.signal,confirmLocal,geminiFiles,confirmInline)
  history = imageReadQueue(nativeLifetime.signal)
  const reader = history, accountOwner = account
  const readPreview = previewReads((id, signal) => reader.read(async bound => {
    const response = await request('/api/desktop/assets/' + encodeURIComponent(id) + '/content', {
      signal: AbortSignal.any([bound, AbortSignal.timeout(30000)]),
    }, accountOwner)
    const mimeType = response.headers.get('content-type')?.split(';')[0]
    return { bytes: Buffer.from(await response.arrayBuffer()), mimeType }
  }, signal, { priority: true }), nativeLifetime.signal)
  broker ??= await createBroker(origin, account, fetch, {
    readPreview, recordUsage: usage.record,
    clockFor: id=>clocks.use(id), media,
  })
  accepting = true
  channel.open()
  followWorkspace()
  // The window can finish loading before the host finishes opening. Do not
  // move an already-ready workspace back into the timed host stage: that
  // re-arms the 180s startup timeout and can interrupt long-running tools.
  if (startup.snapshot().stage !== 'ready') startup.advance('host')
  const owner = account, lifetime = nativeLifetime
  const imageRecords = [...receipts.records.values()].map(({ record }) => record)
  void jobs.run(async () => {
    await recoverImageRecords(imageRecords, imageServices(owner, lifetime, receipts, true))
    if (lifetime.signal.aborted) return
    for (const sessionId of new Set(imageRecords.filter(record => record.trackBilling === true).map(record => record.sessionId))) {
      billing.finishOutsideTurn(sessionId)
    }
  }).catch(() => {
    if (!lifetime.signal.aborted) { notice = '原生图记录查询未完成，未重新生成'; publish() }
  })
}
function assertImageCurrent(owner, lifetime) {
  if (account !== owner || nativeLifetime !== lifetime || lifetime.signal.aborted) throw new Error('账号或工作区已变化，本次操作已取消')
}
function imageServices(owner = account, lifetime = nativeLifetime, store = receipts, recovering = false) {
  const reader = history
  const assertCurrent = () => assertImageCurrent(owner, lifetime)
  const services = {
    historyPreview: recovering ? assetId => {
      assertCurrent()
      return { assetId, url: broker.previewUrl(assetId) }
    } : undefined,
    receipts: store, batches, ledger, dispatchBlock: ledgerWarning || preferences.warning,
    accountId: owner.account.id, content: effective.active, preferences: { ...preferences.value }, signal: lifetime.signal, assertCurrent,
    request: async (path, options = {}) => {
      assertCurrent()
      if (recovering && !options.method && path.startsWith('/api/desktop/tasks/')) {
        return reader.read(async signal => {
          const response = await request(path, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) }, owner)
          const task = await response.json()
          assertCurrent()
          return { json: async () => task }
        }, options.signal)
      }
      const response = await request(path, { ...options, signal: AbortSignal.any([lifetime.signal, options.signal ?? AbortSignal.timeout(path === '/api/desktop/tasks' ? 1_620_000 : 30000)]) }, owner)
      assertCurrent(); return response
    },
    upload: (record, data, receiptOnly, signal = lifetime.signal) => {
      const perform = bound => uploadImage({ ...record, data }, {
        origin, assertCurrent: () => { assertCurrent(); bound.throwIfAborted() }, signal: bound,
        request: (path, options) => request(path, options, owner),
        createSession: () => network.createUploadSession(origin),
      }, receiptOnly)
      // One receipt check needs a login ticket, browser exchange and metadata read. Never replay a ticket.
      if (recovering && receiptOnly) return reader.read(perform, signal, { retries: 0, cost: 4 })
      return perform(signal)
    },
    confirm: (value, signal = lifetime.signal) => jobs.run(() => dialog.showMessageBox(window, { ...imageConfirmationOptions(value, nativeLocale), signal })),
    recordBillingTask: (sessionId, taskId, options) => billing.record('image', taskId, sessionId, options),
    observe: (result, record, signal = lifetime.signal, publish = services.publish) => observeImageTask(result, record, { ...services, signal, publish,
      assertCurrent: () => { assertCurrent(); signal.throwIfAborted() },
      request: (path, options = {}) => services.request(path, { ...options, signal }),
      preview: (assetId, bytes, mediaType) => broker.previewUrl(assetId, { bytes: Buffer.from(bytes), mimeType: mediaType.split(';')[0] }),
    }),
    publish: view => { assertCurrent(); imageTasks.set(view.operationId, view); publish() },
  }
  return services
}
async function nativeOperation(action, value) {
  if (!accepting) throw new Error('工作区正在停止，本次操作未执行')
  if (action === 'initialize') return { origin: broker.origin, access: broker.access, epoch: broker.epoch,
    content: limits.project(effective.active, configs.current.content), manualDefault: preferences.value.manualDefault }
  if (action === 'confirm-ultra') {
    if (reviewingUltra || !pageLoaded || !window || window.isDestroyed()) return {confirmed:false}
    reviewingUltra=true
    try {
      const owner=window
      const approved=await confirmUltra(owner,nativeLifetime.signal,dialogScheme,nativeLocale)
      return {confirmed:approved && accepting && owner===window}
    } finally { reviewingUltra=false }
  }
  if (action === 'media-open') {
    const route = effective.active.models.find(m => m.kind === 'text' && m.publicId === value.model && m.protocol === value.protocol)
    if (!route) throw new Error('模型已更改，请重新选择媒体支持的模型')
    try {
      return await media.open({ ...value, audio:value.audio && canReadAudio(route), video:value.video && canReadVideo(route) })
    } catch (error) {
      mediaStatus=undefined
      publish()
      throw error
    }
  }
  if (action === 'media-close') {media.close(value.token);mediaStatus=undefined;publish();return {}}
  if (action === 'personal-default') { await preferences.setManual(true); return {} }
  if (action === 'persistent-interrupt') {
    if(isBillingSession(value?.sessionId))clocks.interrupt(value.sessionId)
    return {}
  }
  if (action === 'pet-wait') return deliverPetWait(pet, value)
  if (action === 'billing-links') {
    if (!Array.isArray(value) || value.length > 200) throw new Error('会话关系无效')
    for (const link of value) if (link) billing.link(link)
    return {}
  }
  if (action === 'billing-turn-start' || action === 'billing-turn-end') {
    if (!isBillingSession(value?.sessionId)) throw new Error('对话标识无效')
    if (value.parent) billing.link(value)
    if (action === 'billing-turn-start') clocks.begin(value.sessionId,value.parent)
    else clocks.end(value.sessionId)
    if (action === 'billing-turn-start') billing.beginTurn(value.sessionId)
    else billing.endTurn(value.sessionId)
    pet.turn(value.sessionId,action === 'billing-turn-start',value.outcome)
    return {}
  }
  if (action === 'human-message') {
    if (typeof value.sessionId !== 'string' || typeof value.messageId !== 'string' || value.messageId.length > 200 || !Number.isSafeInteger(value.seq)) throw new Error('用户输入标识无效')
    if(videoResult){videoResult=undefined;publish()}
    humanMessages.set(value.sessionId, { id: value.messageId, seq: value.seq, content: value.content }); return {}
  }
  if (action === 'cancel-image') {
    if (!value || typeof value.sessionId !== 'string' || !value.sessionId || typeof value.userMessageId !== 'string' || !value.userMessageId || value.userMessageId.length > 200) throw new Error('生图取消标识无效')
    operations.get(`${value.sessionId}:${value.userMessageId}`)?.controller.abort(new Error('本次生图操作已取消'))
    return {}
  }
  if (action === 'generate-image') return generateImage(value)
  throw new Error('客户端操作不受支持')
}
async function generateImage(value) {
  if (!value || typeof value.sessionId !== 'string' || !value.sessionId) throw new Error('生图参数无效')
  const human = humanMessages.get(value.sessionId)
  if (!human) throw new Error('未找到本轮用户指令，请在原对话确认生成图片')
  if (value.userMessageId !== undefined && value.userMessageId !== human.id) throw new Error('原对话用户指令已变化，请重新确认')
  const key = `${value.sessionId}:${human.id}`
  if (operations.has(key)) return operations.get(key).job
  const controller = new AbortController(), services = imageServices()
  services.signal = AbortSignal.any([services.signal, controller.signal])
  const entry = { controller, job: runImageOperation(value, { ...human, content: structuredClone(human.content) }, services) }
  operations.set(key, entry)
  const clear = () => {
    if (operations.get(key) === entry) operations.delete(key)
    if (accepting) billing.finishOutsideTurn(value.sessionId)
  }
  void entry.job.then(clear, clear)
  return entry.job
}
async function readImage(sessionId, taskId) {
  const record = receipts.task(sessionId, taskId)
  return readImageOperation(sessionId, record.batchId ?? record.operationId)
}
async function readImageOperation(sessionId, operationId) {
  if (typeof sessionId !== 'string' || !sessionId || typeof operationId !== 'string' || !operationId) throw new Error('生图操作标识无效')
  const batch = batches.records.get(operationId), entry = receipts.records.get(operationId), owner = account, store = receipts, lifetime = nativeLifetime
  const original = batch ?? entry
  if (!original || original.record.accountId !== owner.account.id || original.record.sessionId !== sessionId) throw new Error('生图操作不属于此账号和对话')
  const services = imageServices(owner, lifetime, store, true)
  try {
    if (!batch && entry.record.batchId) {
      const root = batches.records.get(entry.record.batchId)?.record
      if (!root || root.accountId !== owner.account.id || root.sessionId !== sessionId) throw new Error('原批次记录无效或缺失，未重新生成')
      return await recoverImageBatch(root, services)
    }
    return await (batch ? recoverImageBatch(batch.record, services) : recoverImageRecord(entry.record, services))
  } finally {
    if (accepting) billing.finishOutsideTurn(sessionId)
  }
}
async function saveImage(value) {
  const owner = account, lifetime = nativeLifetime, store = receipts
  return saveOwnedImage(value, {
    receipts: store, downloads: app.getPath('downloads'), locale: nativeLocale, assertCurrent: () => assertImageCurrent(owner, lifetime),
    read: assetId => request('/api/desktop/assets/' + encodeURIComponent(assetId) + '/content', { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]) }, owner),
    showSaveDialog: async options => {
      saveDialogs++
      try { return await dialog.showSaveDialog(window, options) }
      finally { saveDialogs-- }
    },
  })
}
async function openBrowserPage(path, assetId) {
  const owner = account, lifetime = nativeLifetime
  return openBrowserEntry({ path, assetId }, {
    origin, assertCurrent: () => assertImageCurrent(owner, lifetime),
    openExternal: url => shell.openExternal(url),
  })
}
async function logout() {
  if (!controls) throw new Error('工作区尚未就绪')
  await controls.restart(async () => {
    // The official lifecycle has already confirmed and stopped the old Host before credentials change.
    if (account?.devicePrivate) {
      const confirmed = await vault.suspend(account, network.fetch)
      notice = confirmed ? '已退出，原客户端授权已停用' : '本机已退出，网站尚未确认停用'
    } else {
      await vault.clear()
      notice = '本机已退出，个人 API 密钥保持不变'
    }
    account = undefined
  })
}
let actions = Promise.resolve()
async function action(input) {
  if (!input || typeof input !== 'object') throw new Error('操作参数无效')
  if (input.action === 'state') return state()
  if (!accepting) throw new Error('工作区正在准备或停止，本次操作未执行')
  if (input.action === 'set-locale') {
    if (!['zh', 'en'].includes(input.value)) throw new Error('客户端语言无效')
    nativeLocale = input.value; return {}
  }
  if (input.action === 'startup-diagnostic') return jobs.run(async () => { await startupLog.pending; const result = await shell.openPath(startupLog.filename); if (result) throw new Error('启动诊断文件打开失败'); return state() })
  if (!account) throw new Error('请先登录 Prism Dock')
  if (input.action === 'desktop-pet') return jobs.run(()=>pet.action(input.value))
  if (input.action === 'dialog-scheme') {
    if (input.value==='dark' || input.value==='light') dialogScheme=input.value
    return {}
  }
  if (input.action === 'update-models') return updateModels()
  if (input.action === 'points-refresh') return activity.refreshPoints()
  if (input.action === 'installation-statistics') return jobs.run(() => activity.setStatistics(input.value))
  if (input.action === 'usage-read') return jobs.run(() => usage.read(input.value))
  if (input.action === 'studio') return jobs.run(() => studio.action(input.value))
  if(input.action==='model-config'){
    const task=actions.catch(()=>{}).then(()=>jobs.run(()=>manageModels(input.value)))
    actions=task;return task
  }
  if (input.action === 'billing-total' || input.action === 'billing-details') {
    if (!isBillingSession(input.value)) throw new Error('对话标识无效')
    return input.action === 'billing-details' ? billing.breakdown(input.value) : billing.total(input.value)
  }
  if ((input.action === 'image-task' || input.action === 'image-operation') && input.value?.localOnly === true) {
    const { sessionId, taskId, operationId } = input.value
    const identity = input.action === 'image-task' ? { sessionId, taskId } : { sessionId, operationId }
    return localImageView(identity, imageServices(account, nativeLifetime, receipts, true))
  }
  if (input.action === 'image-task') return jobs.run(() => readImage(input.value?.sessionId, input.value?.taskId))
  if (input.action === 'image-operation') return jobs.run(() => readImageOperation(input.value?.sessionId, input.value?.operationId))
  if (input.action === 'save-image') return jobs.run(() => saveImage(input.value))
  const operation = actions.catch(() => {}).then(async () => {
  if (!accepting) throw new Error('工作区正在停止，本次操作未执行')
  if (input.action === 'logout') await logout()
  else if (input.action === 'retry-workspace') await controls.restart(async () => {})
  else return jobs.run(async () => {
  if (input.action === 'restore-official') { await preferences.setManual(false); channel.send({ type: 'myarthub-default-policy', value: { manualDefault: false } }); notice = '已恢复官方推荐，现有对话和任务保持提交时选择'; publish() }
  else if (input.action === 'open-browser-page') await openBrowserPage(input.value?.path, input.value?.assetId)
  else throw new Error('操作不受支持')
  return state()
  })
  return state()
  })
  actions = operation
  return operation
}
if (!await initializeAccount()) {
  await stopServices()
  return null
}
return {
  context, state, action,
  hasActiveStudioTask: () => studio?.hasActiveTask() ?? false,
  prepareHost,
  onHostMessage: (message, send) => channel.handle(message, send),
  onHostStopping: stopServices,
  onWindow: (next, lifecycle) => {
    activity?.detach()
    stopCatalogWatch?.()
    stopCatalogWatch = undefined
    pageLoaded = false
    window = next; controls = lifecycle
    next.webContents.on('did-finish-load', () => {
      if (window !== next) return
      pageLoaded = true
      startup.advance('ready'); publish(); followWorkspace()
    })
    next.once('closed', () => { if (window === next) { window = undefined; void pet.stop() } })
  },
}
}
