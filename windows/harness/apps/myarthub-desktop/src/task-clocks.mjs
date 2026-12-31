import { readFile, writeFile, rename } from 'node:fs/promises'
import { TaskClock, persistentTimeoutMs } from './persistent.mjs'
import { isBillingSession } from './billing-session.mjs'

// One registry per signed-in desktop account. Store deadline metadata only.
export class TaskClocks {
  turns = new Map()
  history = new Map()
  pending = Promise.resolve()
  constructor(file, publish) { this.file=file; this.publish=publish }
  async load() {
    try {
      const rows=JSON.parse(await readFile(this.file,'utf8'))
      for(const [id,deadline] of rows.slice(-512)) {
        if(isBillingSession(id)&&Number.isSafeInteger(deadline))this.history.set(id,deadline)
      }
    } catch { /* Missing history cannot start a task. */ }
  }
  save(id,deadline) {
    this.history.delete(id)
    this.history.set(id,deadline)
    while(this.history.size>512)this.history.delete(this.history.keys().next().value)
    this.pending=this.pending.then(async()=>{
      await writeFile(this.file+'.tmp',JSON.stringify([...this.history]),{mode:0o600})
      await rename(this.file+'.tmp',this.file)
    }).catch(()=>console.warn('Unable to persist task deadline'))
  }
  begin(id,parent) {
    this.end(id)
    const inherited=this.turns.get(parent)?.deadline
    this.turns.set(id,{deadline:Math.min(inherited??Infinity,Date.now()+persistentTimeoutMs),parent})
  }
  use(id) {
    if(!isBillingSession(id))throw new Error('Persistent requires a conversation')
    const turn=this.turns.get(id)
    if(!turn)throw new Error('Persistent task is no longer active')
    if(!turn.clock){
      const parent=this.turns.get(turn.parent)
      if(parent)turn.deadline=Math.min(turn.deadline,parent.deadline)
      turn.clock=new TaskClock(turn.deadline,this.publish)
      turn.clock.signal.addEventListener('abort',this.publish,{once:true})
      this.save(id,turn.deadline)
      this.publish()
    }
    return turn.clock
  }
  interrupt(id) {
    const clock=this.turns.get(id)?.clock
    if(clock?.waiter)clock.stop('收到新消息，已停止本次等待')
  }
  end(id) {
    const turn=this.turns.get(id)
    this.turns.delete(id)
    if(turn?.clock){turn.clock.stop();this.publish()}
  }
  snapshot() {
    const result=[]
    for(const [sessionId,{clock}] of this.turns) {
      if(clock && !clock.signal.aborted)result.push({sessionId,deadline:clock.deadline,until:clock.until})
    }
    return result
  }
  async close() {
    for(const id of this.turns.keys())this.end(id)
    await this.pending
  }
}
