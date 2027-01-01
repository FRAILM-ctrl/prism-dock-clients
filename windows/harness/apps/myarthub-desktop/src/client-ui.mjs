import { Studio, StudioIcon } from './studio-view.mjs'
import { createStudioDrafts } from './studio-drafts.mjs'
import { UsageView } from './usage-view.mjs'
import { UsageIcon } from './usage-figures.mjs'
import { usageCopy } from './usage-copy.mjs'
import usageStyles from './usage.css'
import { astraDraftRestriction, mediaKind } from './media-files.mjs'
import { showModelEditor } from './model-editor.mjs'
import { installTokenMenu } from './token-limit-dialog.mjs'
import { installSoftwareUpdate } from './update-ui.mjs'
import { ActivitySettings, activityCopy, CheckinNotice } from './activity-settings.mjs'
import { PetSettings, petCopy } from './pet-settings.mjs'
import { installPetAnchor } from './pet-anchor.mjs'
import petStyles from './pet-settings.css'
import { installSettingsFooter } from './settings-footer.mjs'
/** Distribution UI uses the original DSH slots, theme service and layout controller. */
import { createElement as h, useState, useEffect, useRef, useSyncExternalStore } from 'react'
import { Menu, Tooltip, IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { brandTokens } from './theme.mjs'
import { imageMetadata, replyImageGroups, replyDownloads } from './reply-images.mjs'
import { IMAGE_BATCH_LIMIT_NOTICE } from './image-batch-input.mjs'
import styles from './client.css'
import studioStyles from './studio.css'
export const inject = ['slots', 'locale', 'layout', 'theme', 'sessions']
const namespace = 'myarthub'
const copy = {
  zh: { account: 'Prism Dock 账号', models: '更新模型配置', recommended: '恢复官方推荐', logout: '退出登录', images: '图像', videos: '视频', canvas: '素材库', opening: '正在打开默认浏览器…', opened: '已在默认浏览器打开', openFailed: '默认浏览器打开失败，请稍后重试', back: '返回对话', retry: '重试', light: '切换为米白色', dark: '切换为黑色', version: '官方模型配置', seconds: '秒', elapsed: '耗时', waiting: '已等待', 'image.pending': '正在处理生图请求', 'image.failed': '生图未完成，请核对原任务', 'image.result': 'Prism Dock 生图结果', 'image.alt': '生成图片', 'image.saved': '正在读取原任务与图片…', 'image.video': '打开视频工作台', 'image.canvas': '打开作品库', 'image.retry': '查询原任务', 'image.query.failed': '原操作查询失败，请稍后重试', 'image.upload.retry': '查询原上传', 'image.save': '保存到本地', 'image.save.pending': '正在保存图片', 'image.save.saved': '图片已保存', 'image.save.cancelled': '已取消保存', 'image.save.failed': '图片保存失败', 'stage.accepted': '已接收', 'stage.submitting': '正在提交', 'stage.submitted': '已提交', 'stage.queued': '排队中', 'stage.running': '生成中', 'stage.copying': '保存素材中', 'stage.succeeded': '已完成', 'stage.failed': '未完成', 'stage.unknown': '结果待确认，未重新生成', 'stage.upload-unknown': '上传结果待确认，尚未提交编辑', 'stage.uploaded': '原图已上传，编辑尚未提交', 'stage.not-submitted': '图片任务尚未提交' },
  en: { account: 'Prism Dock account', models: 'Update model configuration', recommended: 'Restore official defaults', logout: 'Sign out', images: 'Images', videos: 'Video', canvas: 'Library', opening: 'Opening the default browser…', opened: 'Opened in the default browser', openFailed: 'Could not open the default browser. Try again later.', back: 'Back to chat', retry: 'Retry', light: 'Switch to warm ivory', dark: 'Switch to black', version: 'Official model configuration', seconds: 's', elapsed: 'Duration', waiting: 'Waiting', 'image.pending': 'Preparing image generation', 'image.failed': 'Image task needs review', 'image.result': 'Prism Dock image result', 'image.alt': 'Generated image', 'image.saved': 'Reading the original task and images…', 'image.video': 'Open video studio', 'image.canvas': 'Open library', 'image.retry': 'Check original task', 'image.query.failed': 'Could not check the original operation. Try again later.', 'image.upload.retry': 'Check original upload', 'image.save': 'Save locally', 'image.save.pending': 'Saving image', 'image.save.saved': 'Image saved', 'image.save.cancelled': 'Save cancelled', 'image.save.failed': 'Could not save image', 'stage.accepted': 'Accepted', 'stage.submitting': 'Submitting', 'stage.submitted': 'Submitted', 'stage.queued': 'Queued', 'stage.running': 'Generating', 'stage.copying': 'Saving assets', 'stage.succeeded': 'Completed', 'stage.failed': 'Incomplete', 'stage.unknown': 'Result unknown; not resubmitted', 'stage.upload-unknown': 'Upload result unknown; edit not submitted', 'stage.uploaded': 'Source uploaded; edit not submitted', 'stage.not-submitted': 'Image task not submitted' },
}
Object.assign(copy.zh, { updates: '检查 Prism Dock 更新', 'stage.partial': '部分完成', 'stage.cancelled': '已取消', 'stage.preparing': '正在准备', 'image.preview.unavailable': '预览暂不可用，可下载原图', 'image.download': '下载图片', 'image.choice': '图片 {number}', 'image.limit': IMAGE_BATCH_LIMIT_NOTICE })
Object.assign(copy.zh, {
  'media.audio': '音频输入', 'media.video': '视频输入', 'media.wait': '正在读取模型能力',
  'media.original': '原视频', 'media.local': '仅本地按需读取', 'media.limit': '原片需为不超过 64 MiB 的 MP4',
  'media.localRoute': '此线路仅支持本地按需读取',
  'media.unsupported': '当前模型不能读取此附件，请切换模型或移除',
  'media.persistent': '持续模式 · 最长 24 小时，完成即停止。多次调用会产生额外费用。',
})
Object.assign(copy.en, {
  'media.audio': 'Audio input', 'media.video': 'Video input', 'media.wait': 'Checking model inputs',
  'media.original': 'Original video', 'media.local': 'On-demand local reading only', 'media.limit': 'Original uploads require MP4 up to 64 MiB each',
  'media.localRoute': 'This route only supports on-demand local reading',
  'media.unsupported': 'This model cannot read this attachment. Switch models or remove it.',
  'media.persistent': 'Persistent mode · Up to 24 hours, stops on completion. Additional calls may cost more.',
})
Object.assign(copy.en, { updates: 'Check Prism Dock updates', 'stage.partial': 'Partially completed', 'stage.cancelled': 'Cancelled', 'stage.preparing': 'Preparing', 'image.preview.unavailable': 'Preview unavailable; original image can be downloaded', 'image.download': 'Download image', 'image.choice': 'Image {number}', 'image.limit': 'Each request generates up to 10 images' })
function HistoryPreview({ url, alt, retry }) {
  const ref = useRef(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (typeof IntersectionObserver === 'undefined') {
      element.src = url
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect()
        element.src = url
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [url, failed])
  if (failed) return h('button', { type: 'button', className: 'mah-button', onClick: () => setFailed(false) }, retry)
  return h('img', { ref, alt, loading: 'lazy', style: { minHeight: 32 }, onError: () => setFailed(true) })
}
const safeImages = images => (Array.isArray(images) ? images : []).filter(image => typeof image?.assetId === 'string' && image.assetId).map(image => {
  let url
  try { url = new URL(image.url) }
  catch { return { assetId: image.assetId } }
  if (url?.protocol === 'http:' && url.hostname === '127.0.0.1' && /^\/assets\/[a-f0-9]{48}$/.test(url.pathname)) return image
  // An owned asset remains downloadable without a local preview.
  return { assetId: image.assetId }
})
Object.assign(copy.zh, { network: '网络设置', balance: '余额', conversationSpend: '本对话消耗' })
Object.assign(copy.en, { network: 'Network settings', balance: 'Balance', conversationSpend: 'Conversation spend' })
Object.assign(copy.zh, {
  editModels: '模型配置', signedOut: '未登录', signInHint: '请在 Prism Dock 启动时的登录窗口登录',
  preview: '视频预览',
})
Object.assign(copy.en, {
  editModels: 'Model configuration', signedOut: 'Signed out', signInHint: 'Sign in from the window shown when Prism Dock starts',
  preview: 'Video preview',
})
for (const lang of ['zh', 'en']) Object.assign(copy[lang], usageCopy(lang), petCopy[lang], activityCopy[lang])

const pendingImage = state => state === 'unknown' || state === 'upload-unknown'
function canCheckImage(view) {
  return !!(view?.batchId || view?.operationId) && (pendingImage(view.state) || view.recoverable === true ||
    Array.isArray(view.children) && view.children.some(child => pendingImage(child?.state)))
}

function bestImageView(progress, recovered, recorded) {
  // A recheck can publish a temporary empty/running batch. Preserve completed
  // siblings and prefer a newer completion over a stale historical snapshot.
  const candidates = [recovered, progress, recorded].filter(Boolean)
  const terminal = view => ['partial', 'failed', 'cancelled', 'uploaded', 'not-submitted'].includes(view.state) && !canCheckImage(view)
  const ranked = [...candidates].sort((a, b) => Number(b.state === 'succeeded') - Number(a.state === 'succeeded') ||
    (b.images?.length ?? 0) - (a.images?.length ?? 0) ||
    Number(terminal(b)) - Number(terminal(a)))
  if (!ranked.length) return
  const images = new Map()
  for (const view of ranked) for (const image of safeImages(view.images)) {
    const previous = images.get(image.assetId)
    // Persisted preview URLs belong to another process. Only a live broker may issue a new one.
    if (!previous || !previous.url && image.url) images.set(image.assetId, view === recorded ? { assetId: image.assetId } : image)
  }
  return { ...ranked[0], images: [...images.values()] }
}

function currency(value) {
  if (value == null) return '—'
  const [whole, fraction = ''] = value.split('.')
  return '¥' + whole + '.' + fraction.replace(/0+$/, '').padEnd(2, '0')
}

export function apply(ctx) {
  const api = window.myarthub
  let snapshot = { tasks: [] }
  const listeners = new Set(), openingPages = new Map()
  const localReads = new Map()
  const localReceipt = (sessionId, operationId) => {
    const key = JSON.stringify([snapshot.account?.id, sessionId, operationId])
    if (!localReads.has(key)) {
      const read = Promise.resolve().then(() => api.imageOperation(sessionId, operationId, { localOnly: true }))
        .finally(() => localReads.delete(key))
      localReads.set(key, read)
    }
    return localReads.get(key)
  }
  let drafts = createStudioDrafts()
  const update = value => {
    if (value.account?.id !== snapshot.account?.id) drafts = createStudioDrafts()
    snapshot = value
    for (const listener of listeners) listener()
  }
  const useNative = () => useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener) }, () => snapshot)
  installTokenMenu(ctx, api, useNative)
  installSoftwareUpdate(ctx, api?.softwareUpdate)
  ctx.effect(() => installPetAnchor(window, api, listeners, () => snapshot.pet), 'Prism Dock: composer pet anchor')
  const run = action => Promise.resolve().then(action).catch(error => update({ ...snapshot, notice: error.message, quietNotice: false }))
  const navigate = (path, assetId, sessionId) => {
    const key = JSON.stringify([path, assetId, sessionId])
    if (openingPages.has(key)) return openingPages.get(key)
    const pending = Promise.resolve().then(() => api.openBrowserPage(path, assetId, sessionId)).finally(() => openingPages.delete(key))
    openingPages.set(key, pending)
    return pending
  }
  ctx.effect(() => ctx.locale.register(namespace, copy), 'myarthub: localized distribution copy')
  const translate = ctx.locale.bind(namespace)
  ctx.slots.inject('settings.general.item',()=>ctx.slots.register({name:'settings.general.item',id:'myarthub-network',order:90,locale:namespace,
    inject:()=>({open:()=>api?.openNetworkSettings()})},({open,t})=>h('div',{className:'mah-account-note'},h('button',{type:'button',className:'mah-button',onClick:()=>{void run(open)}},t('network')))))
  ctx.effect(() => {
    if (!api) return
    let previous
    const sync = () => {
      const locale = ctx.locale.getSnapshot().active === 'zh' ? 'zh' : 'en'
      if (locale === previous) return
      previous = locale
      void run(() => api.setLocale(locale))
    }
    sync()
    return ctx.locale.subscribe(sync)
  }, 'myarthub: native dialog language')
  ctx.effect(() => { const style = document.createElement('style'); style.textContent = styles + '\n' + studioStyles + '\n' + usageStyles + '\n' + petStyles; document.head.append(style); return () => style.remove() }, 'myarthub: feature styles')
  ctx.effect(() => ctx.theme.overrideTokens('@myarthub/desktop-plugin', brandTokens), 'Prism Dock: workspace palette')
  ctx.effect(() => {
    let pending = true
    const unsubscribe = api?.onState(value => { pending = false; update(value) })
    void api?.state().then(value => { if (pending) update(value) }, () => {})
    return () => { pending = false; unsubscribe?.(); listeners.clear() }
  }, 'myarthub: native projections')

  function LocalMedia({file,label,note}) {
    const [info,setInfo]=useState({})
    useEffect(()=>{
      const url=URL.createObjectURL(file)
      const el=document.createElement('video')
      el.preload='metadata';el.muted=true
      el.onloadedmetadata=()=>{setInfo({seconds:el.duration});if(el.videoWidth)el.currentTime=0}
      el.onloadeddata=()=>{
        if(!el.videoWidth)return
        const c=document.createElement('canvas');c.width=96;c.height=54
        c.getContext('2d').drawImage(el,0,0,96,54)
        setInfo({seconds:el.duration,preview:c.toDataURL('image/jpeg')})
      }
      el.src=url
      return ()=>{el.onloadedmetadata=el.onloadeddata=null;el.removeAttribute('src');el.load();URL.revokeObjectURL(url)}
    },[file])
    return h('span',{className:'mah-media-tag',title:[file.name,note].filter(Boolean).join(' · ')},
      info.preview?h('img',{src:info.preview,width:32,height:18,alt:''}):null,
      label+(Number.isFinite(info.seconds)?' · '+info.seconds.toFixed(1)+'s':''))
  }
  function MediaDock({directory,input,conversation}){
    const {mediaModels}=useNative()
    const selection=useSyncExternalStore(fn=>directory.subscribe(fn),()=>directory.getSnapshot())?.current
    const draft=useSyncExternalStore(fn=>input.subscribe(fn),()=>input.getSnapshot())
    const model=mediaModels?.find(m=>m.id===selection?.model&&m.provider===selection?.provider)
    const files=conversation.resolveDraftAttachments(draft?.attachmentIds??[])
      .filter(a=>a.kind==='file' && mediaKind(a.file.name,a.file.type))
    const persistent=selection?.reasoningEffort==='persistent' && selection.provider==='myarthub-responses'
    if(!files.length&&!persistent)return null
    const restriction=astraDraftRestriction(model?.astraFiles,files)
    return h('span',{className:'mah-media-draft',role:'status'},
      persistent?h('span',{className:'mah-persistent-hint'},translate('media.persistent')):null,
      ...files.map(({id,file})=>{
        const kind=mediaKind(file.name,file.type)
        let label=translate('media.wait')
        if (model) label=translate(model[kind]?'media.'+kind:'media.unsupported')
        else if (mediaModels && selection) label=translate('media.unsupported')
        const video = model?.video && kind==='video'
        if(video) label+=' · '+translate(restriction?'media.local':'media.original')
        return h(LocalMedia,{key:id,file,label,note:video&&restriction?translate(restriction):null})
      }))
  }
  function PersistentStatus({task,zh}) {
    const [now,tick]=useState(Date.now)
    useEffect(()=>{const timer=setInterval(()=>tick(Date.now()),1000);return ()=>clearInterval(timer)},[])
    const seconds=Math.max(0,Math.ceil(((task.until??task.deadline)-now)/1000))
    const duration=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
      .map(x=>String(x).padStart(2,'0')).join(':')
    const label = task.until ? (zh?'◷ 等待中 · ':'◷ Waiting · ') : (zh?'◉ 持续执行中 · 剩余 ':'◉ Persistent · ')
    return h('span',{className:'mah-persistent',role:'timer'},label+duration+(task.until&&zh?' 后继续':''))
  }
  function BillingDock({ sessionId, t }) {
    const { account, persistentTasks } = useNative()
    const activeTask=persistentTasks?.find(item=>item.sessionId===sessionId)
    if (!account?.id || !sessionId) return null
    const zh = t('balance') === '余额'
    return h('span', { className: 'mah-billing-dock' },
      activeTask && h(PersistentStatus,{task:activeTask,zh}),
      h('button', { type:'button', onClick: () => run(() => navigate('/wallet')) }, zh ? '我的钱包' : 'Wallet'))
  }

  function Account({ t, useTheme }) {
    const current = useNative(), [open, setOpen] = useState(false)
    const nextTheme = useTheme(theme => theme.active.colorScheme) === 'dark' ? 'light' : 'dark'
    const name = current.account?.name || t('account')
    const items = [
      { type: 'label', id: 'account-name', text: name },
      ...(current.quietNotice ? [{ type:'label', id:'account-status', text:current.notice }] : []),
      ...(current.account ? [
        { type: 'label', id: 'config', text: `${t('version')} ${current.configVersion ?? '—'}` },
        { id: 'editModels', label: t('editModels') }, { id: 'models', label: t('models') },
        { id: 'recommended', label: t('recommended') },
      ] : []),
      { id: 'network', label: t('network') }, { id: 'theme', label: t(nextTheme) },
      ...(current.account ? [
        { type: 'separator', id: 'account-separator' }, { id: 'logout', label: t('logout'), danger: true },
      ] : []),
    ]
    function select(id) {
      setOpen(false)
      switch (id) {
        case 'editModels': return run(() => showModelEditor(api))
        case 'models': return run(() => api.updateModels())
        case 'recommended': return run(() => api.restoreOfficial())
        case 'network': return run(() => api.openNetworkSettings())
        case 'theme': return run(() => ctx.theme.setTheme(nextTheme))
        case 'logout': return run(() => api.logout())
      }
    }
    return h('div', { className: 'mah-account-group' }, h(Menu, {
      className: 'mah-account-menu', open, items, side: 'bottom', align: 'end', portal: true, autoFocus: true,
      onClose: () => setOpen(false), onSelect: select,
      anchor: h('button', {
        className: 'mah-account', type: 'button', 'aria-label': t('account'), 'aria-haspopup': 'menu',
        'aria-expanded': open, disabled: !api, onClick: () => setOpen(value => !value),
      }, h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, 'aria-hidden': true },
        h('circle', { cx: 12, cy: 8, r: 4 }), h('path', { d: 'M4 21v-1a8 6 0 0 1 16 0v1' })),
      h('span', { title: name }, name),
      current.account === null ? h('span', null, t('signedOut')) : null,
      h('span', { className: 'mah-account-more', 'aria-hidden': true }, '···')),
    }),
    current.account === null ? h('div', { className: 'mah-account-note' }, t('signInHint')) : null,
    current.mediaStatus ? h('div',{className:'mah-account-note',role:'status'},
      current.mediaStatus.preview?h('img',{src:current.mediaStatus.preview,alt:t('preview'),style:{maxWidth:'100%',borderRadius:8}}):null,
      h('div',null,current.mediaStatus.name),h('div',null,current.mediaStatus.message+' · '+Math.round(current.mediaStatus.seconds)+'s'+(current.mediaStatus.bytes?' · '+Math.ceil(current.mediaStatus.bytes/1024)+' KB':''))):null,
    current.notice && !current.quietNotice ? h('div', { className: 'mah-account-note', role: 'status' }, current.notice) : null)
  }

  const readUsage = api?.readUsage
  function UsagePanel({ t }) {
    const { account, usageRevision } = useNative()
    if (!account) return null
    return h(UsageView, { key:account.id, read:readUsage, revision:usageRevision,
      close:()=>ctx.layout.selectPanel(null), t:key=>t('usage.' + key) })
  }

  function StudioPanel({ kind }) {
    const { account, studioRevision, studioCatalogRevision } = useNative()
    return h(Studio, { key:JSON.stringify([account?.id,kind]), kind, drafts, call:api?.studio,
      revision:studioRevision, catalogRevision:studioCatalogRevision,
      open:next=>ctx.layout.selectPanel({image:'myarthub-images',video:'myarthub-videos',library:'myarthub-canvas'}[next]),
      close:()=>ctx.layout.selectPanel(null) })
  }

  function ImageCard({ phase, block, t, sessionId, callId }) {
    const current = useNative()
    const metadata = phase === 'result' ? imageMetadata(block) : null
    if (sessionId && metadata?.sessionId && sessionId !== metadata.sessionId) return h('p', null, t('image.failed'))
    const session = String(sessionId ?? metadata?.sessionId ?? '')
    const key = JSON.stringify([current.account?.id, session, callId, metadata?.batchId, metadata?.operationId, metadata?.taskId])
    return h(OwnedImageCard, { key, current, metadata, phase, block, t, session, callId })
  }

  function OwnedImageCard({ current, metadata, phase, block, t, session, callId }) {
    const [recovered, setRecovered] = useState(null), [failed, setFailed] = useState(false), [retry, setRetry] = useState(0), [now, setNow] = useState(Date.now())
    const [saveStates, setSaveStates] = useState({}), saving = useRef(new Set())
    const [checking, setChecking] = useState(false), request = useRef(0), busy = useRef(false)
    const taskId = metadata?.taskId, operationId = metadata?.batchId ?? metadata?.operationId
    const readId = metadata?.batchId ?? (metadata?.state ? operationId : undefined)
    useEffect(() => {
      if (!api || !session || !readId && !taskId) return
      const id = ++request.current
      const reading = readId ? localReceipt(session, readId) : api.imageTask(session, taskId, { localOnly: true })
      void reading.then(value => {
        if (id !== request.current) return
        if (!value || value.sessionId !== session || readId && value.operationId !== readId) throw new Error('missing receipt')
        setRecovered(value)
        setFailed(false)
      }).catch(() => { if (id === request.current) setFailed(true) })
      return () => { request.current++ }
    }, [session, taskId, readId, retry])
    const matching = (current.tasks ?? []).filter(task => task.sessionId === session && (operationId ? task.operationId === operationId || task.batchId === operationId : taskId ? task.taskId === taskId || task.children?.some(child => child.taskId === taskId) : task.callId === callId))
    const progress = matching.find(task => task.batchId === task.operationId || Array.isArray(task.children)) ?? matching[0]
    const view = bestImageView(progress, recovered, metadata)
    const error = failed && progress?.state !== 'succeeded' ? t('image.query.failed') : ''
    const check = async () => {
      if (busy.current) return
      const id = ++request.current, original = view.batchId ?? view.operationId
      busy.current = true
      setChecking(true)
      setFailed(false)
      try {
        const result = await api.imageOperation(session, original)
        if (id !== request.current) return
        if (!result || result.sessionId !== session || result.operationId !== original) throw new Error('missing receipt')
        setRecovered(result)
        setFailed(!!(canCheckImage(result) && (result.error || result.children?.some(child => child?.error && pendingImage(child.state)))))
      } catch {
        if (id === request.current) setFailed(true)
      } finally {
        busy.current = false
        setChecking(false)
      }
    }
    const active = view && !['succeeded', 'partial', 'failed', 'cancelled', 'unknown', 'upload-unknown', 'uploaded', 'not-submitted'].includes(view.state)
    useEffect(() => { if (!active) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [active])
    const images = safeImages(view?.images)
    const elapsed = Math.max(0, Math.floor((view?.elapsedMs ?? (view?.startedAt ? now - view.startedAt : metadata?.elapsedMs ?? 0)) / 1000))
    const save = async assetId => {
      const key = JSON.stringify([session, assetId])
      if (saving.current.has(key)) return
      saving.current.add(key)
      setSaveStates(states => ({ ...states, [key]: 'pending' }))
      try {
        const result = await api.saveImage(session, assetId)
        setSaveStates(states => ({ ...states, [key]: result.status }))
      } catch (error) {
        setSaveStates(states => ({ ...states, [key]: 'failed' }))
      } finally { saving.current.delete(key) }
    }
    return h('div', { className: 'mah-card', 'data-tool': 'myarthub_generate_image', role: active ? 'status' : undefined },
      h('strong', null, t(view?.state === 'succeeded' ? 'image.result' : phase === 'result' ? block.isError ? 'image.failed' : 'image.result' : 'image.pending')),
      view ? h('p', null, `${t('stage.' + (copy.zh['stage.' + view.state] ? view.state : 'unknown'))} · ${t(active ? 'waiting' : 'elapsed')} ${elapsed} ${t('seconds')}`) : h('p', null, error || t('image.saved')),
      ...images.map(image => {
        const state = saveStates[JSON.stringify([session, image.assetId])], pending = state === 'pending'
        const label = t(pending ? 'image.save.pending' : 'image.save')
        return h('div', { key: image.assetId }, image.url ? h(HistoryPreview, { key: image.url, url: image.url, alt: t('image.alt'), retry: t('image.retry') }) : h('p', null, t('image.preview.unavailable')),
          h('div', { className: 'mah-actions' },
            ...[['myarthub-videos', 'image.video'], ['myarthub-canvas', 'image.canvas']].map(([path, label]) => h('button', { key: path, className: 'mah-button', type: 'button', disabled: !api, onClick: () => { ctx.layout.selectPanel(path) } }, t(label))),
            h('button', { className: 'mah-button mah-icon-button', type: 'button', 'data-action': 'save-image', 'aria-label': label, title: label, 'aria-busy': pending, disabled: !api || pending, onClick: () => { void save(image.assetId) } }, h(IconDownloadOutlineRegular, { size: 16 }))),
          state && !pending ? h('p', { className: 'mah-save-feedback', role: state === 'failed' ? 'alert' : 'status' }, t('image.save.' + state)) : null)
      }),
      view?.notice ? h('p', { role: 'status' }, view.notice === IMAGE_BATCH_LIMIT_NOTICE ? t('image.limit') : view.notice) : null,
      canCheckImage(view) ? h('button', { className: 'mah-button', type: 'button', 'data-action': 'query-image-operation', disabled: !api || checking, 'aria-busy': checking, onClick: () => { void check() } }, t(view.state === 'upload-unknown' ? 'image.upload.retry' : 'image.retry')) : null,
      error && view ? h('p', { role: 'status' }, error) : null,
      error && (taskId || readId) && !canCheckImage(view) ? h('button', { className: 'mah-button', type: 'button', onClick: () => setRetry(retry + 1) }, t('image.retry')) : null)
  }

  function ReplyImageActions({ messageId, sessionId, useChat, t }) {
    const serialized = useChat(chat => JSON.stringify(replyImageGroups(chat, messageId, sessionId)))
    if (!api || serialized === '[]') return null
    return h(ReplyReceipts, { key: JSON.stringify([messageId, serialized]), groups: serialized, t })
  }

  function ReplyReceipts({ groups, t }) {
    const current = useNative()
    const [restored, setRestored] = useState(null)
    const account = current.account?.id
    useEffect(() => {
      let disposed = false
      const reads = JSON.parse(groups).filter(group => group.operationId)
        .map(group => localReceipt(group.sessionId, group.operationId).catch(() => null))
      if (reads.length) void Promise.all(reads).then(views => { if (!disposed) setRestored({ account, views }) })
      return () => { disposed = true }
    }, [groups, account])
    const images = replyDownloads(JSON.parse(groups), current.tasks, restored?.account === account ? restored?.views : undefined)
    if (!images.length) return null
    return h(ReplyDownloads, { key: JSON.stringify([account, images]), images, t })
  }

  function ReplyDownloads({ images, t }) {
    const [open, setOpen] = useState(false), [status, setStatus] = useState(null)
    const saving = useRef(false)
    const pending = status === 'pending', label = t(pending ? 'image.save.pending' : 'image.download')
    const save = async image => {
      if (saving.current) return
      saving.current = true
      setOpen(false)
      setStatus('pending')
      try {
        const result = await api.saveImage(image.sessionId, image.assetId)
        setStatus(result.status)
      } catch (error) {
        setStatus('failed')
      } finally { saving.current = false }
    }
    const anchor = h(Tooltip, { label, side: 'bottom' },
      h('button', { className: 'mah-reply-download', type: 'button', 'data-action': 'download-reply-image',
        'aria-label': label, title: label, 'aria-busy': pending, disabled: pending,
        ...(images.length > 1 ? { 'aria-haspopup': 'menu', 'aria-expanded': open } : {}),
        onClick: () => { if (images.length === 1) void save(images[0]); else setOpen(!open) },
      }, h(IconDownloadOutlineRegular, { size: 15 })))
    return h('span', { className: 'mah-reply-images' },
      images.length === 1 ? anchor : h(Menu, { open, anchor, side: 'top', portal: true, autoFocus: true,
        items: images.map((image, index) => ({ id: String(index), label: t('image.choice').replace('{number}', String(index + 1)) })),
        onClose: () => setOpen(false), onSelect: id => { void save(images[Number(id)]) },
      }),
      status && !pending ? h('span', { className: 'mah-reply-save-feedback', role: status === 'failed' ? 'alert' : 'status' }, t('image.save.' + status)) : null)
  }

  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock', id: 'myarthub-billing', order: 2, locale: namespace,
    inject: sessionId => ({sessionId}),
  }, BillingDock))
  // The new-session hero has no composer dock. The input overlay is mounted in both layouts.
  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name:'conversation.input.overlay',id:'myarthub-media',order:3,
    inject: sessionId => {
      const conversation=ctx.get?.('conversation')
      const input=conversation?.input?.shell?.(sessionId)?.state
      const directory=ctx.get?.('modelDirectories')?.directoryFor(sessionId)?.store
      return {sessionId,media:input&&directory?{directory,input,conversation}:undefined}
    },
  }, ({media})=>media?h(MediaDock,media):null))
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name' }, () => h('span', { className: 'mah-brand', 'data-sidebar-density': 'compact' }, 'Prism Dock')))
  function PrismMark({ size = 24 }) {
    return h('svg', { className:'pd-mark', width: size, height: size, viewBox: '0 0 48 48', 'aria-hidden': true },
      h('rect', { width: 48, height: 48, rx: 7, fill: '#f4efdf' }),
      h('path', { fill: '#201f1b', d: 'M5 37 17 9h9L14 37zm12 0L29 9h10L27 37zm14 0 8-18 4 18z' }))
  }
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark' }, PrismMark))
  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({ name: 'conversation.hero.brand.mark' }, PrismMark))
  installSettingsFooter(ctx.slots, namespace, Account)
  const settingsItem='settings.general.group.prism-dock.item'
  ctx.slots.inject(settingsItem, () => ctx.slots.register({
    name:settingsItem, id:'prism-activity', order:10, locale:namespace,
  }, function Activity({ t }) {
    const { account, points, statisticsEnabled } = useNative()
    if (!account || typeof statisticsEnabled !== 'boolean') return null
    return h(ActivitySettings, { key: account.id, points, enabled: statisticsEnabled, api, t })
  }))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name:'shell.overlay', id:'prism-checkin', order:90, locale:namespace,
  }, function DailyCheckin({ t }) {
    const { account, points } = useNative()
    return h(CheckinNotice, { key: account?.id, points, t })
  }))
  ctx.slots.inject(settingsItem,()=>ctx.slots.register({
    name:settingsItem, id:'prism-companion', order:20, locale:namespace,
  },function Companion({t}) {
    const {pet}=useNative()
    return h(PetSettings,{pet,t,apply:api?.desktopPet})
  }))
  ctx.effect(()=>{
    if (!api?.setDialogScheme) return
    let previous
    const sync=()=>{
      const scheme=ctx.theme.getTheme().active.colorScheme
      if (scheme === previous) return
      previous=scheme
      void run(()=>api.setDialogScheme(scheme))
    }
    sync()
    return ctx.on('theme/change',sync)
  },'Prism Dock: native review palette')
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name:'sidebar.panellist', id:'prism-usage', order:-10, label:()=>translate('usage.nav'), locale:namespace,
  }, UsageIcon))
  ctx.slots.inject('main', () => ctx.slots.register({ name:'main', key:'prism-usage', locale:namespace }, UsagePanel))
  for (const [key, kind, label] of [['myarthub-images','image','images'],['myarthub-videos','video','videos'],['myarthub-canvas','library','canvas']]) {
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: key, label: () => translate(label), order: 11, locale: namespace }, () => h(StudioIcon, { kind })))
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key, locale: namespace }, () => h(StudioPanel, { kind })))
  }
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'myarthub_generate_image', locale: namespace }, ImageCard))
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions', id: 'myarthub-image-download', order: 20, locale: namespace,
  }, ReplyImageActions))
}
