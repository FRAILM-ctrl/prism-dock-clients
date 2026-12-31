/** Machine-user settings are independent of login and account/model context. */
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { validateSettings } from './network-policy.mjs'

function settings(input) {
  const optimization=input.optimization??'auto'
  if(!['auto','compress','off'].includes(optimization))throw new Error('传输优化设置无效')
  return {...validateSettings(input),optimization}
}
export class NetworkSettingsStore {
  constructor(directory, protection) { this.directory=directory; this.protection=protection; this.current={mode:'auto'}; this.tail=Promise.resolve() }
  async load() {
    let disk
    try { disk=JSON.parse(await readFile(join(this.directory,'network.json'),'utf8')) }
    catch(error) { if(error.code==='ENOENT') return this.current; throw new Error('网络配置无法读取，请在网络设置中重新保存') }
    try {
      if(disk.version!==1) throw new Error('version')
      let password=''
      if(disk.protectedPassword) {
        if(!this.protection.isEncryptionAvailable()) throw new Error('protected storage')
        password=this.protection.decryptString(Buffer.from(disk.protectedPassword,'base64'))
      }
      this.current=settings({...disk,password})
      return this.current
    } catch { throw new Error('网络配置或系统保护存储无法读取，请重新输入代理配置') }
  }
  projection() {
    const {password,...settings}=this.current
    return {...settings,hasPassword:!!password}
  }
  /** Resolve a snapshot for a test or save. Only the same proxy and account can reuse a password. */
  draft(input) {
    const next=settings({optimization:this.current.optimization,...input})
    if(next.mode==='manual' && input.keepPassword===true && input.password===undefined) {
      if(this.current.mode!=='manual' || ['host','port','protocol','username'].some(k=>next[k]!==this.current[k])) {
        throw new Error('代理地址或用户名已更改，请重新输入密码')
      }
      next.password=this.current.password
    }
    return next
  }
  save(input) {
    const operation=this.tail.catch(()=>{}).then(async()=>{
      const next=this.draft(input)
      const {password:secret,...plain}=next
      let protectedPassword
      if(secret) {
        if(!this.protection.isEncryptionAvailable()) throw new Error('系统保护存储不可用，代理密码未保存')
        protectedPassword=this.protection.encryptString(secret).toString('base64')
      }
      await mkdir(this.directory,{recursive:true})
      const temporary=join(this.directory,`network.${randomUUID()}.tmp`)
      await writeFile(temporary,JSON.stringify({version:1,...plain,...protectedPassword?{protectedPassword}:{}},null,2),{mode:0o600,flag:'wx',flush:true})
      await rename(temporary,join(this.directory,'network.json'))
      this.current=next
      return this.projection()
    })
    this.tail=operation; return operation
  }
}
