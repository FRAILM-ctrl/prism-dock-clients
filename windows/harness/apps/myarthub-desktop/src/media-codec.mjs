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
export async function inspectAttachment(home,ref,exec,signal,makePreview=true) {
  const hash=/^sha256:([a-f0-9]{64})$/.exec(ref.attachmentId)?.[1]
  if(!hash || typeof ref.name!=='string'||!Number.isSafeInteger(ref.bytes))throw Error('附件标识无效')
  const root=await realpath(home)
  const path=resolve(root,'attachments','v1','file-objects',hash.slice(0,2),hash)
  if(await realpath(path).catch(()=>null)!==path || (await stat(path)).size!==ref.bytes)throw Error('附件已失效，请重新添加')
  const digest=createHash('sha256')
  for await(const block of createReadStream(path,{signal}))digest.update(block)
  if(digest.digest('hex')!==hash)throw Error('附件内容已变更，请重新添加')
  const info=JSON.parse(await exec(true,path,['-show_entries','format=duration,format_name:format_tags=major_brand:stream=codec_type,width,height,avg_frame_rate,duration:stream_disposition=attached_pic','-of','json'],signal,1024*1024))
  const video=info.streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic)
  const audio=info.streams.find(s=>s.codec_type==='audio')
  const duration=Number(info.format.duration??video?.duration??audio?.duration)
  if(!Number.isFinite(duration)||duration<=0||(!video&&!audio))throw Error('无法读取媒体时长')
  const [n,d]=String(video?.avg_frame_rate).split('/').map(Number)
  const meta={duration_seconds:duration,width:video?.width,height:video?.height,source_fps:n/d||0,has_audio:!!audio}
  const ext=ref.name.split('.').pop().toLowerCase()
  const preview=video&&makePreview?dataURL('image/jpeg',await exec(false,path,['-frames:v','1','-vf','scale=224:126:force_original_aspect_ratio=decrease','-c:v','mjpeg','-f','image2pipe'],signal,MiB)):undefined
  // MP4, QuickTime and 3GP share a demuxer. Unidentified brands are still
  // readable locally but must not be labelled video/mp4 for Astra Files.
  const mp4=info.format.format_name?.split(',').includes('mp4') &&
    /^(?:iso[m0-9]|mp4[12]|avc[13]|dash|MSNV|XAVC|M4V[ HP]|F4V )$/.test(info.format.tags?.major_brand)
  return {path,meta,ext,kind:video?'video':'audio',preview,mp4:!!mp4}
}
const wav=['-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav']
function fixWav(buf){
  const i=buf.indexOf('data',12)
  if(i<0||buf.length<i+8)throw Error('无法解码音轨')
  buf.writeUInt32LE(buf.length-8,4);buf.writeUInt32LE(buf.length-i-8,i+4)
  return buf
}
export async function encodeAudio(file,protocol,exec,signal){
  const {path,ext,meta}=file
  if(protocol==='responses'&&meta.duration_seconds>1200)throw Error('Responses 音频单段不能超过 20 分钟')
  const convert=!audioTypes[ext] || protocol==='chat'&&!['wav','mp3'].includes(ext) ||
    protocol==='responses'&&ext==='flac'||protocol==='gemini'&&['webm','m4a'].includes(ext)
  const limit=protocol==='gemini'?15000000:37.5*MiB
  if((convert?meta.duration_seconds*32000:(await stat(path)).size)>limit) throw Error('音频超过内联限制，请缩短录音')
  const bytes=convert?fixWav(await exec(false,path,wav,signal)):await readFile(path,{signal})
  if(bytes.length>limit)throw Error('音频超过内联限制，请缩短录音')
  if(!convert && file.attachmentId!=='sha256:'+createHash('sha256').update(bytes).digest('hex'))throw Error('音频已变更，请重新添加')
  const format=convert?'wav':ext
  const mime=audioTypes[format]
  if(protocol==='gemini')return {inlineData:{mimeType:mime,data:bytes.toString('base64')}}
  if(protocol==='chat')return {type:'input_audio',input_audio:{data:bytes.toString('base64'),format}}
  const audio_url=dataURL(mime,bytes)
  if(audio_url.length>50*MiB)throw Error('内联音频超过 50 MiB')
  return {type:'input_audio',audio_url}
}
function dimension(v,limit) {return Number.isSafeInteger(v)&&v>0&&v<=limit}
export async function readVideo(file,call,exec,signal){
  const {path,meta}=file
  const {call_id,start_seconds:start,end_seconds:end,frames,modalities}=call
  if(call.type==='video_metadata_call')return {type:'video_metadata_call_output',execution:'client',call_id,output:meta}
  const result=output=>({type:'video_read_call_output',execution:'client',call_id,status:'completed',output})
  const stop=Math.min(meta.duration_seconds,end)
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||start>=stop||!Array.isArray(modalities))return result('Invalid time range or modalities.')
  const output={}
  if(modalities.includes('frames')){
    const {fps,crop,size}=frames??{}
    if(!Number.isFinite(fps)||fps<=0||fps>120||!dimension(size?.width,8192)||!dimension(size?.height,8192)||
      (stop-start)*fps>240||size.width*size.height*Math.ceil((stop-start)*fps)>160000000)return result('Request fewer frames or a shorter interval.')
    let filter=''
    if(crop){
      const x=crop.x??crop.left,y=crop.y??crop.top
      if(![x,y].every(n=>Number.isInteger(n)&&n>=0)||!dimension(crop.width,meta.width-x)||!dimension(crop.height,meta.height-y))return result('Invalid crop.')
      filter='crop='+[crop.width,crop.height,x,y].join(':')+','
    }
    // Seek at each requested timestamp. Never round a sample into the next interval.
    let bytes=0
    output.frames=[]
    for(let i=0;start+i/fps<stop;i++){
      const ts=start+i/fps
      const jpg=await exec(false,path,['-ss',String(ts),'-frames:v','1','-vf',filter+'scale='+size.width+':'+size.height,'-f','image2pipe','-c:v','mjpeg'],signal,12*MiB)
      if(!jpg.length)return result('No frame available. Try an earlier interval.')
      bytes+=jpg.length
      if(bytes>40*MiB)return result('Please request a shorter segment.')
      output.frames.push({timestamp_seconds:ts,image_url:dataURL('image/jpeg',jpg)})
    }
  }
  if(modalities.includes('audio')&&meta.has_audio){
    if(stop-start<0.0125||stop-start>1200)return result('Request audio between 0.0125 and 1200 seconds.')
    const b=fixWav(await exec(false,path,['-ss',String(start),'-t',String(stop-start),...wav],signal))
    output.audio={start_seconds:start,audio_url:dataURL('audio/wav',b)}
    if(output.audio.audio_url.length>50*MiB)return result('Please request less audio.')
  }
  return result(Object.keys(output).length?output:'No requested media available.')
}
