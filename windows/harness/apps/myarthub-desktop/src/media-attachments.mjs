import { canReadVideo } from './video-input.mjs'
/** Attach only durable file blocks from user messages. Never interpret a user string as a path. */
export async function* withAttachments(options,model,stream,request,origin=()=>undefined) {
  const attachment = b => b.type==='file'?b.attachment:origin(b)
  const flags={...model?.capabilities,video:canReadVideo(model)}
  const refs=[]
  const enabled=flags?.audio===true || flags?.video===true
  if(!enabled||model.protocol==='messages'){yield* stream(options);return}
  for(const m of options.messages)if(m.role==='user'&&Array.isArray(m.content))for(const b of m.content){
    const ref=attachment(b)
    if(!ref)continue
    const name=ref.name
    if((flags.audio===true&&/\.(wav|mp3|ogg|m4a|flac|webm)$/i.test(name))||
      (flags.video&&/\.(webm|mp4|mov|mkv)$/i.test(name))) refs.push(ref)
  }
  if(!refs.length){yield* stream(options);return}
  const {markers,token}=await request('media-open',{refs,model:model.publicId,protocol:model.protocol,audio:flags.audio===true,video:flags.video===true})
  try {
    let i=0
    const messages=options.messages.map(m=>m.role!=='user'||!Array.isArray(m.content)?m:{...m,content:m.content.map(block=>{
      if(i>=refs.length||attachment(block)!==refs[i])return block
      const marker=markers[i++]
      return marker?{type:'text',text:marker}:block
    })})
    yield* stream({...options,messages})
  } finally {await request('media-close',{token}).catch(()=>{})}
}
