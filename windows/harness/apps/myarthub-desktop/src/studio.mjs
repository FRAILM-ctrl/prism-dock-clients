import { mkdir, readFile, writeFile, readdir, copyFile, rename, stat, unlink } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { catalogModelId } from './inference-route.mjs'
import { siteVideoRoute, studioFields, studioOptions, supportsEdit, referenceBytes } from './studio-options.mjs'
import { mediaUsage } from './usage-meter.mjs'
import { reportUsage } from './usage-observer.mjs'

const mediaKinds = new Set(['image', 'video'])
const validId = /^[0-9a-f-]{36}$/
const contentLimit = 128 * 1024 * 1024
const pendingStates = ['queued','pending','processing','in_progress','running','submitted','waiting','in_queue','in-progress','generating','executing']
const extensions = { 'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'video/mp4':'mp4', 'video/webm':'webm' }
const percent = value => {
  if (typeof value === 'string' && /^\d{1,3}(?:\.\d+)?%?$/.test(value)) value = Number(value.replace('%',''))
  if (Number.isFinite(value) && value >= 0 && value <= 100) return Math.floor(value)
}
const denied = '请刷新模型列表后重新选择当前账号可用的模型。'

/** @param {object} payload Key-scoped catalog. @returns {object} Authorized media routes and their controls. */
export function studioCatalog(payload) {
  if (!Array.isArray(payload?.data) || payload.error || payload.success === false) throw new Error('未能读取创作模型。')
  const ids = { image:new Map(), video:new Map() }
  for (const row of payload.data) {
    const id = row?.id
    // Chinese media IDs still use the same restricted ASCII route suffix as text IDs.
    if (typeof id !== 'string' || id.length > 191) continue
    const base = id.split('@', 1)[0]
    const normalized = base.replace(/\p{Script=Han}/gu, 'x').replace(/(?<=\S) · (?=\S)|(?<=\S) (?=\S)/gu, '-')
    if (!catalogModelId.test(normalized + id.slice(base.length))) continue
    const types = row.supported_endpoint_types
    if (!Array.isArray(types)) continue
    if (types.includes('image-generation') && (!ids.image.has(id) || row.image_profile != null)) ids.image.set(id, row)
    if ((types.includes('openai-video') || (types.includes('openai') && (siteVideoRoute(id)
      || (id.endsWith('@video') && Array.isArray(row.video_profile?.fields) && row.video_profile.fields.includes('prompt')))))
      && (!ids.video.has(id) || row.video_profile != null)) ids.video.set(id, row)
  }
  const models = kind => [...ids[kind]].map(([id, row]) => ({
    id, fields:studioFields(kind, row), ...(kind === 'image' && supportsEdit(row) ? { edit:true } : {}),
  }))
  return { image:models('image'), video:models('video') }
}

async function bytes(response, limit) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('无法读取结果或文件过大。')
  }
  const parts = []
  let size = 0
  for await (const part of response.body) {
    size += part.byteLength
    if (size > limit) throw new Error('结果文件过大。')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

// Use the desktop's existing decoder, never a provider MIME hint or a filename.
// Load it before submitting an image request so an unavailable codec cannot cost a generation.
function imageDecoder() {
  const manifest = process.resourcesPath && !process.defaultApp
    ? join(process.resourcesPath, 'app.asar.unpacked', 'dsh', 'package.json')
    : new URL('../../desktop/package.json', import.meta.url)
  try { return createRequire(manifest)('sharp') }
  catch { throw new Error('无法加载图片解码器，未提交生成请求。') }
}

// libpng can finish decoding pixels without reading the final IEND chunk.
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')
function detect(data, kind) {
  if (kind === 'image') {
    if (data.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && data.includes(pngEnd)) return 'image/png'
    if (data.subarray(0,3).toString('hex') === 'ffd8ff') return 'image/jpeg'
    if (data.toString('ascii',0,4) === 'RIFF' && data.toString('ascii',8,12) === 'WEBP') return 'image/webp'
  } else {
    if (data.toString('ascii',4,8) === 'ftyp') return 'video/mp4'
    if (data.subarray(0,4).toString('hex') === '1a45dfa3') return 'video/webm'
  }
  throw new Error('结果格式不受支持。')
}

/** Each workspace service owns one account directory and its active request lifetime. */
export function createStudio({ directory, request, confirm, saveAs, download, origin, signal, onChange, onModels, recordUsage }) {
  const root = join(directory,'studio-v1')
  let catalog, loading, sharp, reference, submitting = false, preparing = false
  const thumbs = new Map()
  signal.addEventListener('abort', () => { reference = undefined; thumbs.clear() }, { once:true })
  const running = new Set()
  const file = (id, suffix) => join(root, id + '.' + suffix)
  const assetFile = (id, ext, index) => file(id, index === 0 ? ext : index + '.' + ext)
  const alive = () => signal.throwIfAborted()
  function seed(payload) {
    const next = studioCatalog(payload)
    if (JSON.stringify(next) === JSON.stringify(catalog)) return
    const notify = !!catalog
    catalog = next
    if (notify) onModels?.()
  }
  async function models(refresh) {
    if (catalog && !refresh) return catalog
    if (!loading) loading = (async () => {
      const res = await request('/v1/models')
      const data = JSON.parse((await bytes(res,8*1024*1024)).toString())
      alive(); seed(data); return catalog
    })().finally(() => { loading = undefined })
    return loading
  }
  async function record(item, notify = true) {
    const temp = file(randomUUID(),'part')
    try {
      await mkdir(root,{recursive:true})
      await writeFile(temp,JSON.stringify(item),{flag:'wx',mode:0o600})
      // Windows can hold the previous receipt briefly while the library is reading it.
      // Only retry the atomic file replacement, never the operation that produced it.
      for (let attempt=0; ; attempt++) {
        try { await rename(temp,file(item.id,'json')); break }
        catch (error) {
          if (attempt>=6 || !['EBUSY','EACCES','EPERM'].includes(error.code)) throw error
          await wait(20 * 2 ** attempt)
        }
      }
    } catch (error) {
      if (error.code !== 'EEXIST') await unlink(temp).catch(()=>{})
      throw new Error('无法保存本机创作记录，请检查磁盘空间和目录权限。')
    }
    if (notify) onChange?.()
  }
  async function entry(id) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('素材不存在。')
    const item = JSON.parse(await readFile(file(id,'json'),'utf8'))
    if (item.id !== id || !mediaKinds.has(item.kind) || typeof item.model !== 'string' || typeof item.prompt !== 'string'
      || (item.task && (typeof item.task !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(item.task)))) throw new Error('素材记录不完整。')
    // Legacy receipts have no options. A damaged summary must not hide a saved file.
    if (item.options != null && (typeof item.options !== 'object' || Array.isArray(item.options)
      || Object.values(item.options).some(v => typeof v !== 'number' && typeof v !== 'string'))) delete item.options
    if (item.assets !== undefined && (!Array.isArray(item.assets) || item.assets.length > 4 ||
      item.assets.some(mime => typeof mime !== 'string' || !Object.hasOwn(extensions,mime)))) throw new Error('素材格式无效。')
    if (item.status === 'sending' && !running.has(id)) item.status = item.assets?.length ? 'partial' : item.task ? 'pending' : 'unknown'
    if (['done','partial'].includes(item.status) && !item.assets?.length) {
      if (typeof item.mime !== 'string' || !Object.hasOwn(extensions,item.mime)) throw new Error('素材格式无效。')
      item.assets = [item.mime]
    }
    return item
  }
  async function library() {
    const names = await readdir(root).catch(e => { if(e.code==='ENOENT')return [];throw e })
    const rows = [], receipts = names.filter(name => name.endsWith('.json'))
    // Bounded parallel reads keep a large library responsive without exhausting handles.
    for (let i = 0; i < receipts.length; i += 8) {
      alive()
      const group = await Promise.allSettled(receipts.slice(i,i+8).map(name => entry(name.slice(0,-5))))
      for (const r of group) if (r.status === 'fulfilled') rows.push(r.value)
    }
    return rows.sort((a,b)=>b.time-a.time || a.id.localeCompare(b.id))
  }
  // Only decoded, orientation-corrected pixels leave the machine after review.
  // The renderer receives a small preview and handle, never a path or an upload URL.
  async function prepareReference(raw) {
    if (preparing || submitting) throw new Error('请等待当前操作结束后再选择参考图。')
    if (!(raw instanceof Uint8Array) || !raw.length || raw.byteLength > referenceBytes) throw new Error('参考图不能超过 12 MiB。')
    sharp ??= imageDecoder()
    preparing = true
    try {
      const data = Buffer.from(raw)
      detect(data, 'image')
      const image = sharp(data,{failOn:'warning',limitInputPixels:16_000_000})
      const { format, pages = 1 } = await image.metadata()
      if (!['png','jpeg','webp'].includes(format) || pages !== 1) throw new Error()
      const {data:png,info} = await image.rotate().png().toBuffer({resolveWithObject:true})
      if (png.length > referenceBytes) throw new Error()
      const thumb = await sharp(png).resize(256,256,{fit:'inside',withoutEnlargement:true}).png().toBuffer()
      alive()
      const preview = {key:randomUUID(), thumb:'data:image/png;base64,' + thumb.toString('base64'),width:info.width,height:info.height}
      reference = { preview, png }
      return preview
    } catch {
      throw new Error('请使用完整的静态 PNG、JPEG 或 WebP，最多 1600 万像素，转为 PNG 后不超过 12 MiB。')
    } finally { preparing = false }
  }
  async function thumbnail(id, index, from) {
    const {size,mtimeMs} = await stat(from)
    if (size > contentLimit) throw new Error('原图过大，无法生成缩略图。')
    const key = [id,index,mtimeMs,size].join(':')
    if (thumbs.has(key)) return thumbs.get(key)
    sharp ??= imageDecoder()
    const data = await sharp(from,{limitInputPixels:64_000_000}).rotate()
      .resize(224,224,{fit:'inside',withoutEnlargement:true}).webp({quality:78}).toBuffer()
    alive()
    if (thumbs.size >= 48) thumbs.delete(thumbs.keys().next().value)
    const result = {mime:'image/webp',data}
    thumbs.set(key,result)
    return result
  }
  async function readAsset(item, body, state) {
    if (item.task && pendingStates.includes(state)) return null
    if (typeof body?.b64_json === 'string') return Buffer.from(body.b64_json,'base64')
    const link = body?.url ?? body?.video_url ?? body?.output?.url
    if (typeof link === 'string' && link) {
      const url = new URL(link, origin)
      if (url.protocol!=='https:' || url.username || url.password) throw new Error('生成结果地址不可用。')
      const options = {signal:AbortSignal.any([signal,AbortSignal.timeout(180000)]),redirect:'error',credentials:'omit'}
      const content = item.task && '/v1/videos/' + encodeURIComponent(item.task) + '/content'
      if (content && url.origin === origin && url.pathname === content) {
        return bytes(await request(content,options),contentLimit)
      }
      try {
        return bytes(await download(url.href,options),contentLimit)
      } catch (err) {
        // An upstream may give us its private CDN address. Never open it directly
        // or repeat the paid POST: ask our own authenticated content endpoint.
        if (!content || err?.code !== 'UNSUPPORTED_ASSET_ORIGIN') throw err
        return bytes(await request(content,options),contentLimit)
      }
    }
    if (item.task && ['completed','success','succeeded','done'].includes(state)) {
      return bytes(await request('/v1/videos/'+encodeURIComponent(item.task)+'/content',{signal:AbortSignal.timeout(180000)}),contentLimit)
    }
    if (item.task && !state) return null
    throw new Error('接口没有返回可读取的素材。')
  }
  async function settle(item, response, metrics) {
    let parts, state
    const type = response.headers.get('content-type') ?? ''
    if (/^(image|video)\//.test(type)) parts = [await bytes(response,contentLimit)]
    else {
      const result = JSON.parse((await bytes(response,64*1024*1024)).toString())
      parts = Array.isArray(result.data) ? result.data : [result.data ?? result]
      const body = parts[0]
      const statusOwner = item.kind === 'video' && body?.status != null ? body : result
      state = String(statusOwner.status ?? '').toLowerCase()
      // A nested output can have its own asset ID. Match the ID on the task status.
      const taskId = result.task_id ?? body?.task_id ?? statusOwner.id
      const failed = ['failed','error','cancelled','canceled','expired'].includes(state)
      const rejected = result.error || result.success === false
      if (item.task && ((taskId != null && taskId !== item.task) || (rejected && !failed))) {
        throw new Error('无法确认原视频任务的状态。')
      }
      if (recordUsage && result.usage) Object.assign(metrics, mediaUsage(result.usage))
      if (item.kind === 'video') {
        const progress = percent(statusOwner.progress ?? body?.progress ?? result.progress)
        if (progress !== undefined) item.progress = progress
        item.checkedAt = Date.now()
      }
      if (rejected || failed) {
        item.status = 'failed'; await record(item);return item
      }
      const id = taskId ?? body?.id ?? result.id
      if (item.kind==='video' && !item.task && typeof id==='string' && /^[A-Za-z0-9._:-]{1,256}$/.test(id) && !['.','..'].includes(id)) {
        item.task = id; item.status='pending';await record(item)
      }
      if (!parts.length && item.task) parts = [result]
      if (parts.length===1 && result.url && !body?.url && !body?.video_url && !body?.output?.url) parts = [{...body,url:result.url}]
    }
    item.assets = []
    for (const part of parts.slice(0, item.kind === 'image' ? 4 : 1)) {
      alive()
      try {
        const data = Buffer.isBuffer(part) ? part : await readAsset(item, part, state)
        alive()
        if (data === null) { item.status='pending'; await record(item); return item }
        const mime = detect(data,item.kind)
        if (item.kind === 'image') {
          // Decode all rows into a small throwaway raster. Only the original bytes enter the library.
          await sharp(data, { failOn: 'warning', limitInputPixels: 64_000_000, animated: true })
            .resize(1, 1, { fit: 'fill' }).raw().toBuffer()
          alive()
        }
        await writeFile(assetFile(item.id,extensions[mime],item.assets.length),data,{mode:0o600})
        item.assets.push(mime)
      } catch (error) {
        if (item.kind !== 'image' || parts.length === 1) throw error
        continue // A broken output must not discard the other images or trigger a new POST.
      }
      // Checkpoint each image, but do not reload the entire library between images.
      if (parts.length > 1) await record(item, false)
    }
    if (!item.assets.length) throw new Error('未收到有效素材。')
    item.mime = item.assets[0]
    if (item.kind === 'video') item.progress = 100
    const expected = item.options?.n ?? 1
    item.status = item.kind==='image' && (item.assets.length !== expected || parts.length !== expected) ? 'partial' : 'done'
    await record(item); return item
  }
  async function perform(item, dispatch) {
    if (running.has(item.id)) throw new Error('任务正在处理。')
    running.add(item.id)
    const metrics = { id: item.id, at: item.time, kind: item.kind, model: item.model,
      update: item.status !== 'sending', http: null }
    let started = false
    try {
      alive();await record(item);alive()
      started = true
      const response = await dispatch()
      metrics.http = response.status
      return await settle(item,response,metrics)
    } catch (error) {
      if (!started) throw error
      if (Number.isInteger(error.status)) metrics.http = error.status
      item.status = item.assets?.length ? 'partial' : item.task ? 'pending' : 'unknown'
      try { await record(item) }
      catch { throw new Error('任务已提交，但无法保存本机记录。请先核对站点任务或账单，避免重复生成。') }
      throw new Error(item.task ? '暂时无法读取结果，已保留任务。可稍后查询。' : '结果未确认，请核实站点任务或账单，避免重复生成。')
    } finally {
      running.delete(item.id)
      if (started && recordUsage) {
        // A task poll updates the original submission; downloads and retries of
        // status checks are never additional generation requests.
        const states = { done: 'ok', pending: 'pending', failed: 'failed', partial: 'incomplete' }
        const status = states[item.status] ?? (metrics.http >= 400 ? 'failed' : 'incomplete')
        void reportUsage(recordUsage, () => ({ ...metrics, status, elapsedMs: Math.max(0, Date.now() - item.time) }))
      }
    }
  }
  async function submit(input) {
    if (submitting) throw new Error('已有创作任务正在提交。')
    const { kind, model } = input
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
    const selected = mediaKinds.has(kind) && catalog?.[kind].find(row => row.id === model)
    if (!selected) throw new Error(denied)
    if (!prompt || prompt.length > 6000) throw new Error('请输入 1 至 6000 字的创作内容。')
    const options = studioOptions(selected.fields, input.options)
    if (kind === 'image') sharp ??= imageDecoder()
    const editing = input.reference != null
    const active = editing && reference
    if (preparing || (editing && (!selected.edit || !active || active.preview.key !== input.reference))) {
      throw new Error('请重新选择当前模型支持的参考图。')
    }
    submitting = true
    try {
      const draft = {kind,model,prompt,options}
      if (active) draft.reference = active.preview
      if (!await confirm(draft,input.scheme)) return {status:'cancelled'}
      alive()
      // Background catalog refresh can recreate the same row while the user reviews it.
      const row = catalog?.[kind].find(r => r.id === model)
      if (!row || (editing && (!row.edit || reference !== active))) throw new Error(denied)
      if (JSON.stringify(studioOptions(row.fields, options)) !== JSON.stringify(options)) throw new Error(denied)
      const item = { id:randomUUID(), kind, model, prompt, options, time:Date.now(), status:'sending' }
      let path = kind === 'image' ? '/v1/images/generations' : '/v1/videos'
      const fields = {model,prompt,...options}
      let body = JSON.stringify(fields)
      if (active) {
        item.usedReference = true
        path = '/v1/images/edits'
        body = new FormData()
        for (const [key,value] of Object.entries(fields)) body.append(key,String(value))
        body.append('image',new Blob([active.png],{type:'image/png'}),'input.png')
      }
      return await perform(item, () => request(path,{method:'POST',body,signal:AbortSignal.timeout(1200000)}))
    } finally { submitting = false }
  }
  async function action(input) {
    alive()
    if (input?.operation==='reference') return prepareReference(input.data)
    if (input?.operation==='release-reference') {
      if (reference && input.key === reference.preview.key) reference = undefined
      return {}
    }
    if (input?.operation==='models') return models(input.refresh===true)
    if (input?.operation==='library') return library()
    if (input?.operation==='generate') return submit(input)
    const item = await entry(input?.id)
    if (input.operation==='check' && item.kind === 'video' && item.task && item.status==='pending' && !['.','..'].includes(item.task)) {
      return perform(item,()=>request('/v1/videos/'+encodeURIComponent(item.task)))
    }
    if (!['done','partial'].includes(item.status)) throw new Error('素材尚不可用。')
    const index = input.index ?? 0, assets = item.assets ?? [item.mime]
    if (!Number.isInteger(index) || index < 0 || index >= assets.length) throw new Error('素材序号无效。')
    const mime = assets[index], ext = extensions[mime], from = assetFile(item.id,ext,index)
    if (item.kind === 'image' && mime.startsWith('image/')) {
      if (input.operation === 'thumbnail') return thumbnail(item.id,index,from)
      if (input.operation === 'use-reference') {
        if ((await stat(from)).size > referenceBytes) throw new Error('参考图不能超过 12 MiB。')
        return prepareReference(await readFile(from))
      }
    }
    if (input.operation==='preview') {
      if ((await stat(from)).size>contentLimit) throw new Error('文件过大，请另存后查看。')
      return { mime, data:await readFile(from) }
    }
    if (input.operation==='save') {
      const dest = await saveAs('Prism-Dock-'+item.id+(assets.length>1?'-'+(index+1):'')+'.'+ext)
      alive();if (dest) await copyFile(from,dest)
      return {saved:!!dest}
    }
    throw new Error('不支持的素材操作。')
  }
  return { action, seed, hasActiveTask: () => submitting || running.size > 0 }
}
