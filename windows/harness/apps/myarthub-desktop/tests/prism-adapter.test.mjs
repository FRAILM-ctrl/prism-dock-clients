import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { gatewayFetch } from '../src/client-gateway.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'
import { signIn } from '../src/sign-in.mjs'
import { sites, siteIdentity } from '../src/prism-site.mjs'
import { catalogRelease, fetchCatalog, fetchLoginCatalog, needsCatalogUpgrade, siteCatalog } from '../src/prism-catalog.mjs'
import { openBrowserEntry } from '../src/browser-entry.mjs'
import { validateRelease } from '../src/config.mjs'
import { productIdentity } from '../src/product-identity.mjs'
import { inferenceRoute } from '../src/inference-route.mjs'
import { createBroker } from '../src/broker.mjs'
import { providerProfiles } from '../src/plugin.mjs'
import { supportsPersistent } from '../src/persistent.mjs'
import { parsedConfig } from '../src/model-overrides.mjs'
import { AccountVault } from '../src/vault.mjs'
import { mkdtemp, readFile, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const origin = sites[1], key = 'sk-' + randomBytes(32).toString('base64url')
const fake = siteIdentity(origin, key)
const model = (id, ...supported_endpoint_types) => ({ id, supported_endpoint_types })
const one = { data: [model('provider/test', 'openai')] }

test('manual key validates exact site and gives the renderer no key', async () => {
  const identity = await signIn(origin, '  ' + key, {})
  assert.deepEqual(identity, fake)
  assert.ok(!JSON.stringify(identity.account).includes(key))
  assert.equal(siteIdentity(sites[0], key).account.id, identity.account.id)
  assert.notEqual(siteIdentity(origin, key + 'a').account.id, identity.account.id)
  for (const url of [origin + '.invalid', origin + '@test.invalid', 'http://shenqivip.com', origin + '/']) {
    await assert.rejects(signIn(url, key, {}), /站点/)
  }
})

test('browser grant binds state, S256 proof, port and chosen site, exchanges exactly once', {timeout: 5000}, async () => {
  let calls = 0, state, challenge, port
  const code = randomBytes(32).toString('base64url')
  const identity = await signIn(origin, undefined, {
    signal: AbortSignal.timeout(3500),
    async openExternal(url) {
      const entry = new URL(url)
      assert.equal(entry.origin, origin)
      assert.equal(entry.pathname, '/keys')
      assert.equal(entry.searchParams.get('dock_client'), 'windows')
      ;[port, state, challenge] = entry.searchParams.get('dock').split('.')
      const base = `http://127.0.0.1:${port}/prism-dock?code=${code}&state=`
      assert.equal((await fetch(base + 'other')).status,403)
      assert.equal((await fetch(base + state + '&code=B')).status,400)
      await fetch(base + state)
    },
    async fetch(url, options) {
      calls++
      assert.equal(String(url),origin + '/client-gateway/windows/api/desktop/exchange')
      assert.equal(options.redirect,'error')
      const body = JSON.parse(options.body)
      assert.equal(createHash('sha256').update(body.verifier).digest('base64url'), challenge)
      assert.deepEqual(body,{ code, verifier:body.verifier, state, port:Number(port) })
      const { id, htm, htu, ath } = inspectProof(options.headers.dpop)
      assert.equal(htm, 'POST')
      assert.equal(htu, String(url))
      assert.equal(ath, undefined)
      return Response.json({user_id:7,client_id:id})
    },
  })
  assert.equal(calls,1)
  assert.equal(identity.account.id, 'user:7')
  assert.notEqual(identity.credential,key)
  assert.ok(identity.devicePrivate)
  assert.ok(!JSON.stringify(identity.account).includes(identity.devicePrivate))
})

test('cancelled browser login never exchanges', async () => {
  const controller = new AbortController()
  await assert.rejects(signIn(origin,undefined, {signal:controller.signal,openExternal:()=>controller.abort(),fetch:assert.fail}),/取消/)
})

test('declining the website consent dialog ends the request without an exchange', async () => {
  await assert.rejects(signIn(origin, undefined, {
    signal: AbortSignal.timeout(2500), fetch: assert.fail,
    async openExternal(url) {
      const [port,state] = new URL(url).searchParams.get('dock').split('.')
      await fetch(`http://127.0.0.1:${port}/prism-dock?state=${state}&code=denied`)
    },
  }),/网站未授权/)
})

test('single text model without image model is an intact, reusable release', async () => {
  const content = await fetchCatalog(fake, async (url, options) => {
    assert.equal(String(url),origin+'/v1/models')
    assert.equal(options.headers.authorization, `Bearer ${key}`)
    assert.equal(options.redirect,'error')
    return Response.json(one)
  }, new AbortController().signal)
  assert.deepEqual(content.defaults, {text:'provider/test'})
  const release = catalogRelease(content)
  assert.deepEqual(validateRelease(release,productIdentity.apiCompatibilityVersion), release)
  assert.equal(catalogRelease(content, release), release)
  assert.throws(()=>siteCatalog({data:[]}),/权限/)
  await assert.rejects(fetchCatalog(fake, async () => new Response(null,{status:401}),new AbortController().signal),/授权/)
})

test('merged site catalog preserves entire IDs, native protocols and Astra Responses', () => {
  const value=siteCatalog({data:[...one.data,model('provider/test','openai-response'),model('second/test','openai'),
    model('gpt-6.3-astra','openai'),model('img','image-generation'),model('vid','openai-video'),
    model('gemini','gemini'),model('claude','anthropic')]})
  assert.equal(value.defaults.text, 'gpt-6.3-astra')
  assert.deepEqual(value.models.map(m=>[m.publicId,m.protocol]),[['provider/test','responses'],['second/test','chat'],['gpt-6.3-astra','responses'],['gemini','gemini'],['claude','messages']])
})

test('browser entries use only fixed HTTPS pages and never carry credentials', async () => {
  const opened=[]
  const deps={origin,assertCurrent(){},openExternal:url=>opened.push(url)}
  for(const path of ['/images','/videos','/canvas','/wallet'])await openBrowserEntry({path},deps)
  assert.deepEqual(opened,['/site/image','/site/video','/site/library','/wallet'].map(path=>origin+path))
  await assert.rejects(openBrowserEntry({path:'//foo.invalid'},deps))
  await assert.rejects(openBrowserEntry({path:'/videos',assetId:'unsafe'},deps))
})

test('site catalog registers all four DSH providers and enables Astra persistent mode', () => {
  const { active } = parsedConfig(siteCatalog({data:[model('gpt-6.3-astra','openai'),...one.data,model('g','gemini'),model('c','anthropic')]}))
  const profiles=providerProfiles({origin:'http://127.0.0.1:1',epoch:'test'},active)
  assert.deepEqual([...profiles.keys()].sort(),['myarthub-chat','myarthub-gemini','myarthub-messages','myarthub-responses'])
  assert.equal(supportsPersistent(active.models[0]),true)
  assert.equal(supportsPersistent(active.models[1]),false)
})

test('protected login storage revalidates site on reload and clears only this vault', async () => {
  const dir=await mkdtemp(join(tmpdir(),'prism-vault-test-'))
  const path=join(dir,'account.enc')
  const protection={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>b.reverse().toString()}
  const vault=new AccountVault(path,protection)
  try {
    await vault.save(fake)
    assert.ok(!(await readFile(path)).includes(key))
    assert.deepEqual(await vault.load(),fake)
    const invalid = { ...fake, origin: 'https://example.invalid' }
    const original = await readFile(path)
    await assert.rejects(vault.save(invalid), /站点/)
    assert.deepEqual(await readFile(path), original)
    // A malformed legacy record must fail even if it predates save-time validation.
    const malformed = protection.encryptString(JSON.stringify(invalid))
    try {
      await writeFile(path, malformed)
      await assert.rejects(vault.load(), /站点/)
      await assert.rejects(vault.save(fake), /站点/)
      assert.deepEqual(await readFile(path), malformed)
    } finally { await writeFile(path, original) }
    assert.deepEqual(await vault.load(), fake)
    await vault.clear()
    assert.equal(await vault.load(),null)
  } finally { await vault.clear(); await rmdir(dir) }
})

test('local broker sends each protocol once directly to the selected gateway', async () => {
  const paths=['/v1/chat/completions','/v1/responses','/v1/messages','/v1beta/models/gemini:streamGenerateContent?alt=sse']
  const sent=[]
  const broker=await createBroker(origin, fake, async (url,options)=>{
    sent.push(String(url))
    assert.equal(options.headers.authorization,'Bearer '+key)
    assert.equal(options.redirect,'error')
    return Response.json({ok:true})
  })
  try {
    for (const path of paths) {
      const response = await fetch(broker.origin+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+broker.access,'x-myarthub-epoch':broker.epoch},body:'{"model":"test"}'})
      assert.equal(response.status,200,await response.text())
    }
    assert.deepEqual(sent,paths.map(path=>origin+path))
  }finally{await broker.close()}
})


test('legacy model lists use a bounded protocol-specific tool default and explicit flags win',()=>{
  const gem = model('gemini-2.5-flash','gemini')
  const astra = model('gpt-6.3-astra','openai')
  const tools = row => siteCatalog({data:[row]}).models[0].capabilities.tools === true
  assert.equal(tools(gem),true)
  for (const id of ['gemini-helium-black@count','gemini-helium-black-count','gemini-4-helium','gemini-helium']) {
    const row = model(id, 'gemini')
    assert.equal(tools(row), true)
    assert.equal(tools({ ...row, capabilities: { tools: false } }), false)
    assert.equal(tools({ ...row, capabilities: [] }), false)
    assert.equal(tools({ ...row, supported_endpoint_types: ['openai-response'] }), false)
  }
  assert.equal(tools(astra),true)
  assert.equal(tools({...gem,capabilities:{tools:false}}),false)
  assert.equal(tools({...astra,capabilities:{tools:'true'}}),false)
  assert.equal(tools({...astra,capabilities:[]}),false)
  assert.equal(tools({...gem,supported_endpoint_types:['openai']}),false)
  assert.equal(tools(model('gemini-2.5-flash-image','gemini')),false)
  assert.equal(tools(model('unknown','openai')),false)
  assert.equal(tools({...model('other','openai'),capabilities:['function_calling']}),true)
})


test('v5 manual-key snapshots get one upgrade even with an unchanged model list', () => {
  const content = siteCatalog(one)
  const saved = { ...catalogRelease(content), note: 'Prism Dock /v1/models v5' }
  assert.equal(needsCatalogUpgrade(saved), true)
  const upgraded = catalogRelease(content, saved)
  assert.equal(upgraded.version, saved.version + 1)
  assert.equal(upgraded.checksum, saved.checksum)
  assert.equal(needsCatalogUpgrade(upgraded), false)
  assert.equal(catalogRelease(content, upgraded), upgraded)
  assert.equal(needsCatalogUpgrade({ note: 'Prism Dock /v1/models v7' }), false)
})

test('upgrading a pre-tools cache only requests a new catalog once, even if contents are identical',()=>{
  const content = siteCatalog(one)
  const previous = {...catalogRelease(content),note:'Prism Dock /v1/models'}
  assert.equal(needsCatalogUpgrade(previous),true)
  const next = catalogRelease(content,previous)
  assert.equal(needsCatalogUpgrade(next),false)
  assert.equal(next.version,previous.version+1)
  assert.equal(catalogRelease(content,next),next)
})


test('browser callback then empty catalog retries the same grant and accepts alias-only routes', {timeout: 5000}, async () => {
  const signal = AbortSignal.timeout(4000)
  let exchanges = 0, reads = 0, prompts = 0
  const grant = await signIn(origin, undefined, {
    signal,
    async openExternal(url) {
      const [port, state] = new URL(url).searchParams.get('dock').split('.')
      const code = randomBytes(32).toString('base64url')
      await fetch('http://127.0.0.1:' + port + '/prism-dock?state=' + state + '&code=' + code)
    },
    async fetch(_url, options) {
      exchanges++
      return Response.json({user_id: 7, client_id: inspectProof(options.headers.dpop).id, expires_at: 1900000000})
    },
  })
  const content = await fetchLoginCatalog(grant, gatewayFetch(grant, async (url, options) => {
    assert.equal(url, origin + '/client-gateway/windows/v1/models')
    assert.equal(options.headers.authorization, 'DPoP ' + grant.credential)
    assert.equal(inspectProof(options.headers.dpop).id, grant.credential)
    return Response.json({success:true, data: ++reads === 1 ? [] : [
      model('gemini-2.5-pro@gemini-count', 'gemini'), model('claude-sonnet-4-6@max-0','anthropic'),
      model('gpt-6.3-astra@sale', 'openai'), model('gpt-6.3-astra@enterprise','openai-response'),
      model('deepseek-chat@deepseek-official','openai'), model('image@image','image-generation'),
    ]})
  }), signal, async () => { prompts++; return true })
  assert.equal(grant.expiresAt, 1900000000000)
  assert.deepEqual([exchanges, reads, prompts], [1,2,1])
  assert.equal(content.defaults.text,'gpt-6.3-astra@sale')
  assert.deepEqual(content.models.map(m=>m.protocol), ['gemini','messages','responses','responses','chat'])
  assert.equal(supportsPersistent(content.models[2]),true)
  assert.equal(content.models[2].capabilities.video,true)
  assert.equal(content.models[0].capabilities.tools,true)
  const release = catalogRelease(content)
  assert.deepEqual(validateRelease(release, productIdentity.apiCompatibilityVersion),release)
  assert.equal(needsCatalogUpgrade({...release, note:'Prism Dock /v1/models v2'}), true)
  assert.equal(needsCatalogUpgrade({...release, note:'Prism Dock /v1/models v3'}), true)
  assert.equal(needsCatalogUpgrade({...release, note:'Prism Dock /v1/models v4'}), true)
  assert.equal(needsCatalogUpgrade(release), false)
})
test('empty, malformed and media-only lists stay distinct and do not cause an automatic retry', async () => {
  const signal = new AbortController().signal
  const browser = siteIdentity(origin, key, 9)
  let calls = 0
  const list = async () => { calls++; return Response.json({data:[]}) }
  await assert.rejects(fetchLoginCatalog(browser, list, signal, async () => false), /目录为空/)
  await assert.rejects(fetchLoginCatalog(fake, list, signal, assert.fail), /目录为空/)
  assert.equal(calls,2)
  assert.throws(()=>siteCatalog({data:[model('art@image','image-generation')]}), /支持的对话/)
  assert.throws(()=>siteCatalog({success:false,data:[]}), /有效的模型/)
  for(const id of ['a@@sale','a@','@sale','x@a.b','x@a/b','x@a?b','x@a%40b','a@'+'b'.repeat(33)]) {
    assert.throws(()=>siteCatalog({data:[model(id,'openai')]}),/格式/)
  }
})
test('Gemini alias survives the SDK path and cannot change the provider path', () => {
  for(const id of ['gemini-2.5-pro@gemini-count','gemini-2.5-pro%40gemini-count']) {
    assert.deepEqual(inferenceRoute('/v1beta/models/'+id+':streamGenerateContent?alt=sse'),
      {path:'/v1beta/models/gemini-2.5-pro@gemini-count:streamGenerateContent',query:'?alt=sse'})
  }
  for(const id of ['gemini@x/y','gemini@x%2Fy','gemini@one@two','gemini%2540x','gemini@','gemini@long.' ]) {
    assert.equal(inferenceRoute('/v1beta/models/'+id+':generateContent'), null)
  }
})
test('the standard GPT ID stays the default when both standard and sale are available', () => {
  const list = siteCatalog({data:[model('gpt-6.3-astra@sale','openai'), model('gpt-6.3-astra','openai')]})
  assert.equal(list.defaults.text,'gpt-6.3-astra')
  assert.equal(list.models.length,2)
})
