import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { sites } from '../src/prism-site.mjs'

// Keep the real policy, settings store and chromiumFetch. Only Electron is simulated.
const hooks=registerHooks({
  resolve(specifier,context,next) {
    if(specifier!=='electron') return next(specifier,context)
    return {shortCircuit:true,url:'data:text/javascript,export const net={request:options=>options.session.request(options)}'}
  },
})
const {ProductNetwork}=await import('../src/network.mjs').finally(()=>hooks.deregister())
const targets=sites.map(site=>site+'/client-gateway/windows/health')
const manual={mode:'manual',protocol:'https',host:'proxy.invalid',port:8443,username:'operator',bypass:''}
const challenge={isProxy:true,host:manual.host,port:manual.port}
const protection={
  isEncryptionAvailable:()=>true,
  encryptString:value=>Buffer.from(value.split('').reverse().join('')),
  decryptString:value=>value.toString().split('').reverse().join(''),
}

async function fixture(environment={}) {
  const directory=await mkdtemp(join(tmpdir(),'prism-probe-'))
  const jars=[],requests=[],mock={status:204}
  const sessions={
    fromPartition(name,options) {
      const jar={
        name,options,cleaned:[],
        setPermissionRequestHandler(handler){this.permissions=handler},
        async setProxy(config){
          this.config=config
          if(mock.setupError) throw mock.setupError
        },
        async resolveProxy(url){
          if(mock.error) throw mock.error
          if(this.config.mode==='direct') return 'DIRECT'
          return 'PROXY operator:hidden@proxy.invalid:8443; DIRECT'
        },
        async closeAllConnections(){this.cleaned.push('connections')},
        async clearAuthCache(){
          this.cleaned.push('auth')
          if(mock.cleanupError) throw mock.cleanupError
        },
        async clearStorageData(){this.cleaned.push('storage')},
        request(options) {
          const req=new EventEmitter()
          const record={options,replies:[],headers:[]}
          requests.push(record)
          req.setHeader=(name,value)=>record.headers.push([name,value])
          req.abort=()=>{record.aborted=true}
          req.end=()=>{
            for(const info of mock.challenges??[]) req.emit('login',info,(...args)=>record.replies.push(args))
            if(mock.transportError) return req.emit('error',mock.transportError)
            const body=Readable.from([])
            req.emit('response',Object.assign(body,{statusCode:mock.status,headers:mock.headers??{}}))
          }
          return req
        },
      }
      jars.push(jar)
      return jar
    },
  }
  const create=()=>new ProductNetwork({directory,environment,sessions,protection}).initialize()
  return {network:await create(),create,directory,jars,requests,mock}
}

function assertReleased(jar) {
  assert.ok(!jar.name.startsWith('persist:'))
  assert.deepEqual(jar.options,{cache:false})
  assert.deepEqual(jar.cleaned.sort(),['auth','connections','storage'])
}

test('direct draft targets only the built-in gateways, preserving live system sessions, storage and traffic',async()=>{
  const {network,jars,directory,requests,mock}=await fixture()
  const before=network.state()
  const live=network.sessionFor(targets[0])
  assert.equal(live.config.mode,'system')
  mock.status=200
  mock.headers={'content-type':['text/html; charset=UTF-8']}
  mock.challenges=[challenge]
  const results=await network.detect({mode:'direct',url:'https://outside.invalid/',headers:{Authorization:'ignored'},optimization:'compress'})
  assert.equal(targets.length,5)
  assert.deepEqual(requests.map(r=>r.options.url),targets)
  assert.deepEqual(results.map(r=>r.url),targets)
  for(const result of results){
    assert.equal(result.source,'direct')
    assert.equal(result.proxy,'DIRECT')
    assert.equal(result.ok,false)
    assert.equal(result.status,200)
    assert.match(result.message,/网页.*204/u)
  }
  const probe=jars.at(-1)
  assert.deepEqual(probe.config,{mode:'direct'})
  assertReleased(probe)
  for(const {options,replies,headers,aborted} of requests){
    assert.equal(options.session,probe)
    assert.equal(options.redirect,'error')
    assert.equal(options.useSessionCookies,false)
    assert.equal(options.method,'GET')
    assert.deepEqual(headers,[])
    assert.deepEqual(replies,[[]])
    assert.equal(aborted,true)
  }
  assert.equal(network.sessionFor(targets[0]),live)
  assert.deepEqual(network.state(),before)
  assert.deepEqual(await readdir(directory),[])
  assert.ok([...network.routes.values()].every(jar=>jar!==probe&&!jar.cleaned.length))
  mock.status=204
  mock.headers={}
  const again=await network.detect({mode:'auto'})
  assert.ok(again.every(r=>r.source==='system'&&r.ok))
  assert.equal(jars.at(-1).config.mode,'system')
  assert.notEqual(jars.at(-1),live)
  assert.equal(new Set(jars.map(j=>j.name)).size,jars.length)
  assertReleased(jars.at(-1))
})

test('auto combines explicit proxy credentials with per-site NO_PROXY without leaking them into results',async()=>{
  const {network,requests,mock}=await fixture({HTTPS_PROXY:'https://env-user:env-pass@proxy.invalid:8443',NO_PROXY:new URL(sites[0]).hostname})
  mock.challenges=[challenge]
  const results=await network.detect({mode:'auto',password:'ignored'})
  assert.ok(results.every(r=>r.ok&&r.source==='environment'))
  assert.equal(requests[0].options.session.config.mode,'direct')
  assert.deepEqual(requests[0].replies,[[]])
  assert.deepEqual(requests[1].options.session.config,{mode:'fixed_servers',proxyRules:'https://proxy.invalid:8443'})
  assert.deepEqual(requests[1].replies,[['env-user','env-pass']])
  assert.doesNotMatch(JSON.stringify(results),/env-user|env-pass|hidden|operator|proxy\.invalid/u)
  for(const jar of new Set(requests.map(r=>r.options.session))) assertReleased(jar)
})

test('manual draft binds saved password to protocol, host, port, account and an exact proxy challenge',async()=>{
  const {network,directory,requests,mock}=await fixture()
  const saved=await network.save({...manual,password:'saved-pass'})
  const onDisk=await readFile(join(directory,'network.json'),'utf8')
  assert.equal(saved.pendingRestart,true)
  assert.equal(saved.activeSource,'system')
  const input={...manual,keepPassword:true}
  for(const change of [{protocol:'http'},{host:'other.invalid'},{port:443},{username:'another'}]){
    await assert.rejects(network.detect({...input,...change}),/密码/u)
  }
  assert.equal(requests.length,0)
  mock.challenges=[{...challenge,isProxy:false},{...challenge,host:'other.invalid'},{...challenge,port:443},challenge,challenge]
  const results=await network.detect({...input,bypass:new URL(sites[0]).hostname})
  assert.ok(results.every(r=>r.source==='manual'&&r.ok))
  assert.deepEqual(requests[0].replies,[[],[],[],[],[]])
  assert.deepEqual(requests[1].replies,[[],[],[],['operator','saved-pass'],[]])
  assert.doesNotMatch(JSON.stringify({results,saved,onDisk}),/saved-pass|hidden/u)
  const second=await network.detect({...manual,password:'new%密码'})
  assert.deepEqual(requests.at(-1).replies[3],['operator','new%密码'])
  assert.notEqual(requests.at(-1).options.session,requests[1].options.session)
  assert.doesNotMatch(JSON.stringify(second),/new%|operator|hidden/u)
  assert.deepEqual(network.state(),saved)
  assert.equal(await readFile(join(directory,'network.json'),'utf8'),onDisk)
  assert.equal(network.route(targets[0]),'system')
})

test('saving only changes the next launch, including a password-only edit and reversion',async()=>{
  const {network,create}=await fixture()
  assert.equal((await network.save({mode:'direct'})).pendingRestart,true)
  assert.equal((await network.save({mode:'auto',optimization:'off'})).pendingRestart,false)
  await network.save({...manual,password:'first'})
  const restarted=await create()
  assert.equal(restarted.state().activeSource,'manual')
  assert.equal(restarted.state().pendingRestart,false)
  const live=restarted.sessionFor(targets[0])
  assert.equal((await restarted.save({...manual,password:'second'})).pendingRestart,true)
  assert.equal(restarted.sessionFor(targets[0]),live)
  assert.equal((await restarted.save({...manual,password:'first'})).pendingRestart,false)
})

test('a broken startup proxy cannot block direct diagnostics or silently turn invalid drafts into direct requests',async()=>{
  const {network,requests,jars}=await fixture({HTTPS_PROXY:'invalid'})
  assert.equal(network.state().activeSource,'invalid')
  for(const value of [undefined,{mode:'unknown'},{mode:'auto'},{mode:'manual',port:0}]){
    await assert.rejects(network.detect(value))
  }
  assert.equal(jars.length,0)
  assert.equal(requests.length,0)
  assert.ok((await network.detect({mode:'direct'})).every(r=>r.ok&&r.source==='direct'))
  assert.equal((await network.save({mode:'direct'})).pendingRestart,true)
  assert.throws(()=>network.sessionFor(targets[0]),/HTTPS_PROXY/u)
})

test('setup, PAC and TLS failures release only the temporary session and never expose raw errors',async()=>{
  const {network,jars,mock}=await fixture()
  const live=network.sessionFor(targets[0])
  for(const [key,reason,stage] of [['setupError','ERR_PROXY_CONNECTION_FAILED','proxy'],['error','ERR_PAC_SCRIPT_FAILED','proxy'],['transportError','ERR_CERT_AUTHORITY_INVALID','certificate']]){
    mock[key]=new Error(reason+' sensitive-detail')
    const results=await network.detect({mode:'auto'})
    assert.ok(results.every(r=>!r.ok&&r.stage===stage))
    assert.doesNotMatch(JSON.stringify(results),/sensitive-detail/u)
    assertReleased(jars.at(-1))
    delete mock[key]
  }
  assert.deepEqual(live.cleaned,[])
})

test('an incomplete teardown cannot report a successful probe or prevent other cleanup',async()=>{
  const {network,jars,mock}=await fixture()
  mock.cleanupError=new Error('private-detail')
  await assert.rejects(network.detect({mode:'direct'}),error=>{
    assert.equal(error.stage,'cleanup')
    assert.doesNotMatch(error.message,/private-detail/u)
    return true
  })
  assertReleased(jars.at(-1))
  assert.ok([...network.routes.values()].every(jar=>!jar.cleaned.length))
})
