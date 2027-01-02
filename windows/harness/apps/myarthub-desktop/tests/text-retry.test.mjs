import SessionStore from '../../../packages/core/session-store/lib/index.js'
import SessionData from '../../../packages/session/session-data-persisted/lib/index.js'
import * as NativeToolExecutor from '../../../packages/core/tool-registry-native/lib/index.js'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as myarthub from '../src/plugin.mjs'
import { createBroker } from '../src/broker.mjs'
import { createMediaRelay } from '../src/media-relay.mjs'
import { geminiUploads } from '../src/video-input.mjs'
import { siteCatalog } from '../src/prism-catalog.mjs'
import { sites } from '../src/prism-site.mjs'

const load = name => import('../../../packages/'+(name==='session-projection'?'session':name==='llm-retry'?'llm':'core')+'/'+name+'/lib/index.js')
const [sessions, projections, systemPrompt, agents, agentLoop, retry] = await Promise.all(
  ['session', 'session-projection', 'system-prompt', 'agent', 'agent-loop', 'llm-retry'].map(load),
)
const content = { defaults: { text: 'fixture-responses', image: 'fixture-image' }, models: [
  ...['chat', 'responses', 'messages'].map(protocol => ({
    publicId: 'fixture-' + protocol, name: protocol, kind: 'text', protocol,
    capabilities: { tools: true, vision: false }, adapter: { contextWindow: 8192, maxOutputTokens: 256 },
  })),
  { publicId: 'fixture-image', name: 'Image', kind: 'image', adapter: { sizes: ['1024x1024'], qualities: ['auto'] } },
] }
const requests = []
let media
const mediaClocks = []
let respond = () => { throw new Error('Preparing a call must not contact an upstream') }
const broker = await createBroker('https://myarthub.test', { credential: 'mahd_' + 'a'.repeat(43) }, async (url, init) => {
  requests.push({ path: url.pathname, body: JSON.parse(init.body) })
  return respond(requests.length)
}, { media: { send(body, route, dispatch, signal, clock, invoke) {
  if (!media) return dispatch(body)
  mediaClocks.push(Boolean(clock))
  return media.send(body, route, dispatch, signal, clock, invoke)
} } })
const oldSend = process.send, oldConnected = Object.getOwnPropertyDescriptor(process, 'connected')
Object.defineProperty(process, 'connected', { configurable: true, value: true })
process.send = message => queueMicrotask(async () => {
  const reply = { type: 'myarthub-reply', requestId: message.requestId }
  try {
    if (message.action === 'media-open') reply.value = await media.open(message.value)
    else if (message.action === 'media-close') media.close(message.value.token)
    else reply.value = { content, origin: broker.origin, epoch: broker.epoch, access: broker.access }
  } catch (error) { reply.error = error.message }
  process.emit('message', reply)
})
const ctx = new Context()
after(async () => {
  await ctx.fiber.dispose()
  process.send = oldSend
  if (oldConnected) Object.defineProperty(process, 'connected', oldConnected)
  else delete process.connected
  await broker.close()
})
await ctx.use(LlmRuntime)
await ctx.use(SessionStore)
await ctx.use(SessionData)
await ctx.use(projections.default)
await ctx.use(systemPrompt.default)
await ctx.use(ToolRuntime)
await ctx.use(NativeToolExecutor)
await ctx.use(agents.default)
await ctx.use(retry)
await ctx.use(agentLoop.default, {})
await myarthub.apply(ctx)

for (const protocol of ['chat', 'responses', 'messages']) {
  test(`MyArtHub ${protocol} prepared calls inherit the official bounded retry defaults`, async () => {
    const prepared = await ctx.llm.prepareCall({ provider: 'myarthub-' + protocol, model: 'fixture-' + protocol })
    assert.deepEqual(prepared.retryPolicy, {
      mode: 'normal', maxRetries: 5,
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1,
    })
  })
}

function success() {
  const item = { type: 'message', id: 'msg_retry', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Recovered text.', annotations: [] }] }
  const response = { id: 'resp_retry', status: 'completed', output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } }
  const event = (type, value) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`
  return new Response(event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
    + event('response.output_item.added', { output_index: 0, item: { ...item, content: [] } })
    + event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: 'Recovered text.' })
    + event('response.output_item.done', { output_index: 0, item })
    + event('response.completed', { response }), { headers: { 'content-type': 'text/event-stream' } })
}
function failure(status) {
  return Response.json({ error: { message: status === 401 ? 'Invalid fixture credential' : 'Temporary fixture outage',
    type: status === 401 ? 'authentication_error' : 'server_error' } }, { status })
}
async function send(id, response) {
  requests.length = 0
  respond = response
  const { agent } = await ctx.agents.create({
    sessionId: sessions.SessionId(id),
    agentOptions: { provider: 'myarthub-responses', model: 'fixture-responses' },
  })
  agent.followup(createUserMessage({
    content: [{ type: 'text', text: 'Use the original text request' }], source: { kind: 'user' },
  }))
  await agent.whenIdle()
  return { agent, events: agent.session.snapshotEvents() }
}

test('transient MyArtHub HTTP failures recover through the official retry plugin', { timeout: 60000 }, async () => {
  const { agent, events } = await send('retry-transient', attempt => attempt === 1 ? failure(503) : success())
  assert.equal(requests.length, 2)
  assert.deepEqual(requests.map(request => request.path), ['/v1/responses', '/v1/responses'])
  assert.deepEqual(requests[1].body, requests[0].body)
  assert.deepEqual(events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code), ['SERVER'])
  assert.equal(events.filter(event => event.type === 'step/start').length, 1)
  assert.deepEqual(agent.session.deriveMessages().at(-1).content, [{ type: 'text', text: 'Recovered text.' }])
  assert.equal(events.at(-1).data.reason.kind, 'completed')
})

test('MyArtHub stops after five retries instead of making a seventh request', { timeout: 60000 }, async () => {
  const { events } = await send('retry-exhausted', () => failure(503))
  assert.equal(requests.length, 6)
  const scheduled = events.filter(event => event.type === 'llm/retry')
  assert.deepEqual(scheduled.map(event => event.data.retry), [1, 2, 3, 4, 5])
  assert.ok(scheduled.every(event => event.data.maxRetries === 5 && event.data.failure.code === 'SERVER'))
  assert.equal(events.filter(event => event.type === 'step/start').length, 1)
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(events.at(-1).data.reason.error.code, 'SERVER')
})

test('MyArtHub authentication failures do not consume the automatic retry budget', { timeout: 60000 }, async () => {
  const { events } = await send('retry-auth', () => failure(401))
  assert.equal(requests.length, 1)
  assert.equal(events.filter(event => event.type === 'llm/retry').length, 0)
  assert.equal(events.at(-1).data.reason.kind, 'error')
  assert.equal(events.at(-1).data.reason.error.code, 'MYARTHUB_AUTH')
})

test('Gemini Files failures and local Astra Responses failures never replay a media turn, including Persistent', { timeout: 60000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'prism-retry-'))
  const ctrl = new AbortController()
  t.after(async () => {
    ctrl.abort()
    media = undefined
    process.emit('message', { type:'myarthub-config', value:content })
    await rm(home, { recursive:true, force:true })
  })
  const bytes = Buffer.from('offline MP4 fixture')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const folder = join(home,'attachments','v1','file-objects',hash.slice(0,2))
  await mkdir(folder,{recursive:true})
  await writeFile(join(folder,hash),bytes)
  const attachment = { name:'sample.mp4', attachmentId:'sha256:'+hash, bytes:bytes.length }
  const probe = async () => JSON.stringify({ format:{duration:'1',format_name:'mp4',tags:{major_brand:'isom'}},
    streams:[{codec_type:'video',codec_name:'h264'}] })
  const account = { origin:sites[0], credential:'fixture' }
  let uploads = 0, reply
  const files = async (url, init) => {
    uploads++
    assert.equal(url,account.origin+'/v1/files')
    assert.deepEqual(Buffer.from(await init.body.get('file').arrayBuffer()),bytes)
    return reply()
  }
  const choose = async () => 'server'
  let confirmations=0, decision='client'
  media = createMediaRelay(home, '', () => {}, ctrl.signal, async()=>{confirmations++;return decision},
    geminiUploads(account,files,choose), assert.fail, probe)
  const astra = 'gpt-6.3-astra', gemini = 'gemini-2.5-pro'
  const models = siteCatalog({data:[{id:astra,supported_endpoint_types:['openai-response']},
    {id:gemini,supported_endpoint_types:['gemini']}]}).models
  process.emit('message', {type:'myarthub-config',value:{...content,models:[...models,...content.models]}})
  const cases = [
    [503,'MEDIA_VIDEO_NO_CHANNEL',() => Response.json({error:{type:'new_api_error',code:'video_input_unavailable',message:'private-marker'}},{status:503,headers:{'retry-after':'0'}})],
    [409,'MEDIA_VIDEO_UNSUPPORTED',() => Response.json({error:{type:'new_api_error',code:'video_input_unsupported',message:'private-marker'}},{status:409})],
    [502,'MEDIA_VIDEO_SERVICE',() => new Response('private-marker',{status:502})],
    [429,'MEDIA_VIDEO_LIMITED',() => new Response('private-marker',{status:429,headers:{'retry-after':'1'}})],
    [408,'MEDIA_VIDEO_TIMEOUT',() => new Response(null,{status:408})],
    [504,'MEDIA_VIDEO_TIMEOUT',() => new Response(null,{status:504})],
    [500,'MEDIA_VIDEO_ENCODING',() => Response.json({error:{type:'video_upload_error',message:'video encoding failed'}},{status:500})],
    [413,'MEDIA_VIDEO_TOO_LARGE',() => new Response('private-marker',{status:413})],
    [401,'MEDIA_VIDEO_AUTH',() => new Response('private-marker',{status:401})],
    [407,'MEDIA_VIDEO_PROXY',() => new Response('private-marker',{status:407})],
    [421,'MEDIA_VIDEO_ROUTING',() => new Response('private-marker',{status:421})],
    [400,'MEDIA_VIDEO_UPLOAD',() => Response.json({error:{message:'HTTP 503 private-marker'}},{status:400})],
    [undefined,'MEDIA_VIDEO_OFFLINE',() => { throw new Error('offline HTTP 503 private-marker') }],
    [undefined,'MEDIA_VIDEO_TIMEOUT',() => { throw new DOMException('private-marker','TimeoutError') }],
    [undefined,'MEDIA_VIDEO_RECEIPT',() => Response.json({id:'private-marker'})],
  ]
  for (const [status,code,makeResponse] of cases) await run('gemini',gemini,undefined,status,code,makeResponse)
  for (const reasoningEffort of [undefined,'persistent']) {
    for(const status of [503,429,502,504,500]){
      respond=()=>new Response('private-marker',{status,headers:{'retry-after':'0'}})
      await run('responses',astra,reasoningEffort,status,'MEDIA_TRANSFER_STOPPED',assert.fail)
    }
    for (const action of ['server','cancel']) {
      requests.length=0
      uploads=confirmations=0
      decision=action
      respond=assert.fail
      const {agent}=await ctx.agents.create({sessionId:sessions.SessionId(action+'-'+(reasoningEffort??'normal')),
        agentOptions:{provider:'myarthub-responses',model:astra,...reasoningEffort ? {reasoningEffort} : {}}})
      agent.followup(createUserMessage({content:[{type:'file',attachment}],source:{kind:'user'}}))
      await agent.whenIdle()
      const events=agent.session.snapshotEvents()
      assert.deepEqual([requests.length,uploads,confirmations],[0,0,1])
      assert.deepEqual(events.at(-1).data.reason,{kind:'error',error:{code:'ABORTED',message:'媒体发送已取消'}})
      assert.equal(events.filter(event=>event.type==='llm/retry').length,0)
    }
    decision='client'
  }
  async function run(protocol,model,reasoningEffort,status,code,makeResponse) {
    reply = makeResponse
    uploads = confirmations = 0
    mediaClocks.length = 0
    requests.length = 0
    const id = 'video-'+(status ?? code.toLowerCase().replaceAll('_','-'))+'-'+(reasoningEffort ?? protocol)
    const {agent} = await ctx.agents.create({sessionId:sessions.SessionId(id),
      agentOptions:{provider:'myarthub-'+protocol,model,...reasoningEffort ? {reasoningEffort} : {}}})
    agent.followup(createUserMessage({content:[{type:'text',text:'test'},{type:'file',attachment}],source:{kind:'user'}}))
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    const end = events.at(-1).data.reason
    assert.equal(end.kind,'error')
    assert.equal(end.error.code,code,JSON.stringify(end))
    assert.equal(end.error.status,status)
    assert.equal(end.error.message.match(/HTTP \d+/g)?.join(),status ? 'HTTP '+status : undefined)
    assert.doesNotMatch(JSON.stringify(end),/private-marker/)
    if (status === 407 || status === 421) assert.doesNotMatch(JSON.stringify(events),/HTTP 502|"status":502/)
    assert.deepEqual(mediaClocks,[reasoningEffort === 'persistent'])
    const local=protocol==='responses'
    assert.deepEqual([uploads,requests.length,confirmations],local ? [0,1,1] : [1,0,0])
    if(local){
      assert.deepEqual(requests[0].body.tools.filter(t=>t.type==='video_read'),[{type:'video_read',execution:'client'}])
      assert.doesNotMatch(JSON.stringify(requests),/file_id|video_url|data:video|mah-media/)
    }
    assert.equal(events.filter(event => event.type === 'llm/retry').length,0)
  }
  // A challenge during inference must not let Fetch retry either protocol.
  for (const [protocol,model] of [['responses',astra],['gemini',gemini]]) {
    uploads = 0
    const id = 'files/fixture'
    reply = () => Response.json({id, expires_at:Math.floor(Date.now()/1000)+3600,
      fileData:{mimeType:'video/mp4',fileUri:'https://example.invalid/v1beta/files/fixture'}})
    for (const status of [407,421]) {
      requests.length = 0
      const headers = protocol==='responses' && status===421 ? {'x-prism-video-invalid':'1'} : {}
      respond = () => new Response('private-marker',{status,headers})
      const {agent} = await ctx.agents.create({sessionId:sessions.SessionId('model-'+status+'-'+protocol),
        agentOptions:{provider:'myarthub-'+protocol,model}})
      agent.followup(createUserMessage({content:[{type:'file',attachment}],source:{kind:'user'}}))
      await agent.whenIdle()
      const events = agent.session.snapshotEvents()
      const end = events.at(-1).data.reason
      assert.equal(requests.length,1)
      assert.equal(uploads,protocol==='responses'?0:1)
      assert.equal(end.error.code,'MEDIA_TRANSFER_STOPPED')
      assert.equal(end.error.status,status)
      assert.equal(events.filter(event => event.type === 'llm/retry').length,0)
      assert.doesNotMatch(JSON.stringify(end),/private-marker|HTTP 502/)
    }
  }
})
