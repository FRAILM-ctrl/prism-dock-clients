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
export class ProductNetwork {
  constructor({directory,protection,sessions,environment,application}) {
    this.store=new NetworkSettingsStore(directory,protection);this.sessions=sessions;this.environment={...environment};this.application=application
    this.transfer=transferState()
    this.routes=new Map();this.pendingRestart=false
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
    return this
  }
  credentials(route,info) {
    if(route==='direct'||route==='system'||!route) return undefined
    const url=new URL(route)
    if(!info.isProxy||info.host.toLowerCase()!==url.hostname.replace(/^\[|\]$/gu,'').toLowerCase()||Number(info.port)!==Number(url.port||(url.protocol==='https:'?443:80))) return undefined
    return url.username||url.password?{username:decodeURIComponent(url.username),password:decodeURIComponent(url.password)}:undefined
  }
  async newSession(route) {
    const jar=this.sessions.fromPartition(`myarthub-network-${randomUUID()}`,{cache:false})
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
    return {optimization:mode,traffic:{raw,sent,tasks},...this.store.projection(),activeSource:this.active?.source??'invalid',pendingRestart:this.pendingRestart,configurationError:this.configurationError} }
  async save(input) {
    const signature=({optimization,...proxy})=>JSON.stringify(proxy)
    const before=signature(this.store.current)
    await this.store.save(input)
    this.pendingRestart ||= before!==signature(this.store.current)
    const mode=this.store.current.optimization??'auto'
    if(this.transfer.mode!==mode){
      this.transfer.mode=mode
      for(const reset of this.transfer.listeners)reset()
    }
    return this.state()
  }
  async detect() {
    return Promise.all(diagnosticTargets.map(async url=>{
      const started=performance.now();let proxy
      try {
        const jar=this.sessionFor(url)
        proxy=safeProxyDescription(await resolveProxyWithDeadline(jar,url))
        const response=await this.fetch(url,{signal:AbortSignal.timeout(10_000),redirect:'error'})
        await response.body?.cancel()
        return {url,source:this.active.source,proxy,status:response.status,...gatewayHealth(response),elapsedMs:Math.round(performance.now()-started)}
      } catch(error) {
        const safe=this.configurationError?{message:this.configurationError,kind:'configuration'}:networkFailure(error)
        return {url,source:this.active?.source??'invalid',proxy,ok:false,stage:safe.kind,message:safe.message,elapsedMs:Math.round(performance.now()-started)}
      }
    }))
  }
}
