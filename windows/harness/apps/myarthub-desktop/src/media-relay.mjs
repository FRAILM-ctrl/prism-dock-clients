import { isClock } from './persistent.mjs'
import { checkRequestSize, inferenceMax } from './inference-limits.mjs'
import { randomBytes } from 'node:crypto'
import { codec, inspectAttachment, encodeAudio, readVideo, videoPlan } from './media-codec.mjs'
import { isAstra, isGptVideoModel, videoProtocolAllowed } from './media-catalog.mjs'
import { mediaMarker } from './media-files.mjs'
import { inferenceRoute } from './inference-route.mjs'
import { normalizedModelId } from './model-efforts.mjs'
import { geminiMime, geminiVideo, geminiBodyLimit, videoPrefix, inlineVideoUrl } from './video-input.mjs'
import { VideoUploadError, uploadWireStatus } from './video-upload-error.mjs'
const id=()=>randomBytes(18).toString('hex')
const MiB=1024**2
export class MediaError extends Error {}
export function encodeBody(data,protocol) {
  const body=Buffer.from(JSON.stringify(data))
  checkRequestSize(body.length, protocol==='gemini' ? geminiBodyLimit : inferenceMax)
  return body
}
// Only the relay may build video inputs and tool calls. SDK requests can
// carry media tickets, ordinary text (including examples) and images.
function rejectVideoFields(value) {
  const stack=[value]
  while(stack.length){
    const item=stack.pop()
    if(!item || typeof item!=='object')continue
    if(/^(?:input_)?video(?:_|$)/i.test(item.type) || item.type==='input_file' ||
        Object.hasOwn(item,'video_url') || Object.hasOwn(item,'video_id') ||
        Object.hasOwn(item,'file_id') || Object.hasOwn(item,'file_data') ||
        /^video\//i.test(item.mimeType ?? item.mime_type) ||
        Object.values(item).some(v=>typeof v==='string' && /^\s*data:video\//i.test(v))){
      throw new MediaError('视频输入必须通过本轮附件确认，请重新添加视频。')
    }
    for(const [key,child] of Object.entries(item)){
      if(key!=='parameters' && key!=='schema' && child && typeof child==='object')stack.push(child)
    }
  }
}

/** Check SDK input before dispatch, including when the desktop has no active media relay. */
export function checkVideoInput(body) {
  if (/(?:video|\\u|input_file|file_id|file_data)/i.test(body.toString())) {
    rejectVideoFields(JSON.parse(body))
  }
}

async function fillInlineVideos(items,value,confirm,signal) {
  const model = value.model
  if (isGptVideoModel(model)) throw new MediaError('GPT 视频仅支持本地按需读取。')
  const limit = normalizedModelId(model).startsWith('gemini-') ? geminiBodyLimit : inferenceMax
  const extra = items.reduce((sum,{file})=>sum+videoPrefix(file).length+Math.ceil(file.bytes/3)*4,0)
  checkRequestSize(Buffer.byteLength(JSON.stringify(value))+extra,limit)
  const unique = new Map(items.map(({file})=>[file.attachmentId,file]))
  if (!confirm || await confirm([...unique.values()],{model,signal}) !== 'inline') {
    throw new MediaError('已取消发送视频')
  }
  signal.throwIfAborted()
  const urls = new Map()
  for (const [key,file] of unique) urls.set(key,await inlineVideoUrl(file,signal))
  for (const {part,file} of items) {
    // The gateway's Chat parser consumes a string (not {url}), just like Responses.
    part.video_url = urls.get(file.attachmentId)
  }
}

export function createMediaRelay(home,dir,report,signal,confirmLocal,geminiFiles,confirmInline,exec=codec(dir)) {
  const registry=new Map()
  // A per-relay prefix distinguishes late requests from literal examples in
  // user text without keeping a list of closed tickets or attachment paths.
  const scope=randomBytes(6).toString('hex')
  const prefix='[[mah-media-'+scope
  const markersIn=new RegExp('\\[\\[mah-media-('+scope+'[0-9a-f]{24})-(\\d+)\\]\\]','g')
  function close(token){
    registry.get(token)?.controller.abort()
    registry.delete(token)
  }
  signal.addEventListener('abort',()=>registry.clear(),{once:true})
  async function open({refs,protocol,model,audio,video,history=[]}) {
    const token=scope+randomBytes(12).toString('hex'),files=[],markers=[],current=[]
    const resolver=protocol==='gemini' ? geminiFiles : null
    const gpt=isGptVideoModel(model)
    for(const [i,ref] of refs.entries()){
      if(history[i])continue
      // A video container can hold audio alone. Probe before applying video policy.
      const file=await inspectAttachment(home,ref,exec,signal,!gpt && !resolver)
      if(file.kind==='video' && !videoProtocolAllowed(protocol,model)){
        throw new MediaError('当前线路不支持视频输入，请切换模型或移除附件。')
      }
      const enabled=file.kind==='video'?video:audio
      if(enabled!==true || !['gemini','responses','chat'].includes(protocol)){
        throw new MediaError('当前模型不支持'+(file.kind==='audio'?'音频':'视频')+'输入，请切换模型或移除附件。')
      }
      current[i]=file
    }
    for(const [i,ref] of refs.entries()){
      let file=current[i]
      if(history[i]){
        if(!video || !resolver?.hasGrant?.(model,ref)){markers.push(null);continue}
        file={kind:'video',history:true,ext:ref.name.split('.').at(-1).toLowerCase()}
      }
      const marker=mediaMarker(token,files.length)
      files.push({...file,marker,bytes:ref.bytes,attachmentId:ref.attachmentId,video_id:'video_'+id()})
      markers.push(marker)
    }
    signal.throwIfAborted()
    for(const file of files)if(!file.history)report({bytes:file.bytes,seconds:file.meta.duration_seconds,preview:file.preview,
      message:gpt && file.kind==='video' ? '视频等待本地读取确认' : '原生'+(file.kind==='audio'?'音频':'视频')+'理解'})
    if(files.length)registry.set(token,{files,model,protocol,controller:new AbortController()})
    return {token,markers}
  }
  async function send(body,route,dispatch,abort,clock,rawInvoke=dispatch) {
    if(!body.includes(prefix)){
      checkVideoInput(body)
      return dispatch(body)
    }
    const json=body.toString()
    const tickets=new Map()
    for(const [,token] of json.matchAll(markersIn)){
      const ticket=registry.get(token)
      if(!ticket)throw new MediaError('媒体附件授权已失效')
      tickets.set(token,ticket)
    }
    const value=JSON.parse(json)
    rejectVideoFields(value)
    if(!tickets.size)return dispatch(body)
    if(!inferenceRoute(route) || route.startsWith('/v1/messages'))throw new MediaError('媒体请求线路无效')
    abort=AbortSignal.any([signal,abort,...Array.from(tickets.values(),ticket=>ticket.controller.signal)])
    abort.throwIfAborted()
    const gem=route.startsWith('/v1beta/')
    // Fetch handles 407/421 itself even when SDK retries are disabled.
    // Protect the subsequent model call too, not only the Files POST.
    const checked = async result => {
      if (uploadWireStatus(result?.status) !== result?.status &&
          [...tickets.values()].some(ticket => ticket.files.some(file => !file.history)) &&
          !(gem && result.headers?.get('x-prism-video-invalid') === '1')) {
        void result.body?.cancel().catch(() => {})
        throw new VideoUploadError(result.status, 'transfer')
      }
      return result
    }
    const invoke=async(...args)=>{
      abort.throwIfAborted()
      return checked(await dispatch(...args))
    }
    const protocol=gem?'gemini':route==='/v1/responses'?'responses':'chat'
    const list=gem?value.contents:protocol==='chat'?value.messages:value.input
    const videos=new Map(),parts=new Map()
    const local=protocol==='responses' && isGptVideoModel(value.model)
    const astra=local && isAstra(value.model)
    const geminiParts=[],jsonVideos=[]
    const used=new Set()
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
        if(typeof block.text!=='string'||!block.text.includes(prefix)){out.push(block);continue}
        if(block.type && block.type!==textType && block.type!=='text')throw new MediaError('媒体附件必须位于用户文本中。')
        let last=0
        for(const match of block.text.matchAll(markersIn)){
          const ticket=tickets.get(match[1]),file=ticket?.files[Number(match[2])]
          if(!file||used.has(file)||file.marker!==match[0]||ticket.protocol!==protocol||
            (gem?!route.startsWith('/v1beta/models/'+ticket.model+':') || (value.model!==undefined && value.model!==ticket.model):ticket.model!==value.model))throw new MediaError('媒体附件授权已失效')
          if(match.index>last)out.push(text(block.text.slice(last,match.index)))
          last=match.index+match[0].length
          included=true
          used.add(file)
          if(file.kind==='audio'){
            const encoding=gem || astra ? protocol : 'chat'
            if(!parts.has(file))parts.set(file,await encodeAudio(file,encoding,exec,abort))
            out.push(parts.get(file))
          }else if (gem) {
            geminiModel=ticket.model
            const part={inlineData:{mimeType:geminiMime(file),data:''}}
            inlineBytes+=Math.ceil(file.bytes/3)*4
            geminiParts.push({file,part})
            out.push(part)
          }else if(!local){
            const part={type:protocol==='chat'?'video_url':'input_video',video_url:''}
            jsonVideos.push({part,file})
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
    abort.throwIfAborted()
    for (const ticket of tickets.values()) {
      if (ticket.files.some(file=>!used.has(file))) throw new MediaError('媒体附件不完整，请重新添加。')
    }
    if(tickets.size!==1 || JSON.stringify(value).match(markersIn))throw new MediaError('媒体附件授权不属于本轮。')
    if(jsonVideos.length) await fillInlineVideos(jsonVideos,value,confirmInline,abort)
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
          void result.body?.cancel().catch(() => {})
          throw new VideoUploadError(result.status, 'expired')
        }
        return result
      }
      checkRequestSize(inlineSize,geminiBodyLimit)
      for(const {file,part} of geminiParts){
        if(!parts.has(file.attachmentId))parts.set(file.attachmentId,await geminiVideo(file,abort))
        part.inlineData=parts.get(file.attachmentId).inlineData
      }
    }
    if(!videos.size){
      const payload=encodeBody(value,protocol)
      if(!gem && typeof value.model==='string' && normalizedModelId(value.model).startsWith('gemini-'))checkRequestSize(payload.length,geminiBodyLimit)
      return invoke(payload)
    }
    // Consume before displaying the dialog. A retry or concurrent send must
    // not reuse a confirmation, including after cancellation or failure.
    const [ticket]=tickets.values()
    if(ticket.used)throw new MediaError('视频附件授权已失效，请重新添加。')
    ticket.used=true
    const count=new Set([...videos.values()].map(file=>file.attachmentId)).size
    if(!confirmLocal)throw new MediaError('无法确认本地视频读取，本轮已停止。')
    const mode=await confirmLocal(count,{model:value.model,signal:abort})
    abort.throwIfAborted()
    if(mode!=='client')throw new DOMException('已取消发送视频','AbortError')
    value.tools=[...(value.tools??[]),{type:'video_read',execution:'client'}]
    value.parallel_tool_calls=false
    value.store=false
    delete value.previous_response_id
    value.include=[...new Set([...(value.include??[]),'reasoning.encrypted_content'])]
    report({seconds:videos.values().next().value.meta.duration_seconds,message:'已确认本地读取，等待模型请求'})
    const response=await checked(await readRounds(value,rawInvoke,async call=>{
      const f=videos.get(call.video_id)
      const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(Math.floor(n%60)).padStart(2,'0')
      report({preview:f.preview,seconds:f.meta.duration_seconds,message:call.type==='video_read_call'?'正在提取视频片段 · '+time(call.start_seconds)+'–'+time(call.end_seconds)+' · '+(call.modalities??[]).map(x=>x==='audio'?'音频':'画面').join('、'):'正在读取视频信息'})
      try{return await readVideo(f,call,exec,abort)}
      catch{abort.throwIfAborted();throw new MediaError('无法解码所请求的视频片段，请检查文件或缩短时段。')}
    },abort,clock,videos))
    if(response?.ok){
      const replies=value.input.filter(item=>item.type==='video_read_call_output')
      if(!replies.some(({output})=>output?.frames?.length || output?.audio?.audio_url)){
        let videoResult='unread'
        if(replies.length)videoResult='empty'
        else if(value.input.some(item=>item.type==='video_metadata_call_output'))videoResult='metadata'
        report({model:value.model,videoResult})
      }
    }
    return response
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
    if(data.error!=null || (data.status!==undefined && data.status!=='completed'))return {response}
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
        if(event.error!=null || event.response?.error!=null || (status!==undefined && status!=='completed') || !Array.isArray(output) || !output.some(local))return passthrough()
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
// Validate the whole batch before decoding. No remote item may supply a
// reference, tool output or an alternate execution mode for the next turn.
function checkRead(call, videos) {
  if(!isRead(call) || call.execution!=='client' || typeof call.video_id!=='string' ||
      !call.video_id || (call.status!==undefined && call.status!=='completed') || call.error!=null){
    throw new MediaError('模型未返回有效的本地视频读取请求。')
  }
  const {type,video_id,...details}=call
  if('output' in call || 'arguments' in call || 'fileData' in call || 'inlineData' in call){
    throw new MediaError('视频读取请求含有无效的输入或结果。')
  }
  rejectVideoFields(details)
  if(!videos)return
  const file=videos.get(video_id)
  if(!file)throw new MediaError('视频请求不属于本次附件')
  try {videoPlan(file,call)}
  catch {throw new MediaError('视频读取参数无效，请检查时段、帧率和音轨。')}
}
export async function readRounds(request,invoke,answer,signal,clock,videos) {
  const local = item => /^(?:input_)?video(?:_|$)/i.test(item?.type) || (clock && isClock(item))
  let videoRounds=0, reads=0
  const handled=new Set()
  for(let i=0;i<(clock?256:16);i++){
    clock?.check()
    signal.throwIfAborted()
    const {response,output}=await responseTurn(await invoke(encodeBody(request,'responses')),signal,local)
    signal.throwIfAborted()
    if(!Array.isArray(output)||!output.some(local))return response
    if(output.some(isRead) && ++videoRounds>16)throw new MediaError('视频读取轮次达到上限，请缩小时间范围')
    if(response)await response.body?.cancel().catch(()=>{})
    const calls=output.filter(local)
    for(const item of output){
      if(!local(item)){
        if(item?.type==='function_call' || (answer && !['reasoning','message'].includes(item?.type))){
          throw new MediaError('同一轮包含视频和外部工具请求，请分步执行')
        }
        if(answer && ((item.status!==undefined && item.status!=='completed') || item.error!=null ||
            (item.role!==undefined && item.role!=='assistant')))throw new MediaError('视频读取响应无效。')
        rejectVideoFields(item)
        continue
      }
      if(typeof item.call_id!=='string' || !item.call_id.trim() || item.call_id.length>256 ||
          handled.has(item.call_id) || (isRead(item)&&++reads>48))throw new MediaError('工具请求重复或超过读取上限')
      handled.add(item.call_id)
      if(isClock(item)){rejectVideoFields(item);continue}
      if(!answer)throw new MediaError('本轮没有授权本地视频读取。')
      checkRead(item,videos)
    }
    request.input.push(...output)
    let used = Buffer.byteLength(JSON.stringify(request))
    checkRequestSize(used)
    for(const call of calls){
      signal.throwIfAborted()
      const {reply, next} = fitVideoReply(isClock(call) ? await clock.answer(call,signal) : await answer(call), used)
      used = next
      request.input.push(reply)
    }
  }
  if(clock)throw new MediaError('持续执行工具回合达到上限，请检查进度')
  throw new MediaError('视频读取轮次达到上限，请缩小时间范围')
}
