import test from 'node:test'
import { mkdtemp, readFile, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccountVault } from '../src/vault.mjs'
import assert from 'node:assert/strict'
import { siteIdentity, sites } from '../src/prism-site.mjs'
import { createSiteTransport } from '../src/site-transport.mjs'
import { OwnedJobs } from '../src/owned-jobs.mjs'

const origin = sites[0]
const rows = { data: [{ id: 'gpt-4o', supported_endpoint_types: ['openai'] }] }
const models = '/v1/models'
const identity = (tag, id=7, host=origin) => siteIdentity(host, 'sk-local-test-' + tag, id, 900000)
function setup({ authorize, account = identity('old'), respond, save, now=()=>10000 }={}) {
  const calls = [], prompts = [], stored = [], notes = []
  const jobs = new OwnedJobs(), controller = new AbortController()
  const transport = async (url, opts) => {
    const pathname = new URL(url).pathname
    assert.ok(pathname.startsWith('/client-gateway/windows/'))
    const entry = { path: pathname.slice('/client-gateway/windows'.length), method: opts.method, auth: new Headers(opts.headers).get('authorization') }
    calls.push(entry)
    if (respond) return respond(entry)
    return entry.auth === 'Bearer sk-local-test-new' ? Response.json(rows) : new Response(null,{status:401})
  }
  const fetch = createSiteTransport({account, transport, authorize:async (signal,browser)=>{prompts.push(1);return authorize ? authorize(signal,browser) : identity('new')},
    lifetime:()=>controller.signal, track:fn=>jobs.run(fn), notify:s=>notes.push(s), now,
    vault:{save:async value=>{if(save)await save(value);stored.push(value.account.id)}}})
  const send=(path='/v1/responses', host=origin,signal=controller.signal)=>fetch(host+path,{method:path===models?'GET':'POST', headers:{authorization:'Bearer '+account.credential,
    ...(path==='/v1/files' ? {'x-prism-video-model':'gemini-2.5-pro'} : {})},signal})
  return {account,send,controller,prompts,stored,calls,jobs,notes}
}
test('healthy calls do not poll the site, upstream denial and network failures keep the grant',async()=>{
  for(const status of [200,403,429,500,503]){
    const f=setup({respond:()=>new Response(null,{status})})
    assert.equal((await f.send()).status,status);assert.equal(f.calls.length,1);assert.equal(f.prompts.length,0)
  }
  const f=setup({respond:()=>{throw Error('offline')}})
  await assert.rejects(f.send(),/offline/);assert.equal(f.prompts.length,0);assert.equal(f.stored.length,0)
})
test('upstream 401 with working catalog preserves account and original error; concurrent probes coalesce', async()=>{
  const f=setup({respond:c=>c.path===models?Response.json(rows):new Response('channel',{status:401})})
  const results=await Promise.all([f.send(),f.send(),f.send()]);assert.equal(await results[0].text(),'channel')
  assert.equal(f.calls.filter(c=>c.path===models).length,1);assert.equal(f.prompts.length,0);assert.equal(f.stored.length,0)
})
test('simultaneous rejected generation requests authorize exactly once, and are never replayed',async()=>{
  const f=setup();const path='/v1beta/models/demo:generateContent'
  const result=await Promise.all([f.send(),f.send(path),f.send('/v1/files')]);assert.deepEqual(result.map(r=>r.status),[401,401,401])
  assert.equal(f.prompts.length,1);assert.deepEqual(f.stored,['user:7']);assert.equal(f.calls.filter(c=>c.method==='POST').length,3)
  assert.equal((await f.send()).status,200);assert.equal(f.calls.at(-1).auth,'Bearer sk-local-test-new')
})
test('cached grant past its check date is verified before the first chargeable operation', async()=>{
  const f=setup({now:()=>950000});assert.equal((await f.send()).status,200)
  assert.deepEqual(f.calls.map(c=>c.method),['GET','GET','POST']);assert.equal(f.calls.at(-1).auth,'Bearer sk-local-test-new')
})
test('clock skew cannot revoke a working grant or force sign in on every request',async()=>{
  const f=setup({now:()=>950000,respond:()=>Response.json(rows)});await f.send();await f.send();assert.equal(f.prompts.length,0);assert.deepEqual(f.calls.map(c=>c.method),['GET','POST','POST'])
})
test('model list uses the validated response from the replacement, without an extra fetch',async()=>{
  const f=setup();const res=await f.send(models);assert.deepEqual(await res.json(),rows);assert.equal(f.calls.length,2);assert.equal(f.stored.length,1)
})
test('manual API keys and unrelated destinations never initiate browser login',async()=>{
  const manual=setup({account:siteIdentity(origin,'sk-local-manual-only')});await manual.send();assert.equal(manual.prompts.length,0);assert.equal(manual.calls.length,1)
  const f=setup();await f.send('/api/desktop/exchange');assert.equal(f.prompts.length,0);assert.equal(f.calls.length,1)
})
test('denial, different identity, invalid catalog or failed protected save preserve the original account',async()=>{
  for(const options of [{authorize:()=>null},{authorize:()=>identity('new',8)},{authorize:()=>identity('new',7,sites[1])},{save:()=>{throw Error('storage unavailable')}},{respond:c=>c.auth.endsWith('new')?Response.json({data:[]}):new Response(null,{status:401})}]){
    const f=setup(options);await f.send();assert.equal(f.account.credential,identity('old').credential);assert.equal(f.stored.length,0);assert.equal(f.prompts.length,1)
  }
})
test('offline or forbidden confirmation does not clear credentials or open a browser',async()=>{
  for(const status of [0,403,429,502]){
    const f=setup({respond:c=>{if(c.path===models&&!status)throw Error('offline');return new Response(null,{status:c.path===models?status:401})}})
    await f.send();assert.equal(f.prompts.length,0);assert.equal(f.stored.length,0)
  }
})
test('logout cancels an in-flight browser result before it can save',async()=>{
  const start=Promise.withResolvers(),release=Promise.withResolvers();const f=setup({authorize:()=>{start.resolve();return release.promise}})
  const sent=f.send();await start.promise;f.controller.abort();release.resolve(identity('new'));await assert.rejects(sent,{name:'AbortError'});await f.jobs.idle();assert.equal(f.stored.length,0)
})

test('cancelled caller leaves shared authorization immediately without cancelling another caller', async () => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  const f = setup({ authorize: () => { entered.resolve(); return resume.promise } })
  const caller = new AbortController()
  const first = f.send('/v1/responses', origin, caller.signal)
  await entered.promise
  const other = f.send(models)
  caller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  resume.resolve(identity('new'))
  assert.deepEqual(await (await other).json(), rows)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 1)
})
test('a cancelled request and an unrelated origin never receive an account grant', async () => {
  const f = setup({ now: () => 950000 })
  await assert.rejects(f.send('/v1/responses', origin, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(f.send(models, sites[1]), /地址/)
  assert.equal(f.calls.length, 0)
  assert.equal(f.prompts.length, 0)
})
test('a preflight renewal cannot silently proceed with an upload approved before it', async () => {
  const f = setup({ now: () => 950000 })
  const response = await f.send('/v1/files')
  assert.match(response.siteAuthorizationMessage, /重新确认视频/)
  assert.equal(response.siteAuthorizationPreflight, true)
  assert.equal(f.calls.filter(c => c.method === 'POST').length, 0)
  assert.equal(f.stored.length, 1)
})
test('a real Files 401 stays distinguishable from locally stopped authorization, without replay', async () => {
  const f = setup()
  const response = await f.send('/v1/files')
  assert.equal(response.status, 401)
  assert.equal(response.siteAuthorizationPreflight, false)
  assert.equal(f.calls.filter(c => c.path === '/v1/files').length, 1)
})
test('a protected legacy grant survives restart and a replacement keeps its check date', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'prism-grant-'))
  const file = join(dir, 'account.bin')
  const protectedValues = new Map()
  const protection = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const id = String(protectedValues.size)
      protectedValues.set(id, value)
      return Buffer.from(id)
    },
    decryptString: bytes => protectedValues.get(bytes.toString()),
  }
  const vault = new AccountVault(file, protection)
  t.after(async () => { await vault.clear(); await rmdir(dir) })
  const legacy = siteIdentity(origin, 'sk-local-legacy-test', 7)
  await vault.save(legacy)
  assert.deepEqual(await vault.load(), legacy)
  const f = setup({ account: await vault.load(), save: value => vault.save(value) })
  await f.send(models)
  assert.deepEqual(await new AccountVault(file, protection).load(), identity('new'))
  assert.equal((await readFile(file)).includes('sk-local-'), false)
})


test('the renewal page waits for a matching account, a working catalog and a successful save', async () => {
  for (const scenario of ['mismatch', 'invalid-catalog', 'save-error', 'ok']) {
    let completed
    const received = { writeHead() {}, write() {}, end(html) { completed = html } }
    const f = setup({
      authorize(signal, browser) {
        browser.begin(received, signal)
        return identity('new', scenario === 'mismatch' ? 8 : 7)
      },
      respond: c => c.auth.endsWith('new')
        ? Response.json(scenario === 'invalid-catalog' ? { data: [] } : rows)
        : new Response(null, { status: 401 }),
      save() {
        assert.equal(completed, undefined)
        if (scenario === 'save-error') throw new Error('save failed')
      },
    })
    await f.send()
    const ok = scenario === 'ok'
    assert.ok(completed.includes(`showResult('${ok ? 'success' : 'failed'}')`))
    assert.equal(f.stored.length, ok ? 1 : 0)
    assert.equal(f.account.credential, identity(ok ? 'new' : 'old').credential)
  }
})

test('a late catalog rejection for the same device does not open a second consent', async () => {
  const {createDevice,deviceId} = await import('../src/client-gateway.mjs')
  const device = createDevice()
  const account = siteIdentity(origin, deviceId(device), 7, 500000, device)
  const delayed = Promise.withResolvers()
  let n=0
  const f = setup({ account, authorize:()=>({...account, expiresAt: 600000}),
    respond:()=> ++n===1 ? delayed.promise : n===2 ? new Response(null,{status:401}) : Response.json(rows) })
  const late = f.send(models)
  assert.equal((await f.send(models)).status, 200)
  delayed.resolve(new Response(null,{status:401}))
  assert.equal((await late).status, 401)
  assert.equal(f.prompts.length,1)
  assert.equal(f.stored.length,1)
  assert.equal(account.expiresAt,600000)
})
test('an existing device grant cannot be replaced on recovery', async () => {
  const {createDevice,deviceId} = await import('../src/client-gateway.mjs')
  const device = createDevice()
  const account = siteIdentity(origin, deviceId(device), 7, 500000, device)
  const f=setup({account})
  assert.equal((await f.send(models)).status,401)
  assert.equal(f.stored.length,0)
  assert.equal(account.credential,deviceId(device))
})
