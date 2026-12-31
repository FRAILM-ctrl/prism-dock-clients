import { isClock } from './persistent.mjs'
import { checkRequestSize, inferenceMax } from './inference-limits.mjs'
import { randomBytes } from 'node:crypto'
import { codec, inspectAttachment, encodeAudio, readVideo } from './media-codec.mjs'
import { astraVideoModel, geminiMime, geminiVideo, geminiBodyLimit } from './video-input.mjs'
const id=()=>randomBytes(18).toString('hex')
const MiB=1024**2
export class MediaError extends Error {}
export function encodeBody(data,protocol) {
  const body=Buffer.from(JSON.stringify(data))
  checkRequestSize(body.length, protocol==='gemini' ? geminiBodyLimit : inferenceMax)
  return body
}
export function createMediaRelay(home,dir,report,signal,hosted,geminiFiles) {
  const registry=new Map(),exec=codec(dir)
  function close(token){registry.delete(token)}
  signal.addEventListener('abort',()=>registry.clear(),{once:true})
  async function open({refs,protocol,model,audio,video}) {
    const token=id(),files=[],markers=[]
    for(const ref of refs){
      const file=await inspectAttachment(home,ref,exec,signal)
      const enabled=file.kind==='video'?video&&['gemini','responses'].includes(protocol):audio&&protocol!=='messages'
      const marker=enabled?'[[mah-media-'+token+'-'+files.length+']]':null
      if(enabled)files.push({...file,marker,bytes:ref.bytes,attachmentId:ref.attachmentId,video_id:'video_'+id()})
      markers.push(marker)
      report({name:ref.name,bytes:ref.bytes,seconds:file.meta.duration_seconds,preview:file.preview,
        message:enabled?'原生'+(file.kind==='audio'?'音频':'视频')+'理解':'普通文件'})
    }
    signal.throwIfAborted()
    if(files.length)registry.set(token,{files,model,protocol})
    return {token,markers}
  }
  async function send(body,route,invoke,abort,clock,rawInvoke=invoke) {
    if(!registry.size || !body.includes('[[mah-media-') || ![...registry.keys()].some(token=>body.includes('[[mah-media-'+token+'-')))return invoke(body)
    const value=JSON.parse(body)
    const gem=route.startsWith('/v1beta/')
    const protocol=gem?'gemini':route==='/v1/responses'?'responses':'chat'
    const list=gem?value.contents:protocol==='chat'?value.messages:value.input
    const videos=new Map(),parts=new Map()
    const geminiParts=[]
    let included=false, inlineBytes=0, geminiModel
    for(const message of Array.isArray(list)?list:[]){
      if(message.role!=='user')continue
      const field=gem?'parts':'content'
      const original=message[field]
      const textType=protocol==='responses'?'input_text':gem?undefined:'text'
      const text=s=>textType?{type:textType,text:s}:{text:s}
      const blocks=typeof original==='string'?[text(original)]:original
      if(!Array.isArray(blocks))continue
      const out=[]
      for(const block of blocks){
        if(typeof block.text!=='string'||!block.text.includes('[[mah-media-')){out.push(block);continue}
        let last=0
        for(const match of block.text.matchAll(/\[\[mah-media-([0-9a-f]{36})-(\d+)\]\]/g)){
          const ticket=registry.get(match[1]),file=ticket?.files[Number(match[2])]
          if(!file||file.marker!==match[0]||ticket.protocol!==protocol||
            (gem?!route.startsWith('/v1beta/models/'+ticket.model+':'):ticket.model!==value.model))throw new MediaError('媒体附件授权已失效')
          if(match.index>last)out.push(text(block.text.slice(last,match.index)))
          last=match.index+match[0].length
          included=true
          if(file.kind==='audio'){
            if(!parts.has(file))parts.set(file,await encodeAudio(file,protocol,exec,abort))
            out.push(parts.get(file))
          }else if (gem) {
            geminiModel=ticket.model
            const part={inlineData:{mimeType:geminiMime(file),data:''}}
            inlineBytes+=Math.ceil(file.bytes/3)*4
            geminiParts.push({file,part})
            out.push(part)
          }else{
            videos.set(file.video_id,file)
            out.push({type:'input_video_reference',execution:'client',video_id:file.video_id})
          }
        }
        if(last<block.text.length)out.push(text(block.text.slice(last)))
      }
      message[field]=out
    }
    if(!included)throw new MediaError('未找到可发送的媒体附件')
    if(geminiParts.length){
      // Measure the full JSON with empty data fields before reading any video bytes.
      const skeleton=Buffer.byteLength(JSON.stringify(value))
      checkRequestSize(skeleton,geminiBodyLimit)
      const inlineSize=skeleton+inlineBytes
      const grants=await geminiFiles?.(geminiParts.map(item=>item.file),abort,geminiModel,inlineSize<=geminiBodyLimit)
      abort.throwIfAborted()
      if(grants){
        for(const {file,part} of geminiParts){
          const grant=grants.get(file.attachmentId)
          if(!grant?.fileData)throw new MediaError('找不到本次 Gemini 视频上传记录')
          delete part.inlineData
          part.fileData=grant.fileData
        }
        const ids=[...grants.values()].map(grant=>grant.id)
        const result=await invoke(encodeBody(value,protocol),ids[0])
        if(result?.headers?.get('x-prism-video-invalid')==='1'){
          geminiFiles.invalidate(ids,geminiModel)
          await result.body?.cancel()
          throw new MediaError('视频引用已失效，请重新确认上传。未自动重传。')
        }
        return result
      }
      checkRequestSize(inlineSize,geminiBodyLimit)
      for(const {file,part} of geminiParts){
        if(!parts.has(file.attachmentId))parts.set(file.attachmentId,await geminiVideo(file,abort))
        part.inlineData=parts.get(file.attachmentId).inlineData
      }
    }
    if(!videos.size)return invoke(encodeBody(value,protocol))
    const tools=(value.tools??[]).filter(t=>t.type!=='video_read')
    if(hosted && typeof value.model === 'string' && value.model.split('@', 1)[0]===astraVideoModel){
      const ids=await hosted([...videos.values()],abort,value.model)
      if(ids){
        for(const message of list)if(message.role==='user'&&Array.isArray(message.content)){
          for(const part of message.content){
            if(part.type!=='input_video_reference')continue
            const fileId=ids.get(videos.get(part.video_id)?.attachmentId)
            if(!fileId)throw new MediaError('找不到本次视频上传记录')
            part.execution='server';part.file_id=fileId;delete part.video_id
          }
        }
        value.tools=[...tools,{type:'video_read',execution:'server'}]
        const result=await invoke(encodeBody(value,protocol),ids.values().next().value)
        if (result?.headers?.get('x-prism-video-invalid')==='1') {
          hosted.invalidate(ids.values(),value.model)
          await result.body?.cancel()
          throw new MediaError('视频引用已失效，请重新选择读取方式。未自动重传。')
        }
        return result
      }
    }
    value.tools=[...tools,{type:'video_read',execution:'client'}]
    value.parallel_tool_calls=false
    value.store=false
    delete value.previous_response_id
    value.include=[...new Set([...(value.include??[]),'reasoning.encrypted_content'])]
    return readRounds(value,rawInvoke,async call=>{
      const f=videos.get(call.video_id)
      if(!f)throw new MediaError('视频请求不属于本次附件')
      const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(Math.floor(n%60)).padStart(2,'0')
      report({preview:f.preview,seconds:f.meta.duration_seconds,message:call.type==='video_read_call'?'正在分析视频 · '+time(call.start_seconds)+'–'+time(call.end_seconds)+' · '+(call.modalities??[]).map(x=>x==='audio'?'音频':'画面').join('、'):'正在读取视频信息'})
      try{return await readVideo(f,call,exec,abort)}
      catch{abort.throwIfAborted();return {type:'video_read_call_output',execution:'client',call_id:call.call_id,status:'completed',output:'Cannot decode this segment. Request a shorter range.'}}
    },abort,clock)
  }
  return {open,close,send}
}
const isRead=x=>x?.type==='video_read_call'||x?.type==='video_metadata_call'
// A video turn can begin with an assistant preface. Only an explicit final
// answer can stream immediately; ambiguous text may still precede a read call.
async function responseTurn(response,signal,local) {
  if(!response.ok || !response.body)return {response}
  if(!response.headers.get('content-type')?.includes('text/event-stream')){
    const data=await response.clone().json()
    if(data.status && data.status!=='completed')return {response}
    return {response,output:data.output}
  }

  const reader=response.body.getReader(),decoder=new TextDecoder(),first=[]
  let bytes=0,partial='',pendingRead=false
  const cancel=()=>{void reader.cancel(signal.reason).catch(()=>{})}
  const passthrough=()=>({response:new Response(new ReadableStream({
    start(c){for(const chunk of first)c.enqueue(chunk);first.length=0},
    async pull(c){const next=await reader.read();if(next.done)c.close();else c.enqueue(next.value)},
    cancel(reason){return reader.cancel(reason)}
  }),{status:response.status,headers:response.headers})})

  signal.addEventListener('abort',cancel,{once:true})
  try{
    signal.throwIfAborted()
    while(true){
      const {done,value}=await reader.read()
      signal.throwIfAborted()
      if(!done){
        bytes+=value.byteLength
        if(bytes>16*MiB)throw new MediaError('工具响应过大')
        first.push(value)
      }
      const lines=(partial+decoder.decode(value,{stream:!done})).split(/\r?\n/)
      partial=done?'':lines.pop()
      for(const line of lines){
        if(!line.startsWith('data:'))continue
        const data=line.slice(5).trim()
        if(data==='[DONE]')return passthrough()
        let event
        try{event=JSON.parse(data)}catch{continue}
        if(!event)continue
        if(['response.failed','response.incomplete','response.cancelled','error'].includes(event.type))return passthrough()
        if(local(event.item))pendingRead=true
        if(!pendingRead && event.type==='response.output_item.added' &&
          event.item?.type==='message' && event.item.phase==='final_answer')return passthrough()
        if(event.type!=='response.completed')continue
        const {output,status}=event.response??{}
        if((status && status!=='completed') || !Array.isArray(output) || !output.some(local))return passthrough()
        await reader.cancel().catch(()=>{})
        return {output}
      }
      if(done)return passthrough()
    }
  }catch(error){
    await reader.cancel().catch(()=>{})
    throw error
  }finally{
    signal.removeEventListener('abort',cancel)
  }
}
// Include the comma before each appended item. Keep prior calls and encrypted
// reasoning intact even when a new clip cannot fit in the remaining space.
export function fitVideoReply(reply, used, limit = inferenceMax) {
  const size = item => used + 1 + Buffer.byteLength(JSON.stringify(item))
  let next = size(reply)
  if (next > limit && reply.type === 'video_read_call_output') {
    reply = {...reply, output:'Result too large. Request fewer frames, a lower frame rate or a shorter segment.'}
    next = size(reply)
  }
  checkRequestSize(next, limit)
  return {reply, next}
}
export async function readRounds(request,invoke,answer,signal,clock) {
  const local = item => (answer && isRead(item)) || (clock && isClock(item))
  let videos=0, reads=0
  const handled=new Set()
  for(let i=0;i<(clock?256:16);i++){
    clock?.check()
    signal.throwIfAborted()
    const {response,output}=await responseTurn(await invoke(encodeBody(request,'responses')),signal,local)
    signal.throwIfAborted()
    if(!output?.some(local))return response
    if(output.some(isRead) && ++videos>16)throw new MediaError('视频读取轮次达到上限，请缩小时间范围')
    if(response)await response.body?.cancel().catch(()=>{})
    if(output.some(v=>v.type==='function_call'&&!local(v)))throw new MediaError('同一轮包含视频和外部工具请求，请分步执行')
    request.input.push(...output)
    let used = Buffer.byteLength(JSON.stringify(request))
    checkRequestSize(used)
    for(const call of output.filter(local)){
      if(!call.call_id||handled.has(call.call_id)||(isRead(call)&&++reads>48))throw new MediaError('工具请求重复或超过读取上限')
      handled.add(call.call_id)
      const {reply, next} = fitVideoReply(isClock(call) ? await clock.answer(call,signal) : await answer(call), used)
      used = next
      request.input.push(reply)
    }
  }
  if(clock)throw new MediaError('持续执行工具回合达到上限，请检查进度')
  throw new MediaError('视频读取轮次达到上限，请缩小时间范围')
}
