import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveBusinessPolicy, routeFor, validateSettings, safeProxyDescription } from '../src/network-policy.mjs'
import { NetworkSettingsStore } from '../src/network-settings.mjs'
import { gatewayHealth, networkFailure, responseFailure } from '../src/network-errors.mjs'
import { resolveProxyWithDeadline } from '../src/chromium-fetch.mjs'

test('only the direct 204 response identifies a healthy Windows gateway', () => {
  assert.deepEqual(gatewayHealth(new Response(null, {status:204})), {ok:true,stage:'http'})
  for (const response of [
    new Response('<!doctype html>', {status:200, headers:{'content-type':'text/html'}}),
    new Response(null, {status:503}),
    {status:204, redirected:true},
  ]) {
    const result = gatewayHealth(response)
    assert.equal(result.ok, false)
    assert.equal(result.stage, 'gateway')
    assert.match(result.message, /专属网关/u)
    assert.match(result.message, /204/u)
    assert.doesNotMatch(result.message, /切换|更换|换个/u)
  }
})

test('a web page calls for a network login or gateway route check, without rendering the page', () => {
  for(const type of ['TEXT/HTML; charset=utf-8','application/xhtml+xml']) {
    const result=gatewayHealth(new Response('<title>private-page</title>',{headers:{'content-type':type}}))
    assert.equal(result.ok,false)
    assert.match(result.message,/网页.*204.*网关路由/u)
    assert.doesNotMatch(result.message,/private-page|切换/u)
  }
  assert.equal(gatewayHealth(new Response(null,{status:407})).stage,'proxy-auth')
  assert.equal(gatewayHealth(new Response(null,{status:200})).ok,false)
})

test('proxy diagnostics retain route types only, including PAC fallback lists', () => {
  assert.equal(safeProxyDescription('PROXY user:password@net.invalid:8888; HTTPS https://user:other@net.invalid:443; DIRECT'),'PROXY → HTTPS → DIRECT')
  assert.equal(safeProxyDescription('https://user:password@net.invalid:443'),'')
  assert.equal(safeProxyDescription('DIRECT'),'DIRECT')
  for(const host of ['foo,bar','foo;bar','https=foo','*']) {
    assert.throws(()=>validateSettings({mode:'manual',host,port:8080}))
  }
})

test('proxy resolution diagnostics have a finite deadline', async () => {
  await assert.rejects(resolveProxyWithDeadline({resolveProxy:()=>new Promise(()=>{})}, 'https://myarthub.top/api/live', 15), { name:'TimeoutError' })
  assert.equal(await resolveProxyWithDeadline({resolveProxy:async()=> 'DIRECT'}, 'https://myarthub.top/api/live', 15), 'DIRECT')
})

test('automatic system policy respects NO_PROXY and rejects invalid credential encoding', () => {
  const policy=resolveBusinessPolicy({mode:'auto'}, {no_proxy:'internal.example:443'})
  assert.equal(policy.source,'system')
  assert.equal(routeFor(policy,'https://a.internal.example/'),'direct')
  assert.equal(routeFor(policy,'https://outside.example/'),'system')
  assert.throws(()=>resolveBusinessPolicy({mode:'auto'}, {HTTPS_PROXY:'http://user:%ZZ@proxy:8080'}), /认证信息/)
})

test('manual credentials retain literal percent sequences and Unicode', () => {
  for(const password of ['%','abc%40def','abc%xyz','pa密']) {
    const policy=resolveBusinessPolicy({mode:'manual',host:'proxy',port:8080,username:'operator%40',password},{})
    const url=new URL(routeFor(policy,'https://myarthub.top/'))
    assert.equal(decodeURIComponent(url.username),'operator%40')
    assert.equal(decodeURIComponent(url.password),password)
  }
})

test('automatic policy uses upstream env precedence, NO_PROXY, and loopback rules', () => {
  const policy = resolveBusinessPolicy({ mode: 'auto' }, { http_proxy: 'http://low:8080', HTTP_PROXY: 'http://high:8080', HTTPS_PROXY: 'http://secure:8443', ALL_PROXY: 'http://all:8888', NO_PROXY: 'example.com:443' })
  assert.equal(policy.source, 'environment')
  assert.equal(routeFor(policy, 'http://model.invalid/'), 'http://low:8080')
  assert.equal(routeFor(policy, 'https://model.invalid/'), 'http://secure:8443')
  for (const url of ['https://api.example.com/', 'http://127.3.2.1/', 'http://[::1]/', 'http://local.localhost/']) assert.equal(routeFor(policy, url), 'direct')
  assert.equal(routeFor(policy, 'https://example.com:444/'), 'http://secure:8443')
  assert.equal(resolveBusinessPolicy({ mode: 'auto' }, {}).source, 'system')
  assert.equal(routeFor(resolveBusinessPolicy({ mode: 'direct' }, { ALL_PROXY: 'invalid' }), 'https://x.invalid'), 'direct')
})

test('invalid explicit policies never silently become direct', () => {
  for (const value of ['invalid', 'socks5://proxy:1080', 'file:///secret']) assert.throws(() => resolveBusinessPolicy({ mode: 'auto' }, { HTTPS_PROXY: value }), /HTTPS_PROXY/)
  for (const value of [{mode:'manual',host:'user:pass@host',port:80}, {mode:'manual',host:'proxy',port:0}, {mode:'manual',host:'proxy',port:80,bypass:'10.0.0.0/8'}, {mode:'unknown'}]) assert.throws(() => validateSettings(value))
  const policy = resolveBusinessPolicy({mode:'manual',protocol:'https',host:'proxy.example',port:8443,bypass:'internal.example:443'}, {})
  assert.equal(routeFor(policy, 'https://x.invalid'), 'https://proxy.example:8443')
  assert.equal(routeFor(policy, 'https://a.internal.example'), 'direct')
})

const protection = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value.split('').reverse().join('')), decryptString: value => value.toString().split('').reverse().join('') }
test('network settings protect credentials and never expose them to renderer projections', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mah-proxy-settings-'))
  const store = new NetworkSettingsStore(directory, protection)
  assert.equal((await store.load()).mode, 'auto')
  await store.save({mode:'manual',protocol:'http',host:'proxy.example',port:8080,username:'operator',password:'private-password',bypass:'example.com'})
  const disk = await readFile(join(directory, 'network.json'), 'utf8')
  assert.ok(!disk.includes('private-password'))
  assert.ok(!JSON.stringify(store.projection()).includes('private-password'))
  assert.equal(store.projection().hasPassword, true)
  const loaded = await new NetworkSettingsStore(directory, protection).load()
  assert.equal(loaded.password, 'private-password')
  await store.save({...store.projection(), mode:'manual', keepPassword:true})
  assert.equal((await new NetworkSettingsStore(directory, protection).load()).password, 'private-password')
  await assert.rejects(store.save({...store.projection(),host:'other.example',keepPassword:true}), /密码/)
  await writeFile(join(directory, 'network.json'), '{broken')
  await assert.rejects(new NetworkSettingsStore(directory, protection).load(), /网络配置/)
})

test('proxy credentials require protected storage', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mah-proxy-locked-'))
  const store = new NetworkSettingsStore(directory, {...protection,isEncryptionAvailable:()=>false})
  await store.load()
  await assert.rejects(store.save({mode:'manual',host:'proxy',port:8080,password:'secret'}), /系统保护存储/)
})

test('errors distinguish auth, proxy, rate limits, certificates, timeouts and service failures', async () => {
  for (const [status, code, expected] of [[401,'INVALID_EMAIL_OR_PASSWORD','密码'],[403,'EMAIL_NOT_VERIFIED','邮箱'],[407,'','代理认证'],[429,'','频繁'],[503,'','服务']]) {
    const error = await responseFailure(Response.json({code}, {status}), 'login')
    assert.equal(error.status,status); assert.match(error.message,new RegExp(expected))
  }
  assert.match(networkFailure(new Error('net::ERR_CERT_AUTHORITY_INVALID')).message, /证书/)
  assert.match(networkFailure(new Error('net::ERR_PROXY_CONNECTION_FAILED')).message, /代理/)
  assert.match(networkFailure(new DOMException('deadline','TimeoutError')).message, /超时/)
  assert.ok(!networkFailure(new Error('http://user:secret@proxy')).message.includes('secret'))
})
