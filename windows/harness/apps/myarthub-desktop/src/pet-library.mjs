import { open, rename, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { validPose } from './pet-actions.mjs'

// Local cache: signature, unique media blocks, JSON index, index byte length.
// No ZIP filenames, executable entries, external links or model/session data.
const magic=Buffer.from('PDPET2\n')
const MiB=1024**2
const limits={frames:4*MiB,video:20*MiB,grid:81*MiB}
const budget=640*MiB
const bad=()=>new Error('Invalid companion library')
const hash=data=>createHash('sha256').update(data).digest('hex')
const valid=(n,max)=>Number.isSafeInteger(n) && n>0 && n<=max

export function mergeActions(target,incoming) {
  for (const [key,item] of incoming) {
    // Prefer a dedicated clip to a sequence. A new version can replace the
    // old one without retaining two copies in the picker. Grid wins at build.
    if (item.kind==='video' || target.get(key)?.kind!=='video') target.set(key,item)
  }
}

/**
 * @param {string} kind Media kind from the companion index.
 * @param {Buffer} data One decompressed block from a library or bundled ZIP.
 */
export function validatePetMedia(kind,data) {
  if (!valid(data.length,limits[kind])) throw bad()
  if (kind==='frames') {
    if (data.length<33 || data.subarray(0,16).toString('hex')!=='89504e470d0a1a0a0000000d49484452' ||
      !valid(data.readUInt32BE(16),2048) || !valid(data.readUInt32BE(20),2048)) throw bad()
  } else if (kind==='video') {
    if (data.readUInt32BE(0)!==0x1a45dfa3 ||
        !data.subarray(4,256).includes(Buffer.from('4282847765626d','hex'))) throw bad()
  }
}

async function readBlock(file,start,length) {
  const bytes=Buffer.alloc(length)
  let done=0
  while (done<length) {
    const {bytesRead}=await file.read(bytes,done,length-done,start+done)
    if (!bytesRead) throw bad()
    done+=bytesRead
  }
  return bytes
}

function fromIndex(path,index,end) {
  const {poses,blocks}=index
  if (!poses || !blocks || Object.keys(poses).length>256 || Object.keys(blocks).length>4096) throw bad()
  function entry(id,kind) {
    if (typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id) || !Object.hasOwn(blocks,id)) throw bad()
    const [offset,length]=blocks[id]
    if (!Number.isSafeInteger(offset) || offset<magic.length || !valid(length,limits[kind]) ||
        offset+length>end) throw bad()
    return [offset,length]
  }
  async function load(file,id,kind) {
    const data=await readBlock(file,...entry(id,kind))
    if (hash(data)!==id) throw bad()
    validatePetMedia(kind,data)
    return data
  }
  const actions=new Map()
  for (const [key,{kind,ms,ids}] of Object.entries(poses)) {
    if (!validPose(key) || !['frames','video'].includes(kind) ||
        !Array.isArray(ids) || !valid(ids.length,kind==='video'?1:128) ||
        (kind==='frames' && ![83,125].includes(ms)) ||
        ids.reduce((n,id)=>n+entry(id,kind)[1],0)>32*MiB) throw bad()
    actions.set(key,{kind,ms,async read(){
      const file=await open(path,'r')
      try {
        const media=[]
        for (const id of ids) media.push(await load(file,id,kind))
        return media
      } finally { await file.close() }
    }})
  }
  return {
    actions,
    grid:file=>index.grid ? load(file,index.grid,'grid') : undefined,
    async commit(destination) { await rename(path,destination);path=destination },
  }
}

export async function readLibrary(path,decodeGrid) {
  const file=await open(path,'r')
  try {
    const info=await file.stat()
    if (!info.isFile() || !valid(info.size,budget)) throw bad()
    if (!(await readBlock(file,0,magic.length)).equals(magic)) return
    const length=(await readBlock(file,info.size-4,4)).readUInt32LE(0)
    const offset=info.size-4-length
    if (!valid(length,MiB) || offset<magic.length) throw bad()
    const source=fromIndex(path,JSON.parse(await readBlock(file,offset,length)),offset)
    const grid=await source.grid(file)
    if (!grid && !source.actions.has('idle')) throw bad()
    return {appearance:'blue-fat-fish',...(grid && decodeGrid(grid)),actions:source.actions}
  } finally { await file.close() }
}

// Stage next to the current file. Cancel, decoder failure or disk failure
// leaves the installed companion unchanged. One action in memory at a time.
export async function stageLibrary(destination,grid,actions,encodeGrid) {
  if (grid?.appearance==='png' || (!grid && !actions.has('idle')) || actions.size>256) throw bad()
  const path=destination+'.'+randomUUID()+'.tmp'
  const file=await open(path,'wx',0o600)
  let committed=false
  const dispose=async()=>{ if (!committed) await unlink(path).catch(()=>{}) }
  const poses=Object.create(null), blocks=Object.create(null)
  const index={poses,blocks}
  let offset=magic.length, count=0
  const block=async(kind,bytes)=>{
    validatePetMedia(kind,bytes)
    const id=hash(bytes)
    if (!blocks[id]) {
      if (++count>4096 || offset+bytes.length>budget) throw bad()
      blocks[id]=[offset,bytes.length]
      await file.writeFile(bytes)
      offset+=bytes.length
    }
    return id
  }
  try {
    try {
      await file.writeFile(magic)
      if (grid) index.grid=await block('grid',encodeGrid(grid))
      for (const [key,{kind,ms,read}] of actions) {
        if (grid?.rows?.[key]) continue
        const ids=[]
        for (const bytes of await read()) ids.push(await block(kind,bytes))
        poses[key]={kind,ms,ids}
      }
      const body=Buffer.from(JSON.stringify(index))
      if (body.length>MiB || offset+body.length+4>budget) throw bad()
      const size=Buffer.alloc(4)
      size.writeUInt32LE(body.length)
      await file.writeFile(body)
      await file.writeFile(size)
    } finally { await file.close() }
    const source=fromIndex(path,index,offset)
    return {appearance:'blue-fat-fish',...grid,actions:source.actions,dispose,
      async commit(){await source.commit(destination);committed=true}}
  } catch (error) { await dispose(); throw error }
}
