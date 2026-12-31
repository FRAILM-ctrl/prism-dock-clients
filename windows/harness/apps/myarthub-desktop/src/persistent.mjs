import { checkRequestSize } from './inference-limits.mjs'
import { fixedReasoning } from './model-efforts.mjs'
/** Per-request switch for the authenticated loopback broker. Never forwarded to a provider. */
export const persistentHeader = 'x-myarthub-persistent'
export const persistentTimeoutMs = 24 * 60 * 60 * 1000

/** Model managers can opt other Responses models in or hide this option on Astra. */
export function supportsPersistent(model) {
  if (model?.protocol !== 'responses' || fixedReasoning(model)) return false
  const enabled = model.capabilities?.persistent
  if (enabled !== undefined) return enabled === true
  const base = model.publicId?.split('@', 1)[0]
  return base === 'gpt-6.3-astra' || base === 'gpt-6.3-astra-sale'
}

/** Advertise a separate choice without extending pi-ai's fixed reasoning level enum. */
export function persistentChoice(info, model) {
  if (!supportsPersistent(model)) return info
  const efforts = info.reasoning?.efforts ?? []
  return { ...info, reasoning: { ...info.reasoning,
    efforts: [...efforts, { id: 'persistent', name: 'Persistent · 24h' }],
  } }
}

const clock = { type:'namespace', name:'clock', description:'Local time and cancellable waits.', tools:[
  {type:'function',name:'curr_time',description:'Read current UTC time and remaining task budget.',strict:false,
    parameters:{type:'object',properties:{},additionalProperties:false}},
  {type:'function',name:'sleep',description:'Wait locally when necessary. User input interrupts the wait. Returns actual elapsed milliseconds.',strict:false,
    parameters:{type:'object',properties:{duration_ms:{type:'integer',minimum:1,maximum:43200000}},required:['duration_ms'],additionalProperties:false}}
] }

export function persistentRequest(body, deadline = Date.now()+persistentTimeoutMs) {
  const request = JSON.parse(body)
  const reasoning = request.reasoning && typeof request.reasoning === 'object' && !Array.isArray(request.reasoning)
    ? { ...request.reasoning } : {}
  delete reasoning.effort
  reasoning.context ??= 'all_turns'
  const experimental = reasoning.experimental && typeof reasoning.experimental === 'object' && !Array.isArray(reasoning.experimental)
    ? { ...reasoning.experimental } : {}
  const persistent = experimental.persistent && typeof experimental.persistent === 'object' && !Array.isArray(experimental.persistent)
    ? { ...experimental.persistent } : {}
  persistent.deadline = '24h'
  experimental.persistent = persistent
  reasoning.experimental = experimental
  request.reasoning = reasoning
  request.stream = true
  request.store = false
  request.parallel_tool_calls = false
  delete request.previous_response_id
  request.tools = (request.tools ?? []).filter(tool=>tool.type!=='clock')
  request.include = [...new Set([...(request.include ?? []),'reasoning.encrypted_content'])]
  const text = [
    '<myarthub_persistent>',
    'Work toward the requested outcome across tool calls. Continue while there is a useful, authorized next step. Check results against the request and correct mistakes. If blocked, try a safe alternative or explain what is missing.',
    'Respect user changes, approval requirements, and workspace limits. Never repeat an uncertain paid or destructive operation. Do not use time as a reason to expand scope.',
    'Use the local clock for time checks and necessary waits. Call clock tools separately from other tools. Finish promptly when verified. Do not wait merely to consume the budget.',
    'Task deadline (UTC): '+new Date(deadline).toISOString(),
    '</myarthub_persistent>'
  ].join('\n')
  const input = Array.isArray(request.input) ? request.input : [{type:'message',role:'user',content:request.input ?? ''}]
  request.input = [{type:'additional_tools',role:'developer',tools:[clock]},
    {type:'message',role:'developer',content:[{type:'input_text',text}]}, ...input]
  const encoded = Buffer.from(JSON.stringify(request))
  checkRequestSize(encoded.length)
  return encoded
}

export function isClock(call) {
  return call?.type==='function_call' && call.namespace==='clock' && ['sleep','curr_time'].includes(call.name)
}

export class TaskClock {
  constructor(deadline, change = ()=>{}) {
    this.deadline = deadline
    this.change = change
    this.controller = new AbortController()
    this.signal = this.controller.signal
    this.timer = setTimeout(()=>this.stop(),Math.max(0,deadline-Date.now()))
    this.timer.unref?.()
  }
  check() {
    if (Date.now()>=this.deadline) this.stop()
    this.signal.throwIfAborted()
  }
  wake() { this.waiter?.() }
  stop(message='Persistent 任务已停止或达到截止时间') {
    clearTimeout(this.timer)
    this.controller.abort(new Error(message))
  }
  async answer(call,signal) {
    this.check()
    signal.throwIfAborted()
    if(!isClock(call)) throw new Error('未知时间工具')
    const result = output=>({type:'function_call_output',call_id:call.call_id,output:JSON.stringify(output)})
    const now = ()=>({utc:new Date().toISOString(),remaining_ms:Math.max(0,this.deadline-Date.now())})
    if(call.name==='curr_time')return result(now())
    let args
    try { args=JSON.parse(call.arguments) } catch { return result({error:'Invalid JSON'}) }
    const duration=args?.duration_ms
    if(!Number.isSafeInteger(duration)||duration<1||duration>43200000)return result({error:'duration_ms must be 1..43200000'})
    if(this.waiter)return result({error:'Already waiting'})
    const start=Date.now()
    this.until=Math.min(start+duration,this.deadline)
    const combined=AbortSignal.any([signal,this.signal])
    try {
      const interrupted=await new Promise((resolve,reject)=>{
        const finish=()=>{
          clearTimeout(timer)
          combined.removeEventListener('abort',cancel)
          resolve(Date.now()<this.until)
        }
        const cancel=()=>{clearTimeout(timer);reject(combined.reason)}
        const timer=setTimeout(finish,this.until-start)
        this.waiter=finish
        combined.addEventListener('abort',cancel,{once:true})
        this.change()
      })
      this.check()
      signal.throwIfAborted()
      return result({...now(),elapsed_ms:Date.now()-start,interrupted})
    } finally {
      this.waiter=undefined
      this.until=undefined
      this.change()
    }
  }
}
