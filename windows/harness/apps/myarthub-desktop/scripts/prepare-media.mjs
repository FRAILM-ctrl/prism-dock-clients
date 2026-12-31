/** Verify the pinned archive before extracting the local LGPL decoder with its license. */
import { createHash } from 'node:crypto'
import { readFile, mkdir, cp, mkdtemp, access } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {tmpdir} from 'node:os'
import extract from 'extract-zip'
const root=fileURLToPath(new URL('..',import.meta.url))
const lock=JSON.parse(await readFile(join(root,'media-lock.json'),'utf8'))
if(!process.argv[2])throw Error('Provide the downloaded archive from '+lock.source)
const archive=resolve(process.argv[2])
if(createHash('sha256').update(await readFile(archive)).digest('hex')!==lock.sha256)
  throw Error('Media archive checksum mismatch')
const tmp=await mkdtemp(join(tmpdir(),'mah-media-'))
await extract(archive,{dir:tmp})
const source=join(tmp,new URL(lock.source).pathname.split('/').at(-1).slice(0,-4))
for(const file of ['LICENSE.txt','bin/ffmpeg.exe','bin/ffprobe.exe'])await access(join(source,file))
const dest=join(root,'.desktop-build/media')
await mkdir(join(root,'.desktop-build'),{recursive:true})
await cp(source,dest,{recursive:true,errorOnExist:true,force:false})
console.log('Verified FFmpeg '+lock.version)
