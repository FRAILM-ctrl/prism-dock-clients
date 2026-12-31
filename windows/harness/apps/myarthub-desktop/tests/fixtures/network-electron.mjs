import { get as mockGet } from 'node:http'
/** Synthetic-only wire qualification. TLS exception belongs solely to isolated fixture sessions. */
import { app, session, safeStorage } from 'electron'
import assert from 'node:assert/strict'
import { createServer as httpServer, request as httpRequest } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { connect } from 'node:net'
import { readFile, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ProductNetwork } from '../../src/network.mjs'
import { signIn } from '../../src/sign-in.mjs'
import { sites } from '../../src/prism-site.mjs'
import { inspectProof } from './device-proof.mjs'
import { randomBytes as mockBytes } from 'node:crypto'
// Use the production callback shape with a loopback-only browser and the fixture's proxy transport.
async function exerciseLogin(send) {
  const grant=await signIn(sites[0],undefined,{
    signal:AbortSignal.timeout(8000),
    async openExternal(url){
      const [port,state]=new URL(url).searchParams.get('dock').split('.')
      await new Promise((resolve,reject)=>{
        const req=mockGet({hostname:'127.0.0.1',port:Number(port),agent:false,
          path:'/prism-dock?state='+state+'&code='+mockBytes(32).toString('base64url')},res=>{
          res.resume()
          if(res.statusCode!==200) reject(new Error('Loopback callback did not complete'))
          else res.once('end',resolve)
        })
        req.setTimeout(3500,()=>req.destroy(new Error('Loopback callback timed out')))
        req.once('error',reject)
      })
    },
    async fetch(url,options){
      assert.equal(url,sites[0]+'/client-gateway/windows/api/desktop/exchange')
      return send(origin+'/api/desktop/exchange',options)
    },
  })
  assert.equal(grant.userId,7)
  assert.equal(grant.expiresAt,1900000000000)
}
import { createBroker } from '../../src/broker.mjs'
import { uploadImage } from '../../src/image-upload.mjs'
import { DesktopUpdateHttpExecutor } from '../../../desktop/src/updates/electron-updater/http-executor.ts'
import { CancellationToken } from 'builder-util-runtime'

const directory=process.argv.at(-1)
// In the isolated fixture, surface asynchronous failures as test results, not GUI dialogs.
function reportFailure(error) { console.error(error); app.exit(1) }
process.on('uncaughtException', reportFailure)
process.on('unhandledRejection', reportFailure)
app.disableHardwareAcceleration();app.setPath('userData',join(directory,'electron-profile'))
const deadline=setTimeout(()=>app.exit(2),75_000)
const proof={cases:[],paidCalls:0,onlySyntheticServices:true}
const sockets=new Set(),owned=[]
const fixtureHost='business.desktop.test.invalid',origin=`https://${fixtureHost}`
const account={credential:'mahd_fixture-only',account:{id:'fixture-only'},expiresAt:'2099-01-01T00:00:00Z'}
let uploads=0,tasks=0,streamClosed=false,proxyRequests=0,authChallenges=0
const image=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
const wire=async(req,res)=>{
  const path=new URL(req.url,origin).pathname
  if(path==='/update-manifest'||path==='/update-file') {
    assert.equal(req.method,'GET')
    assert.equal(req.headers.authorization,undefined)
    assert.equal(req.headers['proxy-authorization'],undefined)
    assert.equal(req.headers.cookie,undefined)
    assert.equal(req.headers.referer,undefined)
    assert.equal(req.headers.dpop,undefined)
    assert.equal(req.headers['cache-control'],'no-store')
    res.setHeader('set-cookie','fixture_update=never_send; Secure; HttpOnly; Path=/')
    res.end(path);return
  }
  if(path==='/update-redirect') {res.writeHead(302,{location:'/update-file'});res.end();return}
  if(path==='/api/desktop/exchange') {
    assert.equal(req.method,'POST');req.resume()
    res.setHeader('content-type','application/json');res.end(JSON.stringify({user_id:7,client_id:inspectProof(req.headers.dpop).id,expires_at:1900000000}));return
  }
  if(path==='/api/auth/sign-in/email') {res.writeHead(200,{'set-cookie':'website_login=fixture; HttpOnly; Path=/; Secure'});res.end('{}');return}
  if(path==='/api/desktop/bootstrap') {assert.match(req.headers.cookie??'',/website_login=fixture/);res.setHeader('content-type','application/json');res.end(JSON.stringify(account));return}
  if(path==='/api/desktop/browser-entry') {assert.equal(req.headers.authorization,undefined);res.writeHead(302,{location:'/canvas','set-cookie':'upload_session=isolated; HttpOnly; Path=/; Secure'});res.end();return}
  if(path==='/canvas') {assert.match(req.headers.cookie??'',/upload_session=isolated/);res.end('canvas');return}
  if(path==='/api/assets') {assert.equal(req.headers.authorization,undefined);assert.match(req.headers.cookie??'',/upload_session=isolated/);for await(const _ of req){};uploads++;res.end(JSON.stringify({asset:{id:'fixture-asset'}}));return}
  assert.equal(req.headers.cookie,undefined,'account cookie must not leak into business calls')
  if(path==='/api/desktop/page-ticket') {res.end(JSON.stringify({ticket:'t'.repeat(43)}));return}
  if(path==='/api/desktop/tasks'&&req.method==='POST') {tasks++;res.end(JSON.stringify({task:{id:'original-task',state:'succeeded',assets:[{id:'fixture-asset'}]}}));return}
  if(path==='/api/desktop/tasks/original-task') {res.end(JSON.stringify({task:{id:'original-task',state:'succeeded'}}));return}
  if(path.endsWith('/content')) {res.setHeader('content-type','image/png');res.end(image);return}
  if(['/v1/responses','/v1/chat/completions','/v1/messages','/slow-stream'].includes(path)) {
    res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"fixture":"first"}\n\n')
    const timer=setInterval(()=>res.write('data: {"fixture":"next"}\n\n'),20)
    if(path!=='/slow-stream') setTimeout(()=>{clearInterval(timer);res.end('data: [DONE]\n\n')},50)
    res.once('close',()=>{clearInterval(timer);streamClosed=true});return
  }
  if(path==='/download') {res.end('fixture-update-bytes');return}
  res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:true,path}))
}
async function listen(server){server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket))});owned.push(server);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return server.address().port}
async function run(){
  await app.whenReady()
  const tls=await listen(httpsServer({key:await readFile(join(directory,'fixture.key')),cert:await readFile(join(directory,'fixture.crt'))},(req,res)=>void wire(req,res).catch(e=>{res.statusCode=500;res.end(e.message)})))
  const plain=await listen(httpServer((req,res)=>void wire(req,res).catch(e=>{res.statusCode=500;res.end(e.message)})))
  let requireAuth=false,broken=false,expectedProxyCredential='operator:fixture-password'
  const authenticate=(req,resOrSocket)=>{
    proxyRequests++
    if(broken){resOrSocket.destroy();return false}
    if(requireAuth&&req.headers['proxy-authorization']!=='Basic '+Buffer.from(expectedProxyCredential).toString('base64')) {
      authChallenges++
      const headers={'proxy-authenticate':'Basic realm="MyArtHub fixture", charset="UTF-8"','connection':'close'}
      if(resOrSocket.writeHead){resOrSocket.writeHead(407,headers);resOrSocket.end()}
      else resOrSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="MyArtHub fixture", charset="UTF-8"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return false
    }
    return true
  }
  const proxy=httpServer((req,res)=>{
    if(!authenticate(req,res))return
    const target=new URL(req.url);assert.ok(target.hostname.endsWith('.test.invalid'))
    const headers={...req.headers};delete headers['proxy-authorization']
    const upstream=httpRequest({hostname:'127.0.0.1',port:plain,path:target.pathname+target.search,method:req.method,headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res)})
    upstream.on('error',()=>res.destroy());req.pipe(upstream)
  })
  proxy.on('connect',(req,socket,head)=>{
    // Chromium may ask the partition for a background component update. Refuse it
    // locally before proxy authentication; never tunnel to any public upstream.
    if(req.url==='redirector.gvt1.com:443') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    if(!authenticate(req,socket))return
    assert.ok(req.url===fixtureHost+':443'||req.url==='models.desktop.test.invalid:443')
    const upstream=connect(tls,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket)})
    sockets.add(upstream);upstream.once('close',()=>sockets.delete(upstream));upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy())
  })
  const port=await listen(proxy),proxyUrl=`http://127.0.0.1:${port}`
  const factory={fromPartition:(...args)=>{
    const jar=session.fromPartition(...args)
    jar.setCertificateVerifyProc((request,callback)=>callback(request.hostname.endsWith('.desktop.test.invalid')||request.hostname==='127.0.0.1'?0:request.errorCode))
    return jar
  }}
  const make=async(settings,environment={},systemProxy)=>{
    const path=await mkdtemp(join(directory,'network-'))
    if(settings) {
      const {password,...plain}=settings
      await writeFile(join(path,'network.json'),JSON.stringify({version:1,...plain,...password?{protectedPassword:safeStorage.encryptString(password).toString('base64')}: {}}))
    }
    const network=await new ProductNetwork({directory:path,protection:safeStorage,sessions:factory,environment,application:app}).initialize()
    if(systemProxy) await network.routes.get('system').setProxy(systemProxy)
    return network
  }
  const direct=await make({mode:'direct'})
  await assert.rejects(direct.fetch(origin,{signal:AbortSignal.timeout(3000)}));proof.cases.push('direct blocked: no usable DNS/route')
  const network=await make({mode:'manual',protocol:'http',host:'127.0.0.1',port})
  await exerciseLogin(network.fetch)
  await network.fetch(origin+'/api/desktop/model-config').then(r=>r.json());proof.cases.push('browser callback exchange/model config via CONNECT')
  const broker=await createBroker('https://models.desktop.test.invalid',account,network.fetch)
  for(const path of ['/v1/responses','/v1/chat/completions','/v1/messages']){
    const response=await fetch(broker.origin+path,{method:'POST',headers:{authorization:`Bearer ${broker.access}`,'x-myarthub-epoch':broker.epoch},body:'{}',signal:AbortSignal.timeout(5000)})
    assert.match(await response.text(),/\[DONE\]/)
  }
  await broker.close();proof.cases.push('three inference protocols stream through actual broker')
  const upload=await uploadImage({uploadKey:'original',operationId:'original',reference:{mediaType:'image/png'},data:image},{origin,assertCurrent(){},createSession:()=>network.createUploadSession(origin),request:path=>network.fetch(origin+path)})
  assert.equal(upload.assetId,'fixture-asset');assert.equal(uploads,1)
  const task=await network.fetch(origin+'/api/desktop/tasks',{method:'POST',body:'{}'}).then(r=>r.json())
  assert.equal(task.task.id,'original-task');await network.fetch(origin+'/api/desktop/tasks/original-task').then(r=>r.json());assert.equal(tasks,1)
  assert.deepEqual(Buffer.from(await(await network.fetch(origin+'/api/desktop/assets/fixture-asset/content')).arrayBuffer()),image)
  assert.deepEqual(await session.defaultSession.cookies.get({url:origin}),[]);proof.cases.push('isolated reference upload, simulated image task, original lookup, asset download')
  const abort=new AbortController(),stream=await network.fetch(origin+'/slow-stream',{signal:abort.signal});await stream.body.getReader().read();abort.abort();await new Promise(resolve=>setTimeout(resolve,100));assert.equal(streamClosed,true)
  await assert.rejects(network.fetch(origin+'/slow-stream',{signal:AbortSignal.timeout(30)}).then(r=>r.text()));proof.cases.push('stream cancellation and deadline')
  const env=await make(null,{https_proxy:proxyUrl.replace('http:','HTTP:')});assert.equal((await env.fetch(origin)).status,200);proof.cases.push('environment proxy including uppercase URI scheme')
  const system=await make(null,{}, {mode:'fixed_servers',proxyRules:proxyUrl});assert.equal((await system.fetch(origin)).status,200);proof.cases.push('system policy with fixed proxy (session fixture)')
  const pac=httpServer((_req,res)=>{res.setHeader('content-type','application/x-ns-proxy-autoconfig');res.end(`function FindProxyForURL(url,host){return "PROXY 127.0.0.1:${port}";}`)})
  const pacPort=await listen(pac),pacNetwork=await make(null,{}, {mode:'pac_script',pacScript:`http://127.0.0.1:${pacPort}/proxy.pac`})
  assert.equal((await pacNetwork.fetch(origin)).status,200);proof.cases.push('real Chromium PAC evaluation')
  const local=await listen(httpServer((_q,r)=>r.end('local'))),before=proxyRequests
  assert.equal(await(await network.fetch(`http://127.0.0.1:${local}`)).text(),'local');assert.equal(proxyRequests,before);proof.cases.push('loopback always direct')
  const bypass=await make({mode:'manual',host:'127.0.0.1',port,bypass:fixtureHost});await assert.rejects(bypass.fetch(origin,{signal:AbortSignal.timeout(3000)}));proof.cases.push('bypass matches upstream rules')
  const invalid=await make(null,{HTTPS_PROXY:'socks5://invalid:1080'});assert.ok(invalid.configurationError);await assert.rejects(invalid.fetch(origin));proof.cases.push('invalid proxy fails closed')
  broken=true;await assert.rejects(network.fetch(origin,{signal:AbortSignal.timeout(3000)}));broken=false
  assert.equal((await network.fetch(origin)).status,200);assert.equal(tasks,1);proof.cases.push('disconnect/recovery does not resubmit image task')
  requireAuth=true
  const authenticated=await make(null,{HTTPS_PROXY:`http://operator:fixture-password@127.0.0.1:${port}`})
  assert.equal((await authenticated.fetch(origin,{signal:AbortSignal.timeout(6000)})).status,200);assert.ok(authChallenges>0);proof.cases.push('authenticated HTTP CONNECT proxy')
  await exerciseLogin(authenticated.fetch)
  const updates=await authenticated.createUpdateSession(origin+'/update-manifest')
  const options={method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(5000),headers:{authorization:'fixture'}}
  for(const path of ['/update-manifest','/update-file']) {
    const response=await updates.fetch(origin+path,options)
    assert.equal(response.status,200);assert.equal(await response.text(),path)
  }
  await assert.rejects(updates.fetch(origin+'/update-redirect',options))
  assert.throws(()=>updates.fetch('https://other.test.invalid/update-file',options))
  proof.cases.push('authenticated proxy preserves anonymous, redirect-free update requests')
  const authenticatedUpload=await uploadImage({uploadKey:'authenticated-original',operationId:'authenticated-original',reference:{mediaType:'image/png'},data:image},{origin,assertCurrent(){},createSession:()=>authenticated.createUploadSession(origin),request:path=>authenticated.fetch(origin+path)})
  assert.equal(authenticatedUpload.assetId,'fixture-asset');assert.equal(uploads,2);proof.cases.push('authenticated proxy login and isolated Cookie upload')
  const wrongAuth=await make(null,{HTTPS_PROXY:`http://operator:wrong@127.0.0.1:${port}`})
  await wrongAuth.fetch(origin,{signal:AbortSignal.timeout(4000)}).then(response=>assert.equal(response.status,407),error=>assert.match(error.message,/代理/));proof.cases.push('incorrect proxy credentials fail without endless authentication')
  const tlsProxy=httpsServer({key:await readFile(join(directory,'fixture.key')),cert:await readFile(join(directory,'fixture.crt'))},proxy.listeners('request')[0])
  tlsProxy.on('connect',proxy.listeners('connect')[0]);const tlsProxyPort=await listen(tlsProxy)
  const encrypted=await make(null,{HTTPS_PROXY:`https://operator:fixture-password@127.0.0.1:${tlsProxyPort}`})
  assert.equal((await encrypted.fetch(origin,{signal:AbortSignal.timeout(5000)})).status,200);proof.cases.push('authenticated HTTPS proxy')
  const strictPath=await mkdtemp(join(directory,'strict-'))
  const strict=await new ProductNetwork({directory:strictPath,protection:safeStorage,sessions:session,environment:{HTTPS_PROXY:`http://operator:fixture-password@127.0.0.1:${port}`},application:app}).initialize()
  await assert.rejects(strict.fetch(origin,{signal:AbortSignal.timeout(4000)}),/证书/);proof.cases.push('untrusted TLS certificate rejected with validation enabled')
  const manualPassword='abc%40def%xyz中文',manualUsername='operator%40'
  expectedProxyCredential=manualUsername+':'+manualPassword
  const literal=await make({mode:'manual',host:'127.0.0.1',port,username:manualUsername,password:manualPassword})
  assert.equal((await literal.fetch(origin,{signal:AbortSignal.timeout(5000)})).status,200)
  assert.equal(literal.state().password,undefined);expectedProxyCredential='operator:fixture-password';proof.cases.push('protected manual proxy credentials preserve percent sequences and Unicode')
  const executor=new DesktopUpdateHttpExecutor(3000,undefined,{sessionForURL:url=>authenticated.sessionFor(url),proxyCredentials:(url,info)=>authenticated.credentials(authenticated.route(url),info)})
  const file=join(directory,'update.bin')
  await executor.download(new URL(origin+'/download'),file,{cancellationToken:new CancellationToken()})
  assert.equal(await readFile(file,'utf8'),'fixture-update-bytes');proof.cases.push('actual updater executor check/download transport with proxy auth')
  proof.passed=true;await writeFile(join(directory,'result.json'),JSON.stringify(proof,null,2));console.log('network-electron: passed '+proof.cases.length+' cases')
}
run().then(()=>{clearTimeout(deadline);for(const s of sockets)s.destroy();for(const server of owned)server.close();app.exit(0)}).catch(error=>{console.error(error);app.exit(1)})
