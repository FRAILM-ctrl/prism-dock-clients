import assert from 'node:assert/strict'
import test from 'node:test'
import { siteCatalog, catalogRelease, needsCatalogUpgrade } from '../src/prism-catalog.mjs'
import { supportsPersistent } from '../src/persistent.mjs'
import { canReadVideo } from '../src/video-input.mjs'
import { astraFileRoute } from '../src/media-catalog.mjs'
import { astraDraftRestriction } from '../src/media-files.mjs'
import { rebase } from '../src/model-overrides.mjs'
import { enforceTokenBudget, InputLimitError } from '../src/request-tokens.mjs'

const sale = 'gpt-6.3-astra@sale'
const openai = ['openai','openai-response','anthropic']
const google = ['openai','openai-response','gemini']
function route(id, types = openai, ...declarations) {
  const data = (declarations.length ? declarations : [{}]).map(row => ({id, supported_endpoint_types:types, ...row}))
  return siteCatalog({data}).models[0]
}
const inputs = model => [model.capabilities.vision === true, model.capabilities.audio === true, canReadVideo(model)]

test('sparse listings retain Astra inputs, persistent and exact aliases', () => {
  for (const suffix of ['', '@sale', '@enterprise', '@ultra-fast', '@welfare']) {
    const id = 'gpt-6.3-astra' + suffix
    for (const types of [openai, ['openai'], []]) {
      const model = route(id, types)
      assert.equal(model.publicId, id)
      assert.equal(model.protocol, 'responses')
      assert.deepEqual(inputs(model), [true,true,true], id)
      assert.equal(supportsPersistent(model), true)
    }
  }
})

test('visual models and non-Gemini video routes use the right inputs', () => {
  for (const id of ['gpt-4o', 'gpt-5.4-mini', 'gpt-6.2-astra@max', 'claude-sonnet-4-5-20250929@max-0',
    'anthropic/claude-opus-4-6', 'claude-opus-5-5-thinking', 'grok-4.7', 'step-5-preview', 'deepseek-v4.1-flash-1214@deepseek-self']) {
    assert.equal(route(id).capabilities.vision, true, id)
  }
  assert.equal(route('claude-sonnet-4-6', ['anthropic']).capabilities.vision, true)
  for (const id of ['MiniMax-M3.1-Flash@minimax-official', 'minimax-m4@cn-low', 'glm-5.4', 'kimi-k3.1-pro']) {
    assert.deepEqual(inputs(route(id)), [true,false,true], id)
  }
})

test('Gemini native and JSON-only names both retain their multimedia inputs', () => {
  for (const id of ['gemini-helium-black@count', 'gemini-helium', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-2.5-pro@ultra',
    '[官逆]gemini-3.1-pro-video@gemini-count','[Vertex AI Express]gemini-4-argon','gemini-3.8-flash-抗截断-s1']) {
    const model = route(id, google)
    assert.equal(model.protocol, id.startsWith('[') || id.includes('抗截断') ? 'responses' : 'gemini')
    assert.deepEqual(inputs(model), [true,true,true], id)
  }
})

test('do not infer input from generation, output or an arbitrary name', () => {
  for (const id of ['unknown', 'codex-auto-review', 'deepseek-chat', 'deepseek-v4-pro', 'gpt-6.3-astra-guess',
    'gemini-4-robotics', 'gemini-2.5-flash-image', 'gemini-4-speech-tts', 'gemini-embedding-001']) {
    assert.deepEqual(inputs(route(id, id.startsWith('gemini') ? google : openai,
      { output_modalities:['image','audio','video'], architecture:{output_modalities:['image']} })), [false,false,false], id)
  }
  const rows = siteCatalog({data:[{id:'art',supported_endpoint_types:['image-generation']},
    {id:'movie',supported_endpoint_types:['openai-video']}, {id:'text'}]})
  assert.deepEqual(rows.models.map(x=>x.publicId), ['text'])
})

test('site inputs apply to the selected endpoint and full route; denials win', () => {
  for (const declaration of [
    { capabilities:['image','audio','video'] }, { input_modalities:['TEXT','IMAGE','VIDEO','AUDIO'] },
    { architecture:{input_modalities:['image','audio','video']} },
    { capabilities:{modalities:{input:['text','image','audio','video']}} },
    { supports_vision:true, supports_audio_input:true, supports_video_input:true },
    { capabilities:{image_input:true, input_audio:true, input_video:true} },
    { endpoint_capabilities:{ 'openai-response':{inputModalities:['text','image','audio','video']} } },
  ]) assert.deepEqual(inputs(route('new-model@other',openai,declaration)), [true,true,true])
  for (const denial of [
    { capabilities:{vision:false,video:false,audio:false} }, { input_modalities:['text'] },
    { capabilities:{inputModalities:['text']} }, { capabilities:[] },
  ]) assert.deepEqual(inputs(route(sale,openai,{capabilities:{vision:true}},denial)), [false,false,false])
  const separate = route(sale,openai,{supported_endpoint_types:['anthropic'],input_modalities:['text']},
    {supported_endpoint_types:['openai-response'],capabilities:{tools:false}})
  assert.deepEqual(inputs(separate),[true,true,true])
  assert.equal(separate.capabilities.tools,false)
  const {models} = siteCatalog({data:[{id:sale,input_modalities:['text']},{id:'gpt-6.3-astra@enterprise'}]})
  assert.deepEqual(models.map(inputs),[[false,false,false],[true,true,true]])
  assert.equal(supportsPersistent(route(sale,openai,{persistent:false})),false)
})

test('output-only metadata neither denies image input nor grants it to text models', () => {
  for (const row of [
    {capabilities:{image:{output:true}, audio:{output:false}, video:{output:true}}},
    {capabilities:{vision:{output:true, supported:false}}},
    {endpoint_capabilities:{'openai-response':{images:{output:true}}}},
    {capabilities:[{type:'image',output:true}]},
  ]) {
    assert.deepEqual(inputs(route(sale,openai,row)),[true,true,true])
    assert.deepEqual(inputs(route('custom',openai,row)),[false,false,false])
    assert.equal(route('custom',openai,row,{input_modalities:['image']}).capabilities.vision,true)
  }
  for (const input of [false, {supported:false}, {enabled:false}]) {
    const row={capabilities:{image:{input,output:true}}}
    assert.equal(route(sale,openai,row,{vision:true}).capabilities.vision,false)
    assert.equal(route(sale,openai,row.capabilities,{vision:true}).capabilities.vision,false)
  }
})

test('draft restrictions distinguish local-only Astra aliases from other video protocols', () => {
  const draft=(protocol,id,...files)=>astraDraftRestriction(astraFileRoute(protocol,id),files.map(file=>({file})))
  const mp4={name:'clip.MP4',size:64*1024**2}, mov={name:'clip.mov',size:1}
  for (const id of ['gpt-6.3-astra',sale,'gpt-6.3-astra@enterprise']) {
    assert.equal(draft('responses',id,mp4),undefined)
    assert.equal(draft('responses',id,{...mp4,size:mp4.size+1}),'media.limit')
    assert.equal(draft('responses',id,mp4,mov),'media.limit')
    assert.equal(draft('responses',id,mp4,{name:'sound.webm',type:'audio/webm',size:1}),undefined)
  }
  assert.equal(draft('responses','gpt-6.3-astra-sale',mp4),'media.localRoute')
  assert.equal(draft('responses','openai/gpt-6.3-astra',mov),'media.localRoute')
  assert.equal(draft('chat','qwen3-vl-plus',mov),undefined)
  assert.equal(draft('responses','mimo-v2.6-pro',mov),undefined)
  assert.equal(draft('gemini','gemini-2.5-pro',mov),undefined)
})

test('one v6 catalog refresh restores inputs without overwriting local edits', () => {
  const fresh = siteCatalog({data:[{id:sale},{id:'claude-opus-4-6'}]})
  const before = structuredClone(fresh)
  before.models[0].capabilities = {vision:false,tools:true,video:true}
  before.models[1].capabilities = {vision:false}
  const saved = {...catalogRelease(before),note:'Prism Dock /v1/models v6'}
  const local = structuredClone(before)
  local.models[0].capabilities.video = false
  local.models[1].name = 'My custom label'
  assert.equal(needsCatalogUpgrade(saved),true)
  const updated = catalogRelease(fresh,saved)
  assert.equal(needsCatalogUpgrade(updated),false)
  assert.equal(catalogRelease(fresh,updated),updated)
  const result = rebase(before,local,updated.content)
  assert.deepEqual(inputs(result.models[0]),[true,true,false])
  assert.equal(result.models[1].name,'My custom label')
  assert.equal(result.models[1].capabilities.vision,true)
})

test('context excludes embedded A/V and extracted soundtracks but keeps actual prompt text', () => {
  const budget = {input:32_000,output:4_096,contextWindow:40_000}
  const raw = 'a'.repeat(960_000)
  const audio_url = 'data:audio/wav;base64,' + raw
  const input = [
    {role:'user',content:[{type:'input_audio',audio_url},{type:'input_video',video_url:'data:video/mp4;base64,'+raw}]},
    {type:'video_read_call_output',output:{audio:{start_seconds:0,audio_url}}},
  ]
  const body = Buffer.from(JSON.stringify({input,max_output_tokens:4096}))
  assert.equal(enforceTokenBudget(body,'/v1/responses',budget),body)
  assert.throws(()=>enforceTokenBudget(Buffer.from(JSON.stringify({input:audio_url})),'/v1/responses',budget), InputLimitError)
})

test('prefer a video-capable Chat transport over Messages without rerouting text-only models', () => {
  const offered=['anthropic','openai']
  assert.equal(route('kimi-k3',offered).protocol,'chat')
  assert.equal(route('custom',offered,{endpoint_capabilities:{openai:{audio:true}}}).protocol,'chat')
  assert.equal(route('claude-opus-4-6',offered).protocol,'messages')
  assert.equal(route('kimi-k3',offered,{input_modalities:['text']}).protocol,'messages')
})
