import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBroker} from '../src/broker.mjs'
import {TaskClock,persistentRequest,persistentHeader,persistentTimeoutMs} from '../src/persistent.mjs'
import {TaskClocks} from '../src/task-clocks.mjs'
import {readRounds} from '../src/media-relay.mjs'

const call=(n,ms)=>({type:'function_call',namespace:'clock',name:ms?'sleep':'curr_time',arguments:JSON.stringify(ms?{duration_ms:ms}:{}),call_id:'call_'+n})
const reply=(output,n)=>new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output}})+'\n\n',{headers:{'content-type':'text/event-stream','x-request-id':'r'+n}})
const body=JSON.stringify({model:'gpt-6.3-astra',input:'probe',reasoning:{effort:'high'},tools:[{type:'function',name:'test'}]})
async function registry(t) {
  const dir=await mkdtemp(join(tmpdir(),'mah-clock-'))
  const state=new TaskClocks(join(dir,'deadlines.json'),()=>{})
  t.after(async()=>{await state.close();await rm(dir,{recursive:true})})
  return state
}

test('one malformed deadline does not discard later history or resume a previous task', async t => {
  const clocks=await registry(t)
  await writeFile(clocks.file,JSON.stringify([['a',123],null,{},['bad',-1],['b',456]]))
  await clocks.load()
  assert.deepEqual([...clocks.history],[['a',123],['b',456]])
  assert.deepEqual(clocks.snapshot(),[])
  assert.throws(()=>clocks.use('b'),/no longer active/)
})

test('twenty clock rounds retain tool IDs, encrypted state and original deadline, then stop',async t=>{
  const tasks=await registry(t)
  tasks.begin('main')
  const receipts=[]
  let n=0
  const broker=await createBroker('https://fixture.invalid',{credential:'test'},async(_,init)=>{
    const d=JSON.parse(init.body)
    assert.equal(d.reasoning.effort,undefined)
    assert.equal(d.reasoning.context,'all_turns')
    assert.deepEqual(d.reasoning.experimental,{persistent:{deadline:'24h'}})
    assert.equal(d.input[0].type,'additional_tools')
    assert.equal(d.input[0].tools[0].name,'clock')
    assert.equal(d.input[1].content[0].text.includes(new Date(tasks.use('main').deadline).toISOString()),true)
    assert.deepEqual(d.tools,[{type:'function',name:'test'}])
    assert.equal(d.input.length,3+n*3)
    if(n){
      assert.equal(d.input.at(-1).call_id,'call_'+n)
      assert.equal(d.input.at(-2).namespace,'clock')
      assert.equal(d.input.at(-3).encrypted_content,'opaque'+n)
      if(n===1)assert.ok(JSON.parse(d.input.at(-1).output).elapsed_ms>=15)
    }
    n++
    return reply(n<=20?[{type:'reasoning',encrypted_content:'opaque'+n},call(n,n===1?25:0)]:[{type:'message',content:[]}],n)
  },{clockFor:id=>tasks.use(id),onTextReceipt:(_,id)=>receipts.push(id)})
  t.after(()=>broker.close())
  const response=await fetch(broker.origin+'/v1/responses',{method:'POST',headers:{authorization:'Bearer '+broker.access,
    'x-myarthub-epoch':broker.epoch,[persistentHeader]:'1','x-myarthub-conversation':Buffer.from('main').toString('base64url')},body})
  assert.match(await response.text(),/message/)
  assert.equal(n,21)
  assert.equal(new Set(receipts).size,21)
})
test('deadline survives multiple steps, nested sessions, edits and restart without auto-resume',async t=>{
  const tasks=await registry(t)
  tasks.begin('a')
  const a=tasks.use('a')
  tasks.begin('b','a');tasks.begin('c','b');tasks.begin('d')
  assert.equal(tasks.use('c').deadline,a.deadline)
  assert.equal(tasks.use('a'),a)
  assert.notEqual(tasks.use('d'),a)
  await tasks.close()
  await tasks.load()
  assert.equal(tasks.history.get('a'),a.deadline)
  assert.deepEqual(tasks.snapshot(),[])
  assert.throws(()=>tasks.use('a'))
})
test('stop, new input and account closure break sleep without another dispatch',async t=>{
  for(const mode of ['abort','interrupt','close']){
    const tasks=await registry(t)
    tasks.begin('id')
    const clock=tasks.use('id')
    const ac=new AbortController()
    let count=0
    const p=readRounds(JSON.parse(persistentRequest(body)),async()=>reply([call(++count,120000)],count),null,ac.signal,clock)
    await new Promise(resolve=>setTimeout(resolve,30))
    assert.ok(tasks.snapshot()[0].until)
    if(mode==='abort')ac.abort()
    if(mode==='interrupt')tasks.interrupt('id')
    if(mode==='close')void tasks.close()
    await assert.rejects(p)
    assert.equal(count,1)
  }
})
test('24h deadline expires mid-wait without renewed budget',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100})
  const clock=new TaskClock(Date.now()+persistentTimeoutMs)
  t.mock.timers.tick(persistentTimeoutMs-10)
  const p=clock.answer(call(1,4000),clock.signal)
  assert.equal(clock.until,100+persistentTimeoutMs)
  t.mock.timers.tick(11)
  await assert.rejects(p)
  assert.throws(()=>clock.check())
})
test('a combined video and time request gets both results, errors are passed through once',async()=>{
  const clock=new TaskClock(Date.now()+5000)
  let n=0
  const result=await readRounds(JSON.parse(persistentRequest(body)),async b=>{
    if(++n===1)return reply([call(1),{type:'video_metadata_call',execution:'client',video_id:'video_1',call_id:'v'}],1)
    assert.deepEqual(JSON.parse(b).input.slice(-2).map(x=>x.call_id),['call_1','v'])
    return new Response('provider error',{status:400})
  },async()=>({type:'video_metadata_call_output',call_id:'v'}),clock.signal,clock)
  assert.equal(await result.text(),'provider error')
  assert.equal(n,2)
  clock.stop()
})
