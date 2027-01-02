import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile,realpath,stat } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
const run=promisify(execFile)
const MiB=1024**2
export const audioTypes={wav:'audio/wav', mp3:'audio/mpeg', m4a:'audio/mp4', flac:'audio/flac',webm:'audio/webm',ogg:'audio/ogg'}
export const dataURL=(mime,b)=>'data:'+mime+';base64,'+b.toString('base64')
const formats='mov,matroska,webm,wav,mp3,flac,ogg,m4a,mp4,3gp,3g2,mj2,aac,aiff'
export function codec(dir) {
  return async (probe,path,args,signal,maxBuffer=48*MiB)=>{
    try {
      const seek=args[0]==='-ss'?args.splice(0,2):[]
      const input=[...seek,'-protocol_whitelist','file','-format_whitelist',formats,'-i',path]
      const {stdout}=await run(join(dir,probe?'ffprobe.exe':'ffmpeg.exe'),['-v','error',
        ...(probe?[...input,...args]:['-nostdin','-threads','2',...input,...args,'pipe:1'])],
        {windowsHide:true,encoding:'buffer',timeout:45000,maxBuffer,signal})
      return stdout
    }catch(err){
      signal?.throwIfAborted()
      throw Error(err.code==='ENOENT'?'媒体解码组件不可用':'媒体读取失败，请检查文件格式、时长或片段大小')
    }
  }
}

// FFprobe shares a demuxer between Matroska and WebM. Read the EBML header's
// DocType element, skipping other elements by their encoded length.
function webmHeader(bytes) {
  if (!bytes || bytes.length < 5 || bytes.readUInt32BE(0) !== 0x1a45dfa3) return false
  let offset = 4
  function vint(id = false) {
    const first = bytes[offset++]
    if (!first) return NaN
    const width = Math.clz32(first) - 24 + 1 // Leading zero bits in one byte, plus the marker.
    if (offset + width - 1 > bytes.length) return NaN
    let value = id ? first : first & (0xff >> width)
    for (let i = 1; i < width; i++) value = value * 256 + bytes[offset++]
    return value
  }
  const length = vint()
  const end = offset + length
  if (!Number.isSafeInteger(end) || end > bytes.length) return false
  while (offset < end) {
    const id = vint(true)
    const size = vint()
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(size) || offset + size > end) return false
    if (id === 0x4282) return size === 4 && bytes.toString('latin1',offset,offset+4) === 'webm'
    offset += size
  }
  return false
}

function containerOf(info, header) {
  const names = info.format.format_name?.split(',') ?? []
  if (names.includes('mp4') || names.includes('mov')) {
    const brand = info.format.tags?.major_brand
    if (brand?.trim() === 'qt') return 'mov'
    if (brand === 'M4A ') return 'm4a'
    if (/^(?:iso[m0-9]|mp4[12]|avc[13]|dash|MSNV|XAVC|M4V[ HP]|F4V )$/.test(brand)) return 'mp4'
    return
  }
  if (names.includes('webm') || names.includes('matroska')) {
    if (webmHeader(header) && info.streams.every(s => {
      if (s.codec_type === 'video' && !s.disposition?.attached_pic) return ['vp8','vp9','av1'].includes(s.codec_name)
      return s.codec_type !== 'audio' || ['opus','vorbis'].includes(s.codec_name)
    })) return 'webm'
    return
  }
  if (['wav','mp3','ogg','flac'].includes(info.format.format_name)) return info.format.format_name
}

// Keep OGA, Opus and audio-only MP4 on their existing PCM conversion path.
function originalAudio(container, codec, ext) {
  if (container === 'mp3' && codec === 'mp3') return 'mp3'
  if (container === 'wav' && codec?.startsWith('pcm_')) return 'wav'
  if (container === 'flac' && codec === 'flac') return 'flac'
  if (container === 'ogg' && !['oga','opus'].includes(ext) && ['opus','vorbis','flac'].includes(codec)) return 'ogg'
  if (container === 'webm') return 'webm'
  if ((container === 'm4a' || (container === 'mp4' && ext === 'm4a')) && ['aac','alac'].includes(codec)) return 'm4a'
}

export async function inspectAttachment(home,ref,exec,signal,makePreview=true) {
  const hash=/^sha256:([a-f0-9]{64})$/.exec(ref.attachmentId)?.[1]
  if(!hash || typeof ref.name!=='string'||!Number.isSafeInteger(ref.bytes))throw Error('附件标识无效')
  const root=await realpath(home)
  const path=resolve(root,'attachments','v1','file-objects',hash.slice(0,2),hash)
  if(await realpath(path).catch(()=>null)!==path || (await stat(path)).size!==ref.bytes)throw Error('附件已失效，请重新添加')
  const digest=createHash('sha256')
  let header
  for await(const block of createReadStream(path,{signal})){
    header ??= block
    digest.update(block)
  }
  if(digest.digest('hex')!==hash)throw Error('附件内容已变更，请重新添加')
  const info=JSON.parse(await exec(true,path,['-show_entries','format=duration,format_name:format_tags=major_brand:stream=codec_type,codec_name,width,height,avg_frame_rate,duration:stream_disposition=attached_pic','-of','json'],signal,1024*1024))
  const video=info.streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic)
  const audio=info.streams.find(s=>s.codec_type==='audio')
  const duration=Number(info.format.duration??video?.duration??audio?.duration)
  if(!Number.isFinite(duration)||duration<=0||(!video&&!audio))throw Error('无法读取媒体时长')
  const [n,d]=String(video?.avg_frame_rate).split('/').map(Number)
  const meta={duration_seconds:duration,width:video?.width,height:video?.height,source_fps:n/d||0,has_audio:!!audio}
  const ext=ref.name.split('.').pop().toLowerCase()
  const preview=video&&makePreview?dataURL('image/jpeg',await exec(false,path,['-frames:v','1','-vf','scale=224:126:force_original_aspect_ratio=decrease','-c:v','mjpeg','-f','image2pipe'],signal,MiB)):undefined
  const container=containerOf(info,header)
  if(video)return {path,meta,ext,kind:'video',preview,container}
  return {path,meta,ext,kind:'audio',audioFormat:originalAudio(container,audio.codec_name,ext)}
}
const wav=['-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav']
function fixWav(buf){
  const i=buf.indexOf('data',12)
  if(i<0||buf.length<i+8)throw Error('无法解码音轨')
  buf.writeUInt32LE(buf.length-8,4);buf.writeUInt32LE(buf.length-i-8,i+4)
  return buf
}
export async function encodeAudio(file,protocol,exec,signal){
  const {path,audioFormat,meta}=file
  if(protocol==='responses'&&meta.duration_seconds>1200)throw Error('Responses 音频单段不能超过 20 分钟')
  const convert=!audioTypes[audioFormat] || protocol==='chat'&&!['wav','mp3'].includes(audioFormat) ||
    protocol==='responses'&&audioFormat==='flac'||protocol==='gemini'&&['webm','m4a'].includes(audioFormat)
  const limit=protocol==='gemini'?15000000:37.5*MiB
  if((convert?meta.duration_seconds*32000:(await stat(path)).size)>limit) throw Error('音频超过内联限制，请缩短录音')
  const bytes=convert?fixWav(await exec(false,path,wav,signal)):await readFile(path,{signal})
  if(bytes.length>limit)throw Error('音频超过内联限制，请缩短录音')
  if(!convert && file.attachmentId!=='sha256:'+createHash('sha256').update(bytes).digest('hex'))throw Error('音频已变更，请重新添加')
  const format=convert?'wav':audioFormat
  const mime=audioTypes[format]
  if(protocol==='gemini')return {inlineData:{mimeType:mime,data:bytes.toString('base64')}}
  if(protocol==='chat')return {type:'input_audio',input_audio:{data:bytes.toString('base64'),format}}
  const audio_url=dataURL(mime,bytes)
  if(audio_url.length>50*MiB)throw Error('内联音频超过 50 MiB')
  return {type:'input_audio',audio_url}
}
function dimension(v,limit) {return Number.isSafeInteger(v)&&v>0&&v<=limit}
/** Validate the requested interval and all modalities before starting either decoder. */
export function videoPlan(file,call) {
  const {meta}=file
  const {start_seconds:start,end_seconds:end,frames,modalities}=call
  const invalid=()=>{throw new Error('视频读取参数无效，请检查时段、帧率和音轨。')}
  if(call.execution!=='client' || call.video_id!==file.video_id ||
      typeof call.call_id!=='string' || !call.call_id.trim() ||
      (call.status!==undefined && call.status!=='completed') || call.error!=null)invalid()
  if(call.type==='video_metadata_call')return
  if(call.type!=='video_read_call' || !Number.isFinite(start) || !Number.isFinite(end) ||
      start<0 || start>=end || start>=meta.duration_seconds || !Array.isArray(modalities) ||
      !modalities.length || modalities.length>2 || new Set(modalities).size!==modalities.length ||
      modalities.some(kind=>kind!=='frames' && kind!=='audio'))invalid()
  const stop=Math.min(meta.duration_seconds,end)
  if(modalities.includes('audio') && meta.has_audio && (stop-start<0.0125 || stop-start>1200))invalid()
  let filter='',frameCount=0
  if(modalities.includes('frames')){
    const {fps,crop,size=crop??meta}=frames??{}
    frameCount=Math.ceil((stop-start)*fps)
    if(!Number.isFinite(fps)||fps<=0||fps>120||!dimension(size?.width,8192)||!dimension(size?.height,8192)||
      frameCount>240||size.width*size.height*frameCount>160000000)invalid()
    if(crop!=null){
      const x=crop.x??crop.left,y=crop.y??crop.top
      if(![x,y].every(n=>Number.isInteger(n)&&n>=0)||!dimension(crop.width,meta.width-x)||!dimension(crop.height,meta.height-y))invalid()
      filter='crop='+[crop.width,crop.height,x,y].join(':')+':exact=1,'
    }
    filter+='scale='+size.width+':'+size.height
  }
  return {start,stop,filter,frameCount}
}

export async function readVideo(file,call,exec,signal){
  const {path,meta}=file
  const {call_id,frames,modalities}=call
  const plan=videoPlan(file,call)
  if(!plan)return {type:'video_metadata_call_output',execution:'client',call_id,output:meta}
  const {start,stop,filter,frameCount}=plan
  const result=output=>({type:'video_read_call_output',execution:'client',call_id,status:'completed',output})
  const output={}
  if(modalities.includes('frames')){
    const {fps}=frames
    // Seek at each requested timestamp. Never round a sample into the next interval.
    let bytes=0
    output.frames=[]
    for(let i=0;i<frameCount && start+i/fps<stop;i++){
      const ts=start+i/fps
      const jpg=await exec(false,path,['-ss',String(ts),'-frames:v','1','-vf',filter,'-f','image2pipe','-c:v','mjpeg'],signal,12*MiB)
      if(!jpg.length)return result('No frame available. Try an earlier interval.')
      bytes+=jpg.length
      if(bytes>40*MiB)return result('Please request a shorter segment.')
      output.frames.push({timestamp_seconds:ts,image_url:dataURL('image/jpeg',jpg)})
    }
  }
  if(modalities.includes('audio')&&meta.has_audio){
    const b=fixWav(await exec(false,path,['-ss',String(start),'-t',String(stop-start),...wav],signal))
    output.audio={start_seconds:start,audio_url:dataURL('audio/wav',b)}
    if(output.audio.audio_url.length>50*MiB)return result('Please request less audio.')
  }
  return result(Object.keys(output).length?output:'No requested media available.')
}
