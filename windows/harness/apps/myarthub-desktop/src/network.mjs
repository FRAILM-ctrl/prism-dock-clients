/** All product HTTP uses Chromium. No product credentials cross into the Host. */
import { randomUUID } from 'node:crypto'
import { transferState, learnTransfer } from './transfer.mjs'
import { net } from 'electron'
import { chromiumFetch, resolveProxyWithDeadline } from './chromium-fetch.mjs'
import { NetworkSettingsStore } from './network-settings.mjs'
import { resolveBusinessPolicy, routeFor, proxyConfiguration, safeProxyDescription } from './network-policy.mjs'
import { gatewayHealth, networkFailure } from './network-errors.mjs'

import { sites } from './prism-site.mjs'
const diagnosticTargets=sites.map(site=>site+'/client-gateway/windows/health')
const proxyFields=['mode','protocol','host','port','username','password','bypass']

async function releaseProbeSessions(sessions) {
  const cleanup=[]
  for(const jar of sessions) {
    for(const action of ['closeAllConnections','clearAuthCache','clearStorageData']) {
      cleanup.push(Promise.resolve().then(()=>jar[action]()))
    }
  }
  const results=await Promise.allSettled(cleanup)
  if(results.some(result=>result.status==='rejected')) throw networkFailure(null,'cleanup')
}

export class ProductNetwork {
  #startupSettings
  constructor({directory,protection,sessions,environment,application}) {
    this.store=new NetworkSettingsStore(directory,protection);this.sessions=sessions;this.environment={...environment};this.application=application
    this.transfer=transferState()
    this.routes=new Map()
    this.fetch=this.fetch.bind(this)
  }
  async initialize() {
    try {
      const settings=await this.store.load()
      this.transfer.mode=settings.optimization??'auto'
      this.active=resolveBusinessPolicy(settings,this.environment)
      const routes=new Set(['direct','system',...[this.active.policy?.httpProxy,this.active.policy?.httpsProxy].filter(Boolean)])
      for(const route of routes) this.routes.set(route,await this.newSession(route))
    } catch(error) { this.configurationError=error.message }
    this.#startupSettings=this.store.current
    return this
  }
  get pendingRestart() {
    if(this.configurationError) return this.store.current!==this.#startupSettings
    return proxyFields.some(key=>this.#startupSettings[key]!==this.store.current[key])
  }
  credentials(route,info) {
    if(route==='direct'||route==='system'||!route) return undefined
    const url=new URL(route)
    if(info.isProxy!==true||typeof info.host!=='string'||info.host.toLowerCase()!==url.hostname.replace(/^\[|\]$/gu,'').toLowerCase()||Number(info.port)!==Number(url.port||(url.protocol==='https:'?443:80))) return undefined
    return url.username||url.password?{username:decodeURIComponent(url.username),password:decodeURIComponent(url.password)}:undefined
  }
  async newSession(route, probeSessions) {
    const jar=this.sessions.fromPartition(`myarthub-network-${randomUUID()}`,{cache:false})
    // Take ownership before setup so a failed setProxy is cleaned up too.
    probeSessions?.add(jar)
    await jar.setProxy(proxyConfiguration(route))
    jar.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false))
    return jar
  }
  sessionFor(input) {
    if(this.configurationError) throw new Error(this.configurationError)
    const route=routeFor(this.active,input)
    const jar=this.routes.get(route)
    if(!jar) throw new Error('网络会话尚未初始化，本次未发起请求')
    return jar
  }
  route(input) { if(this.configurationError) throw new Error(this.configurationError);return routeFor(this.active,input) }
  async fetch(input,options={}) {
    const jar=this.sessionFor(input)
    try {
      const result=await chromiumFetch(net,jar,input,options,info=>this.credentials(this.route(input),info))
      if (result.ok && /^\/api\/desktop\/(bootstrap|refresh|model-config)$/.test(new URL(input).pathname)) {
        this.transfer.caps=''
        learnTransfer(this.transfer,result)
      }
      return result
    }
    catch(error) { throw networkFailure(error) }
  }
  /** Separate nonpersistent partition; authenticate only the configured proxy, never the file server. */
  async createUpdateSession(manifest) {
    const origin = new URL(manifest).origin
    const route = this.route(manifest)
    const jar = await this.newSession(route)
    return {
      fetch: (input, options) => {
        const url = new URL(input)
        if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password || url.hash || url.search ||
            options?.method !== 'GET' || options.redirect !== 'error' || options.credentials !== 'omit') {
          throw new DOMException('Invalid update request', 'DataError')
        }
        // session.fetch with credentials:omit would also disable proxy authentication.
        // Do not forward caller headers, body, cookies or any account-related state.
        return chromiumFetch(net, jar, url, {
          method: 'GET', redirect: 'error', signal: options.signal,
          headers: { 'cache-control': 'no-store' }, useSessionCookies: false,
        }, info => this.credentials(route, info))
      },
    }
  }
  async createUploadSession(origin) {
    if(this.configurationError) throw new Error(this.configurationError)
    // All upload redirects are gated by image-upload to this exact origin.
    const route=routeFor(this.active,origin),jar=await this.newSession(route)
    // session.fetch suppresses proxy-auth challenges. Keep an isolated Cookie jar,
    // with the same request-scoped authentication callback as other business calls.
    return {
      webRequest:jar.webRequest,
      setPermissionRequestHandler:jar.setPermissionRequestHandler.bind(jar),
      clearStorageData:jar.clearStorageData.bind(jar),clearAuthCache:jar.clearAuthCache.bind(jar),clearCache:jar.clearCache.bind(jar),
      fetch:async(input,options)=>{
        if(new URL(input).origin!==new URL(origin).origin) throw new Error('上传会话仅允许固定官网来源')
        try {return await chromiumFetch(net,jar,input,{...options,useSessionCookies:true},info=>this.credentials(route,info))}
        catch(error) {throw networkFailure(error)}
      },
    }
  }
  state() {
    const {raw,sent,tasks,mode}=this.transfer
    return {optimization:mode,traffic:{raw,sent,tasks},...this.store.projection(),activeSource:this.configurationError?'invalid':this.active.source,pendingRestart:this.pendingRestart,configurationError:this.configurationError} }
  async save(input) {
    // An invalid environment would leave the next launch without a usable route.
    if(input?.mode==='auto') resolveBusinessPolicy(input,this.environment)
    await this.store.save(input)
    const mode=this.store.current.optimization??'auto'
    if(this.transfer.mode!==mode){
      this.transfer.mode=mode
      for(const reset of this.transfer.listeners)reset()
    }
    return this.state()
  }
  /** One in-memory partition per draft route, shared only within this click. */
  async detect(input) {
    const policy=resolveBusinessPolicy(this.store.draft(input),this.environment)
    const sessions=new Set(),routes=new Map()
    try {
      return await Promise.all(diagnosticTargets.map(async url=>{
        const started=performance.now()
        let proxy
        try {
          const route=routeFor(policy,url)
          if(!routes.has(route)) routes.set(route,this.newSession(route,sessions))
          const jar=await routes.get(route)
          proxy=safeProxyDescription(await resolveProxyWithDeadline(jar,url))
          const response=await chromiumFetch(net,jar,url,{signal:AbortSignal.timeout(10_000),redirect:'error'},info=>this.credentials(route,info))
          await response.body?.cancel()
          return {url,source:policy.source,proxy,status:response.status,...gatewayHealth(response),elapsedMs:Math.round(performance.now()-started)}
        } catch(error) {
          const safe=networkFailure(error)
          return {url,source:policy.source,proxy,ok:false,stage:safe.kind,message:safe.message,elapsedMs:Math.round(performance.now()-started)}
        }
      }))
    } finally {
      await releaseProbeSessions(sessions)
    }
  }
}
