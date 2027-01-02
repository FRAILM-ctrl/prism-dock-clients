/** A DSH grid is data, never a plugin entry point. No user paths are exposed to either renderer. */
import { lstat, open, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { openPromise } from 'yauzl'
import { actionEntry } from './pet-actions.mjs'
import { mergeActions, readLibrary, stageLibrary } from './pet-library.mjs'

const rowNames = ['idle','running-right','running-left','waving','jumping','failed','waiting','running','review']
const headerLimit = 16384
const pngLimit = 80 * 1024 ** 2
const valid = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max
const integer = n => Number.isSafeInteger(n) && Math.abs(n) < 100000
const invalid = () => new Error('Invalid DSH grid')
export const petSizes = Object.freeze({ small: 88, medium: 124, large: 168 })

/** Clamp the whole pet to a work area, including displays to the left of the primary one. */
export function petBounds(area, size, point) {
  const width = Math.min(petSizes[size], area.width, area.height)
  const at = (start, length, preferred) => Math.round(Math.max(start,
    Math.min(start + length - width, preferred ?? start + length - width - 24)))
  return { width, height:width, x:at(area.x,area.width,point?.x), y:at(area.y,area.height,point?.y) }
}

function preferences(value = {}) {
  const position = value?.position
  const installed = value?.installed === true
  const appearance = ['blue-fat-fish','png'].includes(value?.appearance) ? value.appearance : 'grid'
  return {
    // installed tracks a user library. The bundled companion needs no local copy.
    enabled:value?.enabled === true, paused:value?.paused === true,
    size:typeof value?.size === 'string' && Object.hasOwn(petSizes,value.size) ? value.size : 'medium',
    ...(integer(position?.x) && integer(position?.y) ? {position:{x:position.x,y:position.y}} : {}),
    ...(value?.mode==='roam' || value?.mode==='composer' ? {mode:value.mode}:{}),
    installed, ...(installed ? {appearance} : {}),
  }
}

async function bytes(path, limit) {
  const item = await lstat(path)
  if (!item.isFile() || !valid(item.size,limit)) throw invalid()
  const file = await open(path,'r')
  try {
    const stat = await file.stat()
    if (item.dev !== stat.dev || item.ino !== stat.ino || item.size !== stat.size) throw invalid()
    const data = Buffer.alloc(stat.size)
    let total = 0
    while (total < data.length) {
      const { bytesRead } = await file.read(data,total,data.length-total)
      if (!bytesRead) throw invalid()
      total += bytesRead
    }
    return data
  } finally { await file.close() }
}

async function replace(path, data) {
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp,'wx',0o600)
  try {
    try { await file.writeFile(data) } finally { await file.close() }
    await rename(temp,path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

/** Accept the variable-height rows in dsh-blue-fat-fish-pet. Read only allowlisted grid fields; never interpret plugin code or custom image paths. */
export function readGrid(manifest, png, bundled=false) {
  const data = JSON.parse(manifest.toString().replace(/^\uFEFF/,''))
  if (data?.format !== 'dsh-grid-v1' || data.image !== 'atlas.png' || !data.actions?.idle ||
      Object.keys(data.actions).some(key=>!rowNames.includes(key)) ||
      !valid(data.columns,256)) throw invalid()
  if (bundled && Object.keys(data).some(key=>!['format','id','image','columns','cellWidth','cellHeight','actions'].includes(key))) throw invalid()
  const {width,height}=imageSize(png)
  if (!valid(width,32767) || !valid(height,4096) || width*height > 48000000) throw invalid()
  const rows = {}
  let y=0
  for (const name of rowNames) {
    const action = data.actions[name]
    if (!action) continue
    if (bundled && Object.keys(action).some(key=>!['frames','durationMs','cellWidth','cellHeight'].includes(key))) throw invalid()
    const w=action.cellWidth ?? data.cellWidth, h=action.cellHeight ?? data.cellHeight
    const { frames, durationMs }=action
    if (!valid(w,512) || !valid(h,512) || !valid(frames,data.columns) || !valid(durationMs,5000) ||
        w*frames > width || y+h > height) throw invalid()
    rows[name]={ w,h,frames,ms:Math.max(20,durationMs),y }
    y+=h
  }
  if (y!==height) throw invalid()
  return {rows,png,appearance:data.id==='blue-fat-fish'?'blue-fat-fish':'grid'}
}

function imageSize(png) {
  if (png.length<33 || png.length>pngLimit ||
      png.subarray(0,16).toString('hex')!=='89504e470d0a1a0a0000000d49484452') throw invalid()
  return {width:png.readUInt32BE(16),height:png.readUInt32BE(20)}
}

function portrait(png) {
  const {width:w,height:h}=imageSize(png)
  if (!valid(w,4096) || !valid(h,4096)) throw invalid()
  return {appearance:'png',png,rows:{idle:{w,h,frames:1,y:0,ms:1000}}}
}

async function member(archive,entry,limit) {
  const mode=(entry.externalFileAttributes>>>16)&0xf000
  if (!valid(entry.uncompressedSize,limit) || (mode && mode!==0x8000) || entry.isEncrypted()) throw invalid()
  const result=Buffer.alloc(entry.uncompressedSize)
  let index=0
  const stream=await archive.openReadStreamPromise(entry)
  for await (const chunk of stream) {
    if (index+chunk.length>result.length) throw invalid()
    chunk.copy(result,index)
    index+=chunk.length
  }
  if (index!==result.length || crc32(result)!==entry.crc32) throw invalid()
  return result
}

// Read directory metadata from disk, not the whole ZIP. Keep only selected
// actions, ignoring installer scripts, previews, configuration and siblings.
async function readBundle(path,archives) {
  const file=await lstat(path)
  if (!file.isFile() || !valid(file.size,1024**3)) throw invalid()
  const archive=await openPromise(path,{autoClose:false,strictFileNames:true,validateEntrySizes:true})
  archives.push(archive)
  return readPetArchive(archive)
}

/**
 * @param {object} archive Caller-owned open ZIP.
 * @param {Function} [checkEntry] Extra restrictions for the bundled data-only ZIP.
 * @returns {Promise<object>} Grid and action readers. A verified reopen can supply a fresh ZIP for playback.
 */
export async function readPetArchive(archive,checkEntry) {
  if (archive.entryCount>4096) throw invalid()
  const entries=new Map(), actions=new Map()
  for await (const entry of archive.eachEntry()) {
    const name=entry.fileName
    if (name.length>1024 || /[\u0000-\u001f:]/.test(name)) throw invalid()
    if (checkEntry) await checkEntry(entry)
    if (name.startsWith('__MACOSX/')) continue
    if (/(?:^|\/)(?:pet\.json|atlas\.png)$/.test(name)) {
      if (entries.has(name)) throw invalid()
      entries.set(name,entry)
      continue
    }
    const match=actionEntry(name)
    if (!match) continue
    const {key,kind,index,ms}=match
    if (!actions.has(key)) {
      const items=[]
      const limit=(kind==='frames'?4:20)*1024**2
      actions.set(key,{kind,ms,items,async read(source=archive){
        const result=[]
        for (const target of items) result.push(await member(source,target,limit))
        return result
      }})
    }
    const record=actions.get(key)
    if (record.kind!==kind || index>=128 || record.items[index]) throw invalid()
    record.items[index]=entry
  }
  for (const {items} of actions.values()) {
    if (items.includes(undefined) ||
        items.reduce((sum,item)=>sum+item.uncompressedSize,0)>32*1024**2) throw invalid()
  }
  const candidates=[...entries.keys()].filter(name=>name.endsWith('pet.json'))
  const preferred=candidates.filter(name=>/(?:^|\/)blue-fat-fish\/pet\.json$/.test(name))
  const matches=preferred.length?preferred:candidates
  if (!matches.length && actions.size) return {actions}
  if (matches.length!==1) throw invalid()
  const name=matches[0]
  const image=entries.get(name.slice(0,-8)+'atlas.png')
  if (!image) throw invalid()
  const manifest=await member(archive,entries.get(name),headerLimit)
  return {...readGrid(manifest,await member(archive,image,pngLimit),!!checkEntry),actions}
}

function encodeGrid({appearance,rows,png}) {
  const actions=Object.fromEntries(Object.entries(rows).map(([name,r]) =>
    [name,{cellWidth:r.w,cellHeight:r.h,frames:r.frames,durationMs:r.ms}]))
  const manifest=appearance==='png'?{format:'portrait'}:
    {format:'dsh-grid-v1',id:appearance,image:'atlas.png',columns:256,actions}
  return Buffer.concat([Buffer.from(JSON.stringify(manifest)+'\n'),png])
}

function decodeGrid(body) {
  const end=body.indexOf(10)
  if (end<=0 || end>headerLimit) throw invalid()
  const header=body.subarray(0,end), png=body.subarray(end+1)
  return JSON.parse(header).format==='portrait' ? portrait(png) : readGrid(header,png)
}

async function selectedPack(path,archives) {
  if (typeof path!=='string' || /^[\\/]{2}/.test(path)) throw invalid()
  const name=basename(path).toLowerCase()
  if (name.endsWith('.zip')) return readBundle(path,archives)
  if (name.endsWith('.png')) return portrait(await bytes(path,pngLimit))
  if (name!=='pet.json') throw invalid()
  const manifest=await bytes(path,headerLimit)
  return readGrid(manifest,await bytes(join(dirname(path),'atlas.png'),pngLimit))
}

/** Scope preferences and the imported data-only library to the current account. */
export function petStore(directory) {
  const file = join(directory,'desktop-pet-v1.json')
  const atlas = join(directory,'desktop-pet-v1.grid')
  const read=async()=>await readLibrary(atlas,decodeGrid) ?? decodeGrid(await bytes(atlas,pngLimit+headerLimit))
  return {
    async load() {
      try { return preferences(JSON.parse(await bytes(file,headerLimit))) }
      catch (error) { if (error.code !== 'ENOENT') throw error; return preferences() }
    },
    save: value => replace(file,JSON.stringify(preferences(value))),
    async prepare(input,append=false,base) {
      const paths=[...new Set(Array.isArray(input)?input:[input])]
      if (!valid(paths.length,6)) throw invalid()
      const archives=[], actions=new Map()
      let grid
      const add=pack=>{
        if (pack.actions) mergeActions(actions,pack.actions)
        if (pack.rows) {
          if (pack.appearance==='png' && (append || paths.length>1)) throw invalid()
          grid={png:pack.png,rows:pack.rows,appearance:pack.appearance}
        }
      }
      try {
        if (append) add(base ?? await read())
        for (const path of paths) add(await selectedPack(path,archives))
        if (!actions.size && grid) return grid
        return await stageLibrary(atlas,grid,actions,encodeGrid)
      } finally { for (const zip of archives) zip.close() }
    },
    async install(pack) {
      if (pack.commit) await pack.commit()
      else await replace(atlas,encodeGrid(pack))
    },
    read,
  }
}
