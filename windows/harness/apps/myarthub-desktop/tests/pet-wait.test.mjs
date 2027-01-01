import test from 'node:test'
import { ProductHostChannel } from '../src/native-channel.mjs'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// Load the two product handlers without starting Electron, a DSH Host or an account.
const shell = 'data:text/javascript,export const app={},dialog={},shell={},BrowserWindow={},nativeTheme={}'
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'electron') return { shortCircuit:true, url:shell }
    return next(name, context)
  },
})
const [{ installPetWaitEvents }, { deliverPetWait }] = await Promise.all([
  import('../src/plugin.mjs'), import('../src/services.mjs'),
]).finally(() => hooks.deregister())

function listen(request) {
  const handlers = new Map()
  installPetWaitEvents({ on: (event, listener) => handlers.set(event, listener) }, request)
  return (event, ...args) => handlers.get(event)(...args)
}

test('overlapping waits report only first pause and final resume for each session', () => {
  const calls = []
  const emit = listen((action, value) => calls.push([action, value]))
  const a = { session:{ id:'a', get header() { assert.fail() }, get name() { assert.fail() } } }
  const b = { session:{ id:'b' } }
  for (const agent of [a,b]) emit('session/event', agent.session, { type:'turn/start', get data() { assert.fail() } })
  const pause = (agent,id) => emit('agent/paused', { agent,id })
  const resume = (agent,id) => emit('agent/resumed', { agent,id })
  pause(a,'one')
  pause(a,'one')
  pause(a,'two')
  pause(b,'one')
  resume(a,'one')
  resume(a,'unknown')
  resume(b,'one')
  emit('agent/resumed', { agent:a, id:'two', cancelled:true })
  resume(a,'two')
  assert.deepEqual(calls, [
    ['pet-wait',{sessionId:'a',waiting:true}], ['pet-wait',{sessionId:'b',waiting:true}],
    ['pet-wait',{sessionId:'b',waiting:false}], ['pet-wait',{sessionId:'a',waiting:false}],
  ])
})

test('maintenance, late events and disposed agents cannot leave a turn waiting', () => {
  const calls = []
  const emit = listen((_, value) => deliverPetWait({ waiting:(...args)=>calls.push(args) }, value))
  const agent = { session:{ id:'fixture' } }
  const turn = type => emit('session/event', agent.session, {type})
  const pause = id => emit('agent/paused', {agent,id})
  pause('maintenance')
  turn('turn/start')
  pause('old')
  turn('turn/end')
  pause('outside')
  turn('turn/start')
  pause('new')
  emit('agent/resumed', {agent,id:'old'})
  assert.deepEqual(calls, [['fixture',true],['fixture',false],['fixture',true]])
  emit('agent/disposed', {agent})
  emit('agent/resumed', {agent,id:'new'})
  turn('turn/end')
  assert.deepEqual(calls.slice(3), [['fixture',false]])
})

test('main handler rejects non-boolean flags, invalid identifiers and extra fields', () => {
  const pet = {waiting:assert.fail}
  for (const value of [null, [], {}, {sessionId:'a'}, {waiting:true},
    {sessionId:'a',waiting:true,extra:1}, Object.create({sessionId:'a',waiting:true}),
    ...[1,0,null,undefined,'false',{}].map(waiting=>({sessionId:'a',waiting})),
    ...[null,1,'',' ','a\nb','x'.repeat(201)].map(sessionId=>({sessionId,waiting:true})),
  ]) assert.throws(() => deliverPetWait(pet,value), /等待状态无效/)
})

test('neither a failed nor a pending IPC or companion callback blocks the conversation', async () => {
  for (const fail of [() => { throw Error('closed') }, async () => { throw Error('offline') }, () => new Promise(()=>{})]) {
    const emit = listen(fail)
    const agent = {session:{id:'fixture'}}
    emit('session/event',agent.session,{type:'turn/start'})
    assert.equal(emit('agent/paused',{agent,id:'pause'}),undefined)
    assert.equal(emit('agent/resumed',{agent,id:'pause'}),undefined)
    assert.deepEqual(deliverPetWait({waiting:fail},{sessionId:'fixture',waiting:true}),{})
  }
  await new Promise(resolve => setImmediate(resolve))
})

test('pet wait events reach the controller through the bounded product channel',async()=>{
  const delivered=[],replies=[]
  const channel=new ProductHostChannel((name,value)=>{
    assert.equal(name,'pet-wait')
    return deliverPetWait({waiting:(id,paused)=>delivered.push([id,paused])},value)
  })
  channel.open()
  const send=paused=>channel.handle({type:'myarthub-request',requestId:'test-'+paused,action:'pet-wait',
    value:{sessionId:'mock-turn',waiting:paused}},message=>replies.push(message))
  send(true);send(false)
  await channel.idle()
  assert.deepEqual(delivered,[['mock-turn',true],['mock-turn',false]])
  assert.equal(replies.filter(r=>r.error).length,0)
  channel.close()
  send(true)
  assert.equal(delivered.length,2)
})
