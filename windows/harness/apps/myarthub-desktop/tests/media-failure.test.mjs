import {test} from 'node:test'
import assert from 'node:assert/strict'
import {withAttachments} from '../src/media-attachments.mjs'

const model = {publicId:'gpt-6.3-astra', protocol:'responses'}
const clip = {type:'file', attachment:{ name:'sample.mp4',mimeType:'video/mp4',bytes:4096 }}
const audio = {type:'file', attachment:{ name:'sample.wav',mimeType:'audio/wav',bytes:256 }}
const text = {type:'text',text:'test'}
const turn = (...content) => ({role:'user',content})
const error = (code,message) => ({type:'finish',reason:{kind:'error',failure:{code,message}}})

async function outcome(messages,finish) {
  const events = []
  const stream = async function* () {
    events.push('request')
    yield finish
  }
  const native = async (action, data) => {
    events.push(action)
    const token = 'a'.repeat(36)
    if (action === 'media-open') return {markers:data.history.map((old,i)=>old ? null : '[[mah-media-'+token+'-'+i+']]'),token}
  }
  const items = await Array.fromAsync(withAttachments({messages},model,stream,native))
  assert.equal(items.length,1)
  return {item:items[0],events}
}

test('the two observed gateway failures are distinguishable, non-retryable and redact arbitrary upstream payloads', async () => {
  const cases = [
    ['SERVER','myarthub-responses API error (503): invalid video_url content at index 0: json: cannot unmarshal string into Go value of type v2.VideoContent','MEDIA_VIDEO_FORMAT'],
    ['INVALID_REQUEST','myarthub-responses API error (400): {"code":"MEDIA_INPUT_ERROR","message":"整片上传未完成（HTTP 503），请检查站点支持。未自动重传。"}','MEDIA_VIDEO_UPLOAD'],
  ]
  for (const [code,message,expected] of cases) {
    const {item,events} = await outcome([turn(text,clip,audio)],error(code,message+' trace=private-marker'))
    assert.equal(item.reason.failure.code,expected)
    assert.equal(item.reason.failure.status,503)
    assert.match(item.reason.failure.message,/HTTP 503/)
    assert.doesNotMatch(JSON.stringify(item),/private-marker|Go value|HTTP 400/)
    assert.deepEqual(events,['media-open','request','media-close'])
  }
})

test('only the allowlisted upload reason and actual gateway status survive the local error wrapper',async()=>{
  const cases=[
    ['整片上传未完成（HTTP 503），站点的视频授权服务暂不可用。未自动重传。','站点的视频授权服务暂不可用 (HTTP 503)'],
    ['整片上传未完成（HTTP 503），ignored-private','未确认原视频上传成功，未自动重传或改用本地读取。 (HTTP 503)'],
    ['视频上传结果未知，未自动重传。请检查网络。','未确认原视频上传成功，未自动重传或改用本地读取。'],
  ]
  for(const [message,expected] of cases) {
    const {item}=await outcome([turn(clip)],error('INVALID_REQUEST','API error (400): '+JSON.stringify({code:'MEDIA_INPUT_ERROR',message})))
    assert.deepEqual(item.reason.failure,{code:'MEDIA_VIDEO_UPLOAD',message:expected,...expected.includes('503')?{status:503}:{}})
  }
})

test('the SDK response status wins over arbitrary body text, including a contradictory envelope', async () => {
  const cases = [
    [{code:'SERVER',status:502,message:'HTTP 503 from inner transport'}, 'MEDIA_TRANSFER_STOPPED', 502],
    [{code:'SERVER',status:502,message:'MEDIA_INPUT_ERROR 整片上传未完成（HTTP 503），private-marker'}, 'MEDIA_TRANSFER_STOPPED', 502],
    [{code:'SERVER',message:'provider says HTTP 503 in a note'}, 'MEDIA_TRANSFER_STOPPED', undefined],
    [{code:'SERVER',status:200,message:'not a status'}, 'MEDIA_TRANSFER_STOPPED', undefined],
    [{code:'SERVER',status:503,message:JSON.stringify({error:{
      code:'MEDIA_INPUT_ERROR',type:'video_upload_error',upload_reason:'unsupported',status:409,message:'private-marker',
    }})}, 'MEDIA_VIDEO_UPLOAD', 503],
    [{code:'SERVER',status:502,message:JSON.stringify({error:{
      code:'MEDIA_INPUT_ERROR',type:'video_upload_error',upload_reason:'unsupported',status:409,message:'private-marker',
    }})}, 'MEDIA_VIDEO_UPLOAD', 502],
    [{code:'SERVER',status:502,message:JSON.stringify({error:{
      code:'MEDIA_INPUT_ERROR',type:'video_upload_error',upload_reason:'unknown',wire_status:502,status:503,message:'private-marker',
    }})}, 'MEDIA_VIDEO_UPLOAD', 502],
    [{code:'INVALID_REQUEST',status:400,message:JSON.stringify({error:{
      code:'MEDIA_INPUT_ERROR',type:'video_upload_error',upload_reason:'auth',message:'private-marker',
    }})}, 'MEDIA_VIDEO_AUTH', undefined],
    [{code:'SERVER',status:503,message:'API error (503): '+JSON.stringify({
      code:'MEDIA_INPUT_ERROR',type:'video_upload_error',upload_reason:'unavailable',status:503,message:'private-marker',
    })}, 'MEDIA_VIDEO_NO_CHANNEL', 503],
  ]
  for(const [original,code,status] of cases) {
    const input = {type:'finish',reason:{kind:'error',failure:original}}
    const mislabeled = {type:'file',attachment:{...clip.attachment,mimeType:'audio/mp4'}}
    const {item}=await outcome([turn(mislabeled)],input)
    assert.equal(item.reason.failure.code,code)
    assert.equal(item.reason.failure.status,status)
    assert.equal(item.reason.failure.message.match(/HTTP \d+/g)?.join(),status ? 'HTTP '+status : undefined)
    assert.doesNotMatch(JSON.stringify(item),/private-marker|HTTP 400/)
  }
})

test('a quoted legacy upload diagnostic cannot rewrite an actual HTTP 400', async () => {
  for (const message of [
    'API error (400): MEDIA_INPUT_ERROR 整片上传未完成（HTTP 503），private-marker',
    JSON.stringify({error:{code:'OTHER',message:'MEDIA_INPUT_ERROR 整片上传未完成（HTTP 503），private-marker'}}),
    JSON.stringify({error:{code:'MEDIA_INPUT_ERROR',message:'quoted 整片上传未完成（HTTP 503），private-marker'}}),
  ]) {
    const failure={code:'SERVER',status:400,message}
    const {item}=await outcome([turn(clip)],{type:'finish',reason:{kind:'error',failure}})
    assert.deepEqual(item.reason.failure,{code:'MEDIA_TRANSFER_STOPPED',status:400,message:'SERVER (HTTP 400)'})
  }
})

test('cancelling the video chooser is not a gateway rejection', async () => {
  const body=JSON.stringify({error:{code:'MEDIA_INPUT_ERROR',type:'media_cancelled',message:'已取消发送视频'}})
  const {item,events}=await outcome([turn(clip)],error('INVALID_REQUEST','API error (400): '+body))
  assert.equal(item.reason.kind,'aborted')
  assert.doesNotMatch(JSON.stringify(item),/HTTP|400/)
  assert.deepEqual(events,['media-open','request','media-close'])
})

test('the retry loop cannot automatically re-open an active media ticket on transient failures',async () => {
  for (const media of [audio,clip]) {
    for (const code of ['RATE_LIMIT','SERVER','TIMEOUT','TRANSPORT','INVALID_TOOL_ARGUMENTS','EMPTY_RESPONSE']) {
      const {item,events}=await outcome([turn(text,media)],error(code,'opaque'))
      assert.deepEqual(item.reason.failure,{code:'MEDIA_TRANSFER_STOPPED',message:code})
      assert.deepEqual(events,['media-open','request','media-close'])
    }
  }
})

test('text, history-only references, explicit aborts, non-transient errors and successful finishes retain their semantics',async () => {
  const transient = error('SERVER','temporary')
  assert.equal((await outcome([turn(text)],transient)).item,transient)
  assert.equal((await outcome([turn(clip),turn(text)],transient)).item,transient)
  for(const item of [error('AUTH','auth'),error('CONTEXT_WINDOW_EXCEEDED','full'),
    {type:'finish',reason:{kind:'aborted'}},{type:'finish',reason:{kind:'stop'}}]) {
    assert.equal((await outcome([turn(text,clip)],item)).item,item)
  }
})
